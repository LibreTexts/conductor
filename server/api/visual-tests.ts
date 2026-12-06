import type { Request, Response } from 'express';
import type { TypedReqWithUser } from '../types';
import VisualTestRevision from '../models/visual-test-revision';
import { defaultVisualConfig, parseVisualConfig } from '../../shared/visual-test-config';
import { dispatchVisualRun, runnerSettings } from './services/visual-test-runner';

// All routes use verifyRequest + getUserAttributes + the superadmin role middleware.
export async function getVisualTests(_req: Request, res: Response) {
  const revisions = await VisualTestRevision.find().sort({ createdAt: -1 }).limit(30).lean();
  const { configured, refs } = runnerSettings();
  return res.json({ err: false, defaults: defaultVisualConfig(), revisions, runner: { configured, refs } });
}
export async function saveVisualTests(req: TypedReqWithUser & Request, res: Response) {
  let config;
  try { config = parseVisualConfig(req.body.config); }
  catch (error) { return res.status(400).json({ err: true, errMsg: (error as Error).message }); }
  const revision = await VisualTestRevision.create({ config, author: req.user.decoded.uuid });
  return res.status(201).json({ err: false, revision });
}
export async function runVisualTests(req: Request, res: Response) {
  const { revisionID, ref } = req.body || {};
  if (typeof revisionID !== 'string' || !/^[a-f0-9]{24}$/.test(revisionID) || typeof ref !== 'string') return res.status(400).json({ err: true, errMsg: 'Choose a saved revision and branch.' });
  const revision = await VisualTestRevision.findById(revisionID).lean();
  if (!revision) return res.status(404).json({ err: true, errMsg: 'Configuration revision not found.' });
  try {
    const result = await dispatchVisualRun(revision.config, ref, revisionID);
    return res.status(202).json({ err: false, ...result });
  } catch (error) {
    // No request headers, token, or provider response bodies are returned.
    return res.status(502).json({ err: true, errMsg: error instanceof Error ? error.message : 'Could not dispatch visual tests.' });
  }
}
