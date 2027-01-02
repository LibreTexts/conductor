import { Request, Response } from "express";
import { z } from "zod";
import { childLogger } from "../logger.js";
import Activity, { ActivityInterface } from "../models/activity.js";
import ActivityCollection from "../models/activityCollection.js";
import User from "../models/user.js";
import {
  conductor404Err,
  conductor500Err,
  conductorErr,
} from "../util/errorutils.js";
import {
  AuthoringNotConfiguredError,
  EDITOR_TOKEN_TTL_SECONDS,
  allocateH5PContentId,
  cloneH5PContent,
  deleteH5PContent,
  isAuthoringConfigured,
  getH5PVisibilityVersion,
  H5PServiceError,
  replacePrivateH5PContent,
  setH5PContentPrivate,
  signCapabilityToken,
} from "./services/h5p-authoring-service.js";
import {
  activityIDOnlySchema,
  createActivitySchema,
  updateActivitySchema,
} from "./validators/activities.js";
import { ZodReqWithUser } from "../types";
import { isProductionEnvironment } from "../util/adapt-integration.js";
import { activityViewerRole, isActivityOwner, isActivityStaff } from "../util/activity-permissions.js";
import { resolveClonedFrom } from "./activities.js";
import {
  ADAPT_ID_SYNC_DEFAULT_LIMIT,
  AdaptIdSyncNotConfiguredError,
  syncAdaptIDs,
} from "./services/adapt-id-sync-service.js";

const log = childLogger("activity-authoring");

/** Appended to a clone's title, in Conductor and in the H5P metadata alike. */
const CLONE_SUFFIX = " (CLONE)";

/** How long an activity may sit with no saved content before cleanup. */
const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;

type VisibilityLevel = "public" | "unlisted" | "private";

/**
 * The UI's three visibility levels as stored fields. Unlisted is public but
 * left out of the catalog, which is exactly Studio's "include in library" off.
 */
function visibilityFields(level: VisibilityLevel): Pick<ActivityInterface, "visibility" | "includeInLibrary"> {
  if (level === "private") return { visibility: "private", includeInLibrary: true };
  return { visibility: "public", includeInLibrary: level === "public" };
}

/**
 * The content type title to store for a saved library, e.g. "Interactive
 * Video". ADAPT reads it through the Studio compatibility API to recognise
 * Interactive Video and Question Set, so the title Studio already gave that
 * machine name wins: it is what ADAPT has always seen. The editor's reported
 * library.json title covers content types no migrated activity uses.
 */
async function libraryTitleFor(library: string, reported?: string): Promise<string | undefined> {
  const machineName = library.split(" ")[0];
  const known = await Activity.findOne(
    {
      orgID: process.env.ORG_ID,
      // The validator limits machine names to letters, digits, "_", "." and "-".
      library: { $regex: `^${machineName.replace(/[.-]/g, "\\$&")} ` },
      libraryTitle: { $nin: [null, ""] },
    },
    { _id: 0, libraryTitle: 1 }
  ).lean();
  return known?.libraryTitle || reported || undefined;
}

/**
 * Only verified instructors create activities. Editing an existing one, as
 * owner, collaborator or staff, needs no verification.
 */
async function isVerifiedInstructor(userUUID: string): Promise<boolean> {
  const user = await User.findOne({ uuid: userUUID }, { _id: 0, verifiedInstructor: 1 }).lean();
  return user?.verifiedInstructor === true;
}

/** Answers for the two failures every authoring call can hit. */
function authoringFailure(res: Response, err: unknown, what: string) {
  if (err instanceof AuthoringNotConfiguredError) {
    log.error({ err }, `${what}: authoring is not configured`);
    return conductorErr(res, 503, "err93");
  }
  log.error({ err }, `${what} failed`);
  return conductor500Err(res);
}

/** Metadata fields from a create or update body, in stored form. */
function metadataUpdate(body: z.infer<typeof createActivitySchema>["body"]): Partial<ActivityInterface> {
  const update: Partial<ActivityInterface> = {};
  if (body.title !== undefined) update.title = body.title;
  if (body.description !== undefined) update.description = body.description;
  if (body.subjects !== undefined) update.subjects = body.subjects;
  if (body.tags !== undefined) update.tags = body.tags;
  if (body.language !== undefined) update.language = body.language;
  if (body.publisher !== undefined) update.publisher = body.publisher;
  if (body.license !== undefined) update.license = body.license as any;
  if (body.visibility !== undefined) Object.assign(update, visibilityFields(body.visibility));
  return update;
}

