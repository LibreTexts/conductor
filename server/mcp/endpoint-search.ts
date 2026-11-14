import { QdrantClient } from "@qdrant/js-client-rest";
import { qdrantService } from "../api/services/qdrant.js";
import { listEndpoints, findEndpoint, publicEndpoint } from "./endpoint-inventory.js";

export const ENDPOINT_COLLECTION = "conductor_api_endpoints";
export const endpointQdrant = new QdrantClient({ url: process.env.QDRANT_URL || process.env.QDRANT_HOST || "http://localhost:6333", apiKey: process.env.QDRANT_API_KEY, port: Number(process.env.QDRANT_PORT) || 443 });
let syncing: Promise<void> | undefined;
let indexedVersion = "";
export async function scrollAll(client: QdrantClient, collection: string) {
  const points: any[] = [];
  let offset: string | number | undefined;
  do {
    const page = await client.scroll(collection, { limit: 200, offset, with_payload: true, with_vector: false });
    points.push(...page.points);
    offset = page.next_page_offset as string | number | undefined;
  } while (offset !== null && offset !== undefined);
  return points;
}
export async function syncEndpointIndex() {
  const entries = listEndpoints();
  if (!entries.length) throw new Error("Endpoint inventory is not initialized.");
  const version = entries.map(e => e.fingerprint).join(":");
  if (indexedVersion === version) return;
  if (syncing) return syncing;
  syncing = (async () => {
    const collections = await endpointQdrant.getCollections();
    if (!collections.collections.some(c => c.name === ENDPOINT_COLLECTION)) {
      await endpointQdrant.createCollection(ENDPOINT_COLLECTION, { vectors: { size: 1536, distance: "Cosine" } });
    }
    const previous = await scrollAll(endpointQdrant, ENDPOINT_COLLECTION);
    const hashes = new Map(previous.map(p => [String(p.id), p.payload?.fingerprint]));
    // Small batches bound provider load; unchanged endpoint contracts are not re-embedded.
    const changed = entries.filter(e => hashes.get(e.id) !== e.fingerprint);
    for (let start = 0; start < changed.length; start += 5) {
      const points = await Promise.all(changed.slice(start, start + 5).map(async entry => ({
        id: entry.id,
        vector: await qdrantService.generateEmbeddings(`${entry.method} ${entry.route}. ${entry.purpose}. Inputs: ${Object.keys(entry.input_schema?.properties || {}).join(", ")}`),
        payload: publicEndpoint(entry),
      })));
      await endpointQdrant.upsert(ENDPOINT_COLLECTION, { wait: true, points });
    }
    const active = new Set(entries.map(e => e.id));
    const retired = previous.filter(p => !active.has(String(p.id))).map(p => p.id);
    if (retired.length) await endpointQdrant.delete(ENDPOINT_COLLECTION, { wait: true, points: retired });
    indexedVersion = version;
  })().finally(() => { syncing = undefined; });
  return syncing;
}
export async function searchEndpoints(query: string) {
  // Search works immediately, even while the initial vector index is being built.
  const tokens = query.toLowerCase().match(/[a-z0-9]+/g) || [];
  const ranked = listEndpoints().map(entry => {
    const haystack = `${entry.method} ${entry.route} ${entry.purpose}`.toLowerCase();
    return { entry, score: tokens.reduce((score, word) => score + (haystack.includes(word) ? 1 : 0), 0) };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score);
  let mode = "keyword";
  const ids: string[] = [];
  try {
    const vector = await qdrantService.generateEmbeddings(query);
    const results = await endpointQdrant.search(ENDPOINT_COLLECTION, { vector, limit: 10, with_payload: false });
    ids.push(...results.map(r => String(r.id)).filter(id => !!findEndpoint(id)));
    mode = "hybrid";
  } catch { /* Index not ready: report the keyword fallback explicitly. */ }
  ids.unshift(...ranked.slice(0, 4).map(r => r.entry.id));
  return { mode, endpoints: [...new Set(ids.length ? ids : ranked.map(r => r.entry.id))].slice(0, 12).map(id => publicEndpoint(findEndpoint(id)!)) };
}
