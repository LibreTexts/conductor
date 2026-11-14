import type { Request, Response } from "express";
import { z } from "zod";
import { listEndpoints } from "../mcp/endpoint-inventory.js";
import { ENDPOINT_COLLECTION, syncEndpointIndex } from "../mcp/endpoint-search.js";
import { runInsightsAgent, readInsightsSession, decideInsightsProposal, startEndpointIndex } from "./services/insights-agent.js";

export const adminChatInput = z.object({ body: z.object({ message: z.string().trim().min(1).max(6000), sessionId: z.string().uuid().optional() }).strict() });
export const adminDecisionInput = z.object({ params: z.object({ proposalId: z.string().uuid() }), body: z.object({ approved: z.boolean() }).strict() });
export const adminSessionInput = z.object({ query: z.object({ sessionId: z.string().uuid().optional() }) });
const owner = (req: Request) => (req as any).user?.decoded?.uuid as string;
async function respond(res: Response, run: () => Promise<any>) {
  try { res.send({ err: false, ...await run() }); }
  catch (err) { res.status(400).send({ err: true, errMsg: err instanceof Error ? err.message : "Insights request failed" }); }
}
export const chat = (req: Request, res: Response) => respond(res, () => runInsightsAgent(owner(req), req.body));
export const session = (req: Request, res: Response) => respond(res, async () => {
  startEndpointIndex();
  return readInsightsSession(owner(req), req.query.sessionId as string | undefined);
});
export const decision = (req: Request, res: Response) => respond(res, async () => ({ proposal: await decideInsightsProposal(owner(req), req.params.proposalId, req.body.approved) }));
export const inventory = (_req: Request, res: Response) => {
  const entries = listEndpoints();
  res.send({ err: false, collection: ENDPOINT_COLLECTION, total: entries.length,
    supported: entries.filter(e => e.status === "supported").length,
    aiDraftable: entries.filter(e => e.schemaFallbackEligible).length,
    unsupported: entries.filter(e => e.status !== "supported" && !e.schemaFallbackEligible).length });
};
export const reindex = (_req: Request, res: Response) => respond(res, async () => { await syncEndpointIndex(); return { indexed: listEndpoints().length }; });