export type ActivityPerson = { uuid: string; name: string; role: "owner" | "collaborator" };

/** The owner, then each collaborator, by name, for the edit screen's Sharing section. */
export async function buildActivityPeople(createdBy?: string, collaborators: string[] = []): Promise<ActivityPerson[]> {
  const users = await User.find(
    { uuid: { $in: [createdBy, ...collaborators].filter(Boolean) } },
    { _id: 0, uuid: 1, firstName: 1, lastName: 1 }
  ).lean();
  const nameOf = (uuid: string) => {
    const u = users.find((p) => p.uuid === uuid);
    return u ? [u.firstName, u.lastName].filter(Boolean).join(" ") : "Unknown user";
  };
  return [
    ...(createdBy ? [{ uuid: createdBy, name: nameOf(createdBy), role: "owner" as const }] : []),
    ...collaborators.map((uuid) => ({ uuid, name: nameOf(uuid), role: "collaborator" as const })),
  ];
}

/**
 * An activity as its create/edit screen needs it: every field an author
 * edits, the caller's role, and the collaborators by name. Owners,
 * collaborators and LibreTexts staff only.
 */
async function getActivityForEditing(
  req: ZodReqWithUser<z.infer<typeof activityIDOnlySchema>>,
  res: Response
) {
  try {
    const activity = await Activity.findOne(
      { activityID: { $eq: req.params.activityID }, orgID: process.env.ORG_ID },
      {
        _id: 0, activityID: 1, h5pContentID: 1, adaptID: 1, title: 1, description: 1, library: 1, libraryTitle: 1,
        language: 1, h5pAuthors: 1, source: 1, publisher: 1, subjects: 1, tags: 1, visibility: 1,
        includeInLibrary: 1, license: 1, createdBy: 1, collaborators: 1, pendingFirstSave: 1, clonedFrom: 1,
        createdAt: 1, updatedAt: 1,
      }
    ).lean();
    if (!activity) return conductor404Err(res);
    const role = activityViewerRole(activity, req.user);
    if (!role) return conductorErr(res, 403, "err8");

    const level: VisibilityLevel =
      activity.visibility === "private" ? "private" : activity.includeInLibrary === false ? "unlisted" : "public";

    const { createdBy, collaborators, clonedFrom, ...rest } = activity;
    return res.send({
      err: false,
      activity: {
        ...rest,
        visibilityLevel: level,
        ...(clonedFrom ? { clonedFrom: await resolveClonedFrom(clonedFrom) } : {}),
      },
      role,
      people: await buildActivityPeople(createdBy, collaborators),
    });
  } catch (err) {
    log.error({ err }, "getActivityForEditing failed");
    return conductor500Err(res);
  }
}

/** Only listed public activities and the caller's accessible private activities contribute suggestions. */
async function listActivitySubjects(req: ZodReqWithUser<{}>, res: Response) {
  try {
    const uuid = req.user.decoded.uuid;
    if (!uuid) return conductorErr(res, 401, "err5");

    const privateAccess = isActivityStaff(req.user)
      ? {}
      : { $or: [{ createdBy: uuid }, { collaborators: uuid }] };
    const subjects = (await Activity.distinct("subjects", {
      orgID: process.env.ORG_ID,
      pendingFirstSave: { $ne: true },
      $or: [
        // Migrated activities without a listing flag default to listed.
        { visibility: "public", includeInLibrary: { $ne: false } },
        { visibility: "private", ...privateAccess },
      ],
    }))
      .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      .sort((a, b) => a.localeCompare(b));
    res.setHeader("Cache-Control", "private, no-store");
    return res.send({ err: false, subjects });
  } catch (err) {
    log.error({ err }, "listActivitySubjects failed");
    return conductor500Err(res);
  }
}

/**
 * Editor token for a new activity: opens the editor and allows uploads, but
 * cannot save anything until `createActivity` has allocated a content id.
 */
