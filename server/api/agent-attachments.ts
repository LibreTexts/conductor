import type { Request, Response, NextFunction } from "express";
import { attachmentBetaEnabled, ATTACHMENT_BETA_DISABLED_MESSAGE, resolveAttachmentAction } from "../util/agentAttachments.js";

// Resolve only a registered transport. Model-provided URLs, headers, file bodies,
// and extra destination parameters are never accepted by this bridge.
export function resolveAttachmentTransport(req: Request, res: Response, next: NextFunction) {
  try {
    if (typeof req.query.parameters !== "string" || req.query.parameters.length > 4000) throw new Error("Invalid destination parameters");
    const resolved = resolveAttachmentAction(String(req.params.actionId), JSON.parse(req.query.parameters));
    req.params = { ...req.params, ...resolved.parameters };
    next();
  } catch {
    res.status(400).send({ err: true, errMsg: "Unsupported file action or invalid destination parameters." });
  }
}

export function requireAttachmentMultipart(req: Request, res: Response, next: NextFunction) {
  if (!req.is("multipart/form-data")) {
    res.status(415).send({ err: true, code: "ATTACHMENT_MULTIPART_REQUIRED", errMsg: "Files must be sent as a multipart upload. No files were uploaded." });
    return;
  }
  next();
}

export function requireAttachmentBeta(_req: Request, res: Response, next: NextFunction) {
  if (!attachmentBetaEnabled()) {
    res.status(403).send({ err: true, code: "BENNY_ATTACHMENTS_DISABLED", errMsg: ATTACHMENT_BETA_DISABLED_MESSAGE });
    return;
  }
  next();
}
