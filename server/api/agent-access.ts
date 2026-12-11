import type { Response, NextFunction } from "express";
import { z } from "zod";
import User from "../models/user.js";
import logger from "../logger.js";
import type { ZodReqWithOptionalUser } from "../types/Express.js";
import { budgetMonth, monthlyBennyUsage, reconcileBennyBudget, bennySuspensionMessage } from "../util/agentBudget.js";

export const ACCESS_SUSPENDED = "BENNY_ACCESS_SUSPENDED";
export const suspensionMessage = "Your Benny access has been suspended by a LibreTexts administrator. Contact support for help.";
export const accessInput = z.object({
  params: z.object({ userId: z.string().uuid() }),
  body: z.object({ suspended: z.boolean(), reason: z.string().trim().max(500).default("") }).strict()
    .refine(value => !value.suspended || value.reason.length > 0, { message: "Provide a reason for suspending access.", path: ["reason"] }),
});

// A fresh database read on every paid entry point also covers existing sessions.
export async function requireBennyAccess(req: ZodReqWithOptionalUser<any>, res: Response, next: NextFunction) {
  try {
    const uuid = req.user?.decoded?.uuid;
    if (!uuid) return res.status(401).send({ err: true, errMsg: "Sign in to use Benny." });
    const usage = await monthlyBennyUsage(uuid);
    const user = await reconcileBennyBudget(uuid, usage.costUsd);
    if (!user) return res.status(403).send({ err: true, errMsg: "Account not found." });
    if (user.bennyAccess?.suspended) {
      return res.status(403).send({ err: true, code: ACCESS_SUSPENDED, errMsg: bennySuspensionMessage(user.bennyAccess) });
    }
    return next();
  } catch (err) {
    logger.error({ err }, "Benny access check failed");
    return res.status(503).send({ err: true, errMsg: "Unable to verify Benny access. Please try again later." });
  }
}

// The route requires an explicit LibreTexts superadmin role before this handler.
export async function updateBennyAccess(req: ZodReqWithOptionalUser<z.infer<typeof accessInput>>, res: Response) {
  try {
    const now = new Date();
    const access = { ...req.body, source: "manual", budgetOverrideMonth: req.body.suspended ? undefined : budgetMonth(now).key,
      updatedAt: now, updatedBy: req.user!.decoded!.uuid };
    const user = await User.findOneAndUpdate(
      { uuid: { $eq: req.params.userId } },
      { $set: { bennyAccess: access } },
      { new: true, projection: { uuid: 1, bennyAccess: 1 } }
    ).lean();
    if (!user) return res.status(404).send({ err: true, errMsg: "User not found." });
    logger.info({ userId: user.uuid, suspended: access.suspended, updatedBy: access.updatedBy }, "Benny access changed");
    return res.send({ err: false, userId: user.uuid, access: user.bennyAccess });
  } catch (err) {
    logger.error({ err }, "Benny access update failed");
    return res.status(500).send({ err: true, errMsg: "Unable to update Benny access." });
  }
}