async function issueNewActivityEditorToken(req: ZodReqWithUser<{}>, res: Response) {
  try {
    if (!(await isVerifiedInstructor(req.user.decoded.uuid))) return conductorErr(res, 403, "err94");
    const { token, expiresAt } = await signCapabilityToken({
      subject: req.user.decoded.uuid,
      actions: ["create"],
    });
    return res.send({ err: false, token, expiresAt, ttlSeconds: EDITOR_TOKEN_TTL_SECONDS });
  } catch (err) {
    return authoringFailure(res, err, "issueNewActivityEditorToken");
  }
}

/**
 * Editor token for an existing activity, scoped to its H5P content. Owners,
 * collaborators and LibreTexts staff get one. Delete is never in an editor token: it goes through
 * `deleteActivity`, which Conductor performs server to server.
 */
async function issueEditorToken(
  req: ZodReqWithUser<z.infer<typeof activityIDOnlySchema>>,
  res: Response
) {
  try {
    const userUUID = req.user.decoded.uuid;
    const activity = await Activity.findOne(
      { activityID: { $eq: req.params.activityID }, orgID: process.env.ORG_ID },
      { _id: 0, h5pContentID: 1, createdBy: 1, collaborators: 1 }
    ).lean();
    if (!activity) return conductor404Err(res);
    const role = activityViewerRole(activity, req.user);
    if (!role) return conductorErr(res, 403, "err8");
    if (role === "staff") {
      log.info({ activityID: req.params.activityID, actingAs: role }, "Staff opened activity editor");
    }

    const { token, expiresAt } = await signCapabilityToken({
      subject: userUUID,
      actions: ["edit"],
      contentId: activity.h5pContentID,
    });
    return res.send({
      err: false,
      token,
      expiresAt,
      ttlSeconds: EDITOR_TOKEN_TTL_SECONDS,
      h5pContentID: activity.h5pContentID,
    });
  } catch (err) {
    return authoringFailure(res, err, "issueEditorToken");
  }
}

/**
 * Token for viewing a private activity: its embed, parameters and download on
 * the H5P service, which refuses them without one. Owners, collaborators and
 * LibreTexts staff get one, the same people `getActivity` shows a private
 * activity to. Public activities need no token, so none is issued.
 */
async function issueViewToken(
  req: ZodReqWithUser<z.infer<typeof activityIDOnlySchema>>,
  res: Response
) {
  try {
    const activity = await Activity.findOne(
      { activityID: { $eq: req.params.activityID }, orgID: process.env.ORG_ID },
      { _id: 0, h5pContentID: 1, visibility: 1, createdBy: 1, collaborators: 1 }
    ).lean();
    if (!activity) return conductor404Err(res);
    if (!activityViewerRole(activity, req.user)) return conductorErr(res, 403, "err8");
    if (activity.visibility !== "private") return res.send({ err: false, token: null });

    const { token, expiresAt } = await signCapabilityToken({
      subject: req.user.decoded.uuid,
      actions: ["view"],
      contentId: activity.h5pContentID,
    });
    return res.send({ err: false, token, expiresAt, ttlSeconds: EDITOR_TOKEN_TTL_SECONDS });
  } catch (err) {
    return authoringFailure(res, err, "issueViewToken");
  }
}

/**
 * Creates an activity at the first Save of a new one (authoring design,
 * section 4). Conductor allocates the H5P content id first, so the link
 * between Activity and content is Conductor's from the start, and returns an
 * edit token for that id. The editor then saves its content into it, and the
 * screen reports that back with `updateActivity`'s `contentSaved`.
 *
 * New activities are private until the author chooses otherwise. Only
 * verified instructors create them.
 */
async function createActivity(
  req: ZodReqWithUser<z.infer<typeof createActivitySchema>>,
  res: Response
) {
  try {
    const userUUID = req.user.decoded.uuid;
    const owner = await User.findOne({ uuid: userUUID }, { _id: 0, centralID: 1, verifiedInstructor: 1 }).lean();
    if (owner?.verifiedInstructor !== true) return conductorErr(res, 403, "err94");

    const h5pContentID = await allocateH5PContentId();

    const activityID = String(h5pContentID);

    const metadata = metadataUpdate(req.body);
    const activity = await Activity.create({
      activityID,
      h5pContentID,
      orgID: process.env.ORG_ID,
      title: metadata.title ?? "Untitled activity",
      ...metadata,
      ...visibilityFields(req.body.visibility ?? "private"),
      createdBy: userUUID,
      ...(owner?.centralID ? { authorCentralID: owner.centralID } : {}),
      collaborators: [],
      pendingFirstSave: true,
    });

    const { token, expiresAt } = await signCapabilityToken({
      subject: userUUID,
      actions: ["edit"],
      contentId: h5pContentID,
    });
    log.info({ activityID, h5pContentID }, "Activity created");
    return res.status(201).send({
      err: false,
      activity: { activityID: activity.activityID, h5pContentID },
      token,
      expiresAt,
      ttlSeconds: EDITOR_TOKEN_TTL_SECONDS,
    });
  } catch (err) {
    return authoringFailure(res, err, "createActivity");
  }
}

