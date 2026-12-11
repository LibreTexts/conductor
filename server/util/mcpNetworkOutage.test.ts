import { it, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
process.env.OPENAI_API_KEY = "test-not-a-real-key";
process.env.QDRANT_URL = "http://127.0.0.1:1";
const { McpNetworkManager, LOCAL_TOOLS_CATALOG } = await import("../mcp/index.js");
const { default: Registration } = await import("../models/mcptoolregistration.js");
const { ToolNetworkUnavailableError } = await import("../mcp/network-unavailable.js");
afterEach(() => mock.restoreAll());
const reset = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });

it("shares a failed sync, blocks stale settings during cooldown, and recovers on a fresh read", async () => {
  let now = 100_000, reads = 0, writes = 0, down = true;
  mock.method(Date, "now", () => now);
  mock.method(Registration, "find", () => ({ lean: async () => [] }) as any);
  const client = {
    scroll: async () => {
      reads++;
      if (down) throw reset();
      return { points: LOCAL_TOOLS_CATALOG.map(t => ({ id: t.id, payload: { is_local_tool: true, enabled: false, server_enabled: true } })) };
    },
    setPayload: async () => { writes++; },
  };
  const manager = new McpNetworkManager(client as any);
  // An already initialized process whose three-second settings cache has expired.
  (manager as any).synced = true;
  const results = await Promise.allSettled([manager.ensureSynced(), manager.setServerEnabled("Local Tools", false), manager.ensureSynced()]);
  assert.equal(reads, 1);
  assert.equal(writes, 0);
  for (const result of results) {
    assert.equal(result.status, "rejected");
    if (result.status === "rejected") assert.ok(result.reason instanceof ToolNetworkUnavailableError);
  }
  await assert.rejects(manager.getNetworkState(), ToolNetworkUnavailableError);
  assert.equal(reads, 1);
  down = false;
  now += 5001;
  await manager.ensureSynced();
  assert.equal(reads, 2);
  assert.equal(manager.isLocalToolEnabled("read_current_screen").enabled, false);
});

it("does not retry an uncertain settings write or update memory before confirmation", async () => {
  let writes = 0;
  const client = { setPayload: async () => { writes++; throw reset(); } };
  const manager = new McpNetworkManager(client as any);
  (manager as any).synced = true;
  (manager as any).lastStateSyncAt = Date.now();
  const tool = LOCAL_TOOLS_CATALOG.find(t => t.name === "read_current_screen")!;
  const before = tool.enabled;
  await assert.rejects(manager.setToolEnabled(tool.name, !before), ToolNetworkUnavailableError);
  assert.equal(tool.enabled, before);
  await assert.rejects(manager.setToolEnabled(tool.name, !before), ToolNetworkUnavailableError);
  assert.equal(writes, 1);
});

it("fails closed during an initial connection timeout", async () => {
  const client = { getCollections: async () => { throw Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }); } };
  const manager = new McpNetworkManager(client as any);
  await assert.rejects(manager.getNetworkState(), ToolNetworkUnavailableError);
});