/**
 * Clones an activity the caller can see into a new, private activity they
 * own, like a fork: its H5P content and files are copied under a new content
 * id, and the copy records its source in `clonedFrom` but never follows it.
 * Collaborators, ADAPT id and Studio fields stay with the source. The H5P
 * package's own authors and license travel with the content, which keeps
 * attribution. Only verified instructors clone, as only they create. A
 * private source clones for its owner and collaborators only.
 */
async function cloneActivity(
  req: ZodReqWithUser<z.infer<typeof activityIDOnlySchema>>,
  res: Response
) {
  try {
    const userUUID = req.user.decoded.uuid;
    const owner = await User.findOne({ uuid: userUUID }, { _id: 0, centralID: 1, verifiedInstructor: 1 }).lean();
    if (owner?.verifiedInstructor !== true) return conductorErr(res, 403, "err94");

    const source = await Activity.findOne(
      { activityID: { $eq: req.params.activityID }, orgID: process.env.ORG_ID },
      {
        _id: 0, activityID: 1, h5pContentID: 1, title: 1, description: 1, library: 1, libraryTitle: 1,
        language: 1, h5pAuthors: 1, source: 1, publisher: 1, subjects: 1, tags: 1, screenshots: 1,
        license: 1, visibility: 1, createdBy: 1, collaborators: 1, pendingFirstSave: 1,
      }
    ).lean();
    if (!source) return conductor404Err(res);
    if (source.visibility === "private") {
      const role = activityViewerRole(source, req.user);
      // A private source the caller cannot see is a plain 404, as on its page.
      if (!role) return conductor404Err(res);
      // Staff see private drafts but only the people building them clone them.
      if (role === "staff") return conductorErr(res, 403, "err8");
    }
    // No content to copy until the source's first save.
    if (source.pendingFirstSave) return conductor404Err(res);

    // Fits the 255-character limit the editor's next save is validated against,
    // without leaving half of a surrogate pair at the cut.
    const title = `${source.title
      .slice(0, 255 - CLONE_SUFFIX.length)
      .replace(/[\uD800-\uDBFF]$/, "")}${CLONE_SUFFIX}`;
    const h5pContentID = await allocateH5PContentId();

    const activityID = String(h5pContentID);
    const { visibility: _v, createdBy: _c, collaborators: _co, pendingFirstSave: _p, ...copied } = source;
    // The private Activity exists before its content, so the visibility
    // reconcile counts the copy as private from its first moment. Pending until
    // the copy lands, so the daily cleanup removes both if this process dies.
    await Activity.create({
      ...copied,
      title,
      activityID,
      h5pContentID,
      orgID: process.env.ORG_ID,
      ...visibilityFields("private"),
      createdBy: userUUID,
      ...(owner?.centralID ? { authorCentralID: owner.centralID } : {}),
      collaborators: [],
      clonedFrom: source.activityID,
      pendingFirstSave: true,
    });
    try {
      await cloneH5PContent(source.h5pContentID, h5pContentID, title);
      await Activity.updateOne({ activityID: { $eq: activityID } }, { $unset: { pendingFirstSave: 1 } });
    } catch (err) {
      // No answer (timeout, network) or a gateway error means the copy may
      // still be running, and a delete now could land before it. Leave the
      // Activity pending: the daily cleanup removes both a day later.
      if (err instanceof H5PServiceError && (err.status === undefined || err.status >= 502)) {
        log.warn({ err, activityID }, "Clone outcome unknown; left for the daily cleanup");
        throw err;
      }
      await removeActivity(activityID, h5pContentID).catch((cleanupErr) =>
        log.error({ err: cleanupErr, activityID }, "Could not remove a failed clone; the daily cleanup will retry")
      );
      throw err;
    }

    log.info({ activityID, h5pContentID, clonedFrom: source.activityID }, "Activity cloned");
    return res.status(201).send({ err: false, activity: { activityID, h5pContentID } });
  } catch (err) {
    return authoringFailure(res, err, "cloneActivity");
  }
}

/**
 * Tells the H5P service whether the content is private. Never fails the
 * caller: the hourly `reconcileH5PVisibility` job repairs a missed push, and
 * failing an author's save over it would lose more than an hour of drift.
 */
async function pushContentVisibility(h5pContentID: number, visibility: ActivityInterface["visibility"]) {
  if (!isAuthoringConfigured()) return;
  try {
    await setH5PContentPrivate(h5pContentID, visibility === "private");
  } catch (err) {
    log.warn({ err, h5pContentID, visibility }, "Could not push visibility to the H5P service; the reconcile will retry");
  }
}

/**
 * Updates an activity's metadata, and, with `contentSaved`, records what the
 * H5P editor just saved. Owners, collaborators and LibreTexts staff may update.
 *
 * Saving moves `updatedAt`, which is what ADAPT's `changed` poll reads, so
 * an edit reaches ADAPT without anything else.
 */
async function updateActivity(
  req: ZodReqWithUser<z.infer<typeof updateActivitySchema>>,
  res: Response
) {
  try {
    const activity = await Activity.findOne(
      { activityID: { $eq: req.params.activityID }, orgID: process.env.ORG_ID },
      { _id: 0, createdBy: 1, collaborators: 1 }
    ).lean();
    if (!activity) return conductor404Err(res);
    const role = activityViewerRole(activity, req.user);
    if (!role) return conductorErr(res, 403, "err8");

    const update: Record<string, unknown> = metadataUpdate(req.body);
    const unset: Record<string, 1> = {};
    const saved = req.body.contentSaved;
    if (saved) {
      // H5P's own title field is the single title (design handoff), so the
      // saved content's title wins over one sent alongside it.
      update.title = saved.title;
      update.library = saved.library;
      const libraryTitle = await libraryTitleFor(saved.library, saved.libraryTitle);
      if (libraryTitle) update.libraryTitle = libraryTitle;
      if (saved.license) {
        update.license = { name: saved.license, ...(saved.licenseVersion ? { version: saved.licenseVersion } : {}) };
      }
      if (saved.authors) update.h5pAuthors = JSON.stringify(saved.authors);
      unset.pendingFirstSave = 1;
    }

    const updated = await Activity.findOneAndUpdate(
      { activityID: { $eq: req.params.activityID }, orgID: process.env.ORG_ID },
      { $set: update, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { new: true, projection: { _id: 0, __v: 0, collaborators: 0 } }
    ).lean();
    if (role === "staff") {
      log.info(
        { activityID: req.params.activityID, actingAs: role, contentSaved: Boolean(saved) },
        "Staff edited activity"
      );
    }
    // A first save leaves the content private on the H5P service, so the
    // stored visibility goes with every save as well as every change.
    if (updated && (req.body.visibility !== undefined || saved)) {
      await pushContentVisibility(updated.h5pContentID, updated.visibility);
    }
    return res.send({ err: false, activity: updated });
  } catch (err) {
    log.error({ err }, "updateActivity failed");
    return conductor500Err(res);
  }
}

/**
 * Deletes an activity and its H5P content. Owner only.
 *
 * This breaks every published embed of the activity; the screen says so
 * before calling. The content goes first, so a failure leaves the Activity in
 * place to retry rather than an Activity pointing at nothing.
 */
async function deleteActivity(
  req: ZodReqWithUser<z.infer<typeof activityIDOnlySchema>>,
  res: Response
) {
  try {
    const userUUID = req.user.decoded.uuid;
    const activity = await Activity.findOne(
      { activityID: { $eq: req.params.activityID }, orgID: process.env.ORG_ID },
      { _id: 0, activityID: 1, h5pContentID: 1, createdBy: 1 }
    ).lean();
    if (!activity) return conductor404Err(res);
    if (!isActivityOwner(activity, userUUID)) return conductorErr(res, 403, "err8");

    await removeActivity(activity.activityID, activity.h5pContentID);
    log.info({ activityID: activity.activityID, h5pContentID: activity.h5pContentID }, "Activity deleted");
    return res.send({ err: false });
  } catch (err) {
    return authoringFailure(res, err, "deleteActivity");
  }
}

async function removeActivity(activityID: string, h5pContentID: number): Promise<void> {
  await deleteH5PContent(h5pContentID);
  const contentID = Number(h5pContentID);
  await ActivityCollection.updateMany(
    { "subCollections.h5pContentIDs": contentID },
    { $pull: { "subCollections.$[].h5pContentIDs": contentID } }
  );
  await Activity.deleteOne({ activityID: { $eq: activityID } });
}

/**
 * Daily: deletes activities created in Conductor whose content was never
 * saved, older than a day. Someone opened New H5P, got as far as an allocated
 * id, and left. Triggered externally with the LibreTexts API key, like the
 * other daily jobs.
 */
async function cleanupAbandonedActivities(_req: Request, res: Response) {
  try {
    const cutoff = new Date(Date.now() - ABANDONED_AFTER_MS);
    const abandoned = await Activity.find(
      { orgID: process.env.ORG_ID, pendingFirstSave: true, createdAt: { $lt: cutoff } },
      { _id: 0, activityID: 1, h5pContentID: 1 }
    ).lean();
    let removed = 0;
    for (const a of abandoned) {
      try {
        await removeActivity(a.activityID, a.h5pContentID);
        removed += 1;
      } catch (err) {
        log.warn({ err, activityID: a.activityID }, "Could not remove abandoned activity; will retry tomorrow");
      }
    }
    log.info({ found: abandoned.length, removed }, "Abandoned activity cleanup finished");
    return res.send({ err: false, found: abandoned.length, removed });
  } catch (err) {
    return authoringFailure(res, err, "cleanupAbandonedActivities");
  }
}

/**
 * Hourly: sends the H5P service the full list of private activities' content
 * ids, so its private flags match Conductor's visibility. Repairs a push
 * `updateActivity` missed, and any drift after a Studio import re-run.
 * Triggered externally with the LibreTexts API key, like the other jobs.
 */
async function reconcileH5PVisibility(_req: Request, res: Response) {
  try {
    // Read before the list. Every push follows its Activity write, so the
    // service skips content pushed after this version, which the list may
    // miss (a clone made mid-run would otherwise turn public).
    const version = await getH5PVisibilityVersion();
    const ids = (
      await Activity.find({ orgID: process.env.ORG_ID, visibility: "private" }, { _id: 0, h5pContentID: 1 }).lean()
    ).map((a) => a.h5pContentID);
    const result = await replacePrivateH5PContent(ids, version);
    // Unknown ids are activities whose first save has not happened yet.
    log.info(
      {
        private: ids.length,
        marked: result.marked,
        cleared: result.cleared,
        unknown: result.unknown.length,
      },
      "H5P visibility reconcile finished"
    );
    return res.send({ err: false, private: ids.length, ...result });
  } catch (err) {
    return authoringFailure(res, err, "reconcileH5PVisibility");
  }
}

/**
 * Looks up ADAPT question ids for activities that lack one. Triggered
 * externally, hourly, like the cleanup. `?limit=` caps the batch, 500 at most.
 * Answers 404 outside production, the same as the other ADAPT endpoints.
 */
async function syncAdaptIDsJob(req: Request, res: Response) {
  if (!isProductionEnvironment()) return conductor404Err(res);
  try {
    const requested = Number(req.query.limit);
    const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, 500) : ADAPT_ID_SYNC_DEFAULT_LIMIT;
    const result = await syncAdaptIDs(limit);
    return res.send({ err: false, ...result });
  } catch (err) {
    if (err instanceof AdaptIdSyncNotConfiguredError) {
      log.error({ err }, "ADAPT id sync is not configured");
      return conductorErr(res, 503, "err92");
    }
    log.error({ err }, "ADAPT id sync failed");
    return conductor500Err(res);
  }
}

export default {
  getActivityForEditing,
  listActivitySubjects,
  issueNewActivityEditorToken,
  issueEditorToken,
  issueViewToken,
  createActivity,
  cloneActivity,
  updateActivity,
  deleteActivity,
  cleanupAbandonedActivities,
  reconcileH5PVisibility,
  syncAdaptIDsJob,
};
