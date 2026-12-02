import logger, { childLogger } from "../logger.js";
import { runAsBulk } from "../util/CXOne/gate.js";
import type { Response } from "express";
import { z } from "zod";
import { ZodReqWithUser } from "../types/Express.js";
import {
  CreateMatterSchema,
  GetRemixerPageSchema,
  GetRemixerPageTreeSchema,
  GetRemixerProjectStateSchema,
  SaveRemixerProjectStateSchema,
} from "./validators/remixer.js";
import ProjectRemixer from "../models/projectremixer.js";
import remixerService from "./services/remixer-service.js";
import ProjectRemixerJob from "../models/projectremixerjob.js";
import base62 from "base62-random";
import {
  findUnownedRemixerPageIDs,
  getUserWorkbenchProjects,
} from "../util/remixerutils";
import ExpertWithSSM from "../util/ExpertWithSSM.js";
import { ExpertError, type GetPageParams } from "@libretexts/cxone-expert-node";
import User from "../models/user.js";
import BookService from "./services/book-service.js";
import type { RemixerSubPageState } from "../models/projectremixer.js";
import type { RemixerSubPage } from "../types/Remixer.js";
import { ProjectContext, ProjectError, returnProjectError } from "./services/project-context.js";
import { conductor500Err } from "../util/errorutils.js";
import { parseLibreTextsURL } from "../util/helpers.js";
const remixerLog = childLogger("remixer");

class FetchPageError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = "FetchPageError";
    this.statusCode = statusCode;
  }
}

const getFetchPageErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return "Failed to fetch remixer page.";
};

const normalizeUpstreamErrorMessage = (message: string): string => {
  const trimmedMessage = message.trim();
  if (!trimmedMessage) return "";

  // LibreTexts can sometimes return full HTML for errors.
  if (
    trimmedMessage.startsWith("<!DOCTYPE") ||
    trimmedMessage.startsWith("<html")
  ) {
    return "";
  }

  return trimmedMessage.slice(0, 300);
};

/**
 * Verifies that a proposed remixer book only touches pages belonging to the
 * project's own book (`${libreLibrary}-${libreCoverID}`). Returns a
 * user-facing error message when the payload references content outside the
 * book, or `null` when it is clean. Resolving the owned page set requires a
 * live TOC lookup, so callers should treat a thrown/failed lookup as a reason
 * to refuse (fail closed) rather than proceed.
 */
const validateRemixerBookOwnership = async (
  libreLibrary: string | undefined,
  libreCoverID: string | undefined,
  currentBook: unknown,
  realTimeBook: boolean = false,
): Promise<string | null> => {
  if (!libreLibrary || !libreCoverID) {
    return "Project is not attached to a library book; cannot verify remixer permissions.";
  }
  if (!Array.isArray(currentBook)) {
    return "Malformed remixer book payload; cannot verify remixer permissions.";
  }
  if (currentBook.length === 0) return null;

  // The Zod schema accepts `record<string, any>` entries, so the shape the
  // ownership check relies on is not yet guaranteed. Validate it here (rather
  // than trusting the cast) so a malformed node fails closed with a clear
  // authorization error instead of throwing a 500 deep inside the check.
  const isValidNode = (node: unknown): node is RemixerSubPageState => {
    if (typeof node !== "object" || node === null) return false;
    const record = node as Record<string, unknown>;
    if (typeof record["@id"] !== "string" || record["@id"].length === 0) {
      return false;
    }
    if (record.parentID !== undefined && typeof record.parentID !== "string") {
      return false;
    }
    return true;
  };
  if (!currentBook.every(isValidNode)) {
    return "Remixer book contains malformed pages; cannot verify remixer permissions.";
  }
  const pages = currentBook as RemixerSubPageState[];

  let ownedPageIDs: string[];
  try {
    const bookService = new BookService({
      bookID: `${libreLibrary}-${libreCoverID}`,
    });
    // Ownership gate: it must see every page the project owns, hidden ones included.
    ownedPageIDs = await bookService.getBookPageIDs({
      includeRestricted: true,
      cache: !realTimeBook,
    });
  } catch (error) {
    remixerLog.error({ err: error }, "failed to resolve owned book pages");
    return "Unable to verify remixer permissions against the project's book.";
  }
  if (ownedPageIDs.length === 0) {
    return "Unable to verify remixer permissions against the project's book.";
  }

  const { mutated, grafted } = findUnownedRemixerPageIDs(
    pages,
    new Set(ownedPageIDs),
  );
  if (mutated.length === 0 && grafted.length === 0) return null;

  const count = mutated.length + grafted.length;
  return `This remix references ${count} page(s) that do not belong to this project's book and cannot be saved or published.`;
};

const getRemixerProject = async (
  req: ZodReqWithUser<z.infer<typeof GetRemixerProjectStateSchema>>,
  res: Response,
) => {
  try {
    const { id } = req.params;

    const ctx = await ProjectContext.load(id, { select: ["libreCoverID", "libreLibrary", "projectID", "title"] });
    if (!ctx.canMember(req.user)) {
      return returnProjectError(res, new ProjectError("unauthorized"));
    }

    // Extract the fields we want to return
    const { libreCoverID, libreLibrary, projectID, title } = ctx.doc;

    res.send({
      err: false,
      project: {
        libreCoverID,
        libreLibrary,
        projectID,
        title,
      },
    });
  } catch (error) {
    if (error instanceof ProjectError) {
      return returnProjectError(res, error);
    }

    remixerLog.error({ err: error }, "getRemixerProject unexpected error");
    return conductor500Err(res);
  }
};

const saveRemixerProjectState = async (
  req: ZodReqWithUser<z.infer<typeof SaveRemixerProjectStateSchema>>,
  res: Response,
) => {
  try {
    const { id } = req.params;
    const { currentBook, autoNumbering, copyModeState, pathLevelFormats } =
      req.body;
    const actorUUID = req.user.decoded.uuid;

    const ctx = await ProjectContext.load(id);
    const project = ctx.doc;

    if (!ctx.canMember(req.user)) {
      return returnProjectError(res, new ProjectError("unauthorized"));
    }

    // Never persist a book that references pages outside this project's book.
    const ownershipError = await validateRemixerBookOwnership(
      project.libreLibrary,
      project.libreCoverID,
      currentBook,
      true,
    );
    if (ownershipError) {
      return res.status(403).send({ err: true, errMsg: ownershipError });
    }

    // Check for an existing pending or running remixer job before allowing state save
    const existingJob = await ProjectRemixerJob.findOne({
      projectID: { $eq: id },
      status: { $in: ["pending", "running"] },
    });
    // A job that died with its server would otherwise block saving forever.
    if (existingJob && (await remixerService.reapStaleRemixerJob(existingJob)).status !== "error") {
      return res.status(400).send({
        err: true,
        errMsg: "A remixer job is already pending or running for this project.",
      });
    }

    const remixerState = await ProjectRemixer.findOneAndUpdate(
      { projectID: { $eq: id }, archived: false },
      {
        $set: {
          remixerCurrentBook: currentBook,
          ...(autoNumbering !== undefined && { autoNumbering }),
          ...(copyModeState !== undefined && { copyModeState }),
          ...(pathLevelFormats !== undefined && { pathLevelFormats }),
          updatedBy: actorUUID,
        },
        $setOnInsert: {
          remixerID: base62(10),
          createdBy: actorUUID,
          archived: false,
          projectID: project.projectID,
        },
      },
      {
        new: true,
        upsert: true,
        projection: {
          projectID: 1,
          remixerCurrentBook: 1,
          remixerID: 1,
          autoNumbering: 1,
          copyModeState: 1,
          pathLevelFormats: 1,
          _id: 0,
        },
      },
    );

    return res.send({
      err: false,
      projectID: project.projectID,
      currentBook: remixerState?.remixerCurrentBook ?? [],
      autoNumbering: remixerState?.autoNumbering,
      copyModeState: remixerState?.copyModeState,
      pathLevelFormats: remixerState?.pathLevelFormats ?? [],
    });
  } catch (err) {
    if (err instanceof ProjectError) {
      return returnProjectError(res, err);
    }

    remixerLog.error({ err }, "saveRemixerProjectState unexpected error");
    return conductor500Err(res);
  }
};

const publishRemixerProject = async (
  req: ZodReqWithUser<z.infer<typeof SaveRemixerProjectStateSchema>>,
  res: Response,
) => {
  try {
    const { id } = req.params;
    const {
      currentBook,
      autoNumbering,
      copyModeState,
      pathLevelFormats,
      importGlossaryTerms,
      importReferences,
      liveBookFingerprint,
    } = req.body;
    const actorUUID = req.user?.decoded?.uuid ?? "";

    const ctx = await ProjectContext.load(id);
    const project = ctx.doc;

    if (!ctx.canMember(req.user)) {
      return returnProjectError(res, new ProjectError("unauthorized"));
    }

    const existingJob = await ProjectRemixerJob.findOne({
      projectID: { $eq: id },
      status: { $in: ["pending", "running"] },
    });
    // A job that died with its server would otherwise block publishing forever.
    if (existingJob && (await remixerService.reapStaleRemixerJob(existingJob)).status !== "error") {
      return res.status(400).send({
        err: true,
        errMsg: "A remixer job is already pending or running for this project.",
      });
    }

    const subdomain = project.libreLibrary;
    if (!subdomain) {
      return res.status(400).send({
        err: true,
        errMsg: "Project libreLibrary is missing",
      });
    }

    // Optimistic concurrency: the draft's structure is ordered and placed
    // against the live book the client loaded. If the book was changed in the
    // library since (moves, reorders, deletions), publishing would revert those
    // edits, so refuse and let the client reload first. Skipped when the client
    // sent no fingerprint (older clients, or the load couldn't read the book)
    // and when the book can't be read now — the job reads it again anyway.
    if (liveBookFingerprint && project.libreCoverID) {
      const liveTree = await new BookService({
        bookID: `${subdomain}-${project.libreCoverID}`,
      })
        .getBookTreeFull({ flatten: true })
        .catch((err) => {
          remixerLog.warn({ err }, "Live book lookup for publish concurrency check failed; skipping check");
          return null;
        });
      if (
        Array.isArray(liveTree) &&
        remixerService.computeLiveBookFingerprint(liveTree) !== liveBookFingerprint
      ) {
        remixerLog.info({ projectID: id }, "Publish refused: live book changed since the draft was loaded");
        return res.status(409).send({
          err: true,
          errMsg:
            "The book was changed in the library after this draft was loaded, so publishing it now could undo those changes. Nothing was saved or published.",
        });
      }
    }

    // Refuse before creating any state/job if the payload touches pages outside
    // this project's book. runRemixerJob re-checks this authoritatively; doing it
    // here gives immediate feedback and avoids spawning a doomed job.
    const ownershipError = await validateRemixerBookOwnership(
      subdomain,
      project.libreCoverID,
      currentBook,
      true,
    );
    if (ownershipError) {
      return res.status(403).send({ err: true, errMsg: ownershipError });
    }

    // Every publish gets its own remixerID, and the job loads its book by that
    // id. Looking the book up by project instead ("newest record") can pick a
    // different record — a draft saved meanwhile, or a duplicate active draft
    // — and publish a book the user never submitted.
    const publishedRemixerID = base62(10);
    const remixerState = await ProjectRemixer.findOneAndUpdate(
      { projectID: id, archived: false },
      {
        $set: {
          remixerCurrentBook: currentBook,
          ...(autoNumbering !== undefined && { autoNumbering }),
          ...(copyModeState !== undefined && { copyModeState }),
          ...(pathLevelFormats !== undefined && { pathLevelFormats }),
          updatedBy: actorUUID,
          archived: true,
          updatedAt: new Date(),
        },
        $setOnInsert: {
          createdBy: actorUUID,
          createdAt: new Date(),
          projectID: project.projectID,
          remixerID: publishedRemixerID,
        },
      },
      {
        new: true,
        upsert: true,
        projection: { projectID: 1, remixerCurrentBook: 1, remixerID: 1, _id: 0 },
      },
    );
    const job = await ProjectRemixerJob.create({
      jobID: base62(10),
      projectID: id,
      userID: actorUUID,
      remixerID: remixerState?.remixerID ?? publishedRemixerID,
      status: "pending",
      messages: ["Remixer job created."],
    });

    runAsBulk(() => remixerService.runRemixerJob({
        jobID: job.jobID,
        projectID: id,
        remixerID: remixerState?.remixerID ?? publishedRemixerID,
        subdomain,
        coverId: project.libreCoverID ?? "",
        importGlossaryTerms: Boolean(importGlossaryTerms),
        importReferences: Boolean(importReferences),
      }))
      .catch((error: unknown) => {
        logger.error({ err: error }, "Failed to run remixer job");
      });

    return res.send({
      err: false,
      projectID: project.projectID,
      currentBook: remixerState?.remixerCurrentBook ?? [],
    });
  } catch (err) {
    if (err instanceof ProjectError) {
      return returnProjectError(res, err);
    }

    remixerLog.error({ err }, "publishRemixerProject unexpected error");
    return conductor500Err(res);
  }
};

const getRemixerJobStatus = async (
  req: ZodReqWithUser<z.infer<typeof GetRemixerProjectStateSchema>>,
  res: Response,
) => {
  try {
    const { id } = req.params;
    const job = await ProjectRemixerJob.findOne(
      { projectID: id },
      {
        status: 1,
        messages: 1,
        errorMessage: 1,
        createdPages: 1,
        skippedPages: 1,
        // Read by the reaper only; stripped from the response below.
        jobID: 1,
        projectID: 1,
        remixerID: 1,
        updatedAt: 1,
        _id: 0,
      },
    ).sort({ _id: -1 }).lean();
    const ctx = await ProjectContext.load(id);
    if (!ctx.canMember(req.user)) {
      return returnProjectError(res, new ProjectError("unauthorized"));
    }
    if (job) await remixerService.reapStaleRemixerJob(job);
    const { status, messages, errorMessage, createdPages, skippedPages } = job ?? {};
    return res.send({
      err: false,
      job: job ? { status, messages, errorMessage, createdPages, skippedPages } : null,
    });
  } catch (err) {
    if (err instanceof ProjectError) {
      return returnProjectError(res, err);
    }
    remixerLog.error({ err }, "getRemixerJobStatus unexpected error");
    return conductor500Err(res);
  }
};

const getRemixerProjectState = async (
  req: ZodReqWithUser<z.infer<typeof GetRemixerProjectStateSchema>>,
  res: Response,
) => {
  try {
    const { id } = req.params;

    const ctx = await ProjectContext.load(id);
    if (!ctx.canMember(req.user)) {
      return returnProjectError(res, new ProjectError("unauthorized"));
    }

    // Reconciling the saved book against the live TOC needs a MindTouch lookup,
    // but reading saved state must not depend on it: a project with no book, or
    // a transient upstream failure, has to still return the user's work rather
    // than a 500 the client shows as an empty book. A null TOC means "could not
    // check", and findDifference passes the saved book through untouched.
    const canResolveTOC = Boolean(ctx.doc.libreLibrary && ctx.doc.libreCoverID);
    const tocPromise: Promise<RemixerSubPage[] | null> = canResolveTOC
      ? new BookService({
          bookID: `${ctx.doc.libreLibrary}-${ctx.doc.libreCoverID}`,
        })
          .getBookTreeFull({ flatten: true })
          .then((tree) => (Array.isArray(tree) ? tree : null))
          .catch((err) => {
            remixerLog.error({ err }, "TOC lookup failed; serving unreconciled state");
            return null;
          })
      : Promise.resolve(null);

    const [toc, remixerState] = await Promise.all([
      tocPromise,
      ProjectRemixer.findOne(
        { projectID: id },
        {
          projectID: 1,
          archived: 1,
          remixerCurrentBook: 1,
          autoNumbering: 1,
          copyModeState: 1,
          pathLevelFormats: 1,
          updatedAt: 1,
          updatedBy: 1,
          _id: 0,
        },
      )
        .sort({ updatedAt: -1 })
        .exec(),
    ]);

    // An archived state is never served as a book, so there is nothing to
    // reconcile and nothing worth reporting as untracked.
    const isArchived = Boolean(remixerState?.archived);
    const { mutated, untracked, reparented } = isArchived
      ? { mutated: [], untracked: [], reparented: [] }
      : remixerService.findDifference(
          remixerState?.remixerCurrentBook ?? [],
          toc,
        );
    // find user by updatedBy
    const updatedByUser = await User.findOne(
      { uuid: { $eq: remixerState?.updatedBy } },
      { name: 1, email: 1, _id: 0 },
    );
    const LatestPublishedJob = await ProjectRemixerJob.findOne(
      { projectID: id , status: "success"},
      { status: 1, messages: 1, errorMessage: 1, updatedAt: 1, _id: 0 },
    ).sort({ _id: -1 });

    return res.send({
      err: false,
      projectID: id,
      currentBook: mutated,
      autoNumbering: remixerState?.autoNumbering,
      copyModeState: remixerState?.copyModeState,
      pathLevelFormats: remixerState?.pathLevelFormats ?? [],
      updatedAt: remixerState?.updatedAt,
      updatedBy: updatedByUser
        ? `${updatedByUser.firstName ? updatedByUser.firstName : ""} ${updatedByUser?.lastName ? updatedByUser.lastName : ""} ${updatedByUser?.email ? updatedByUser.email : ""}`
        : "",
      untracked,
      reparented,
      // Whether the book was actually checked against the live TOC. False means
      // the lookup was unavailable, so an empty `untracked` proves nothing.
      reconciled: toc !== null && !isArchived,
      publishedAt: LatestPublishedJob?.updatedAt ?? undefined,
    });
  } catch (err) {
    if (err instanceof ProjectError) {
      return returnProjectError(res, err);
    }

    remixerLog.error({ err }, "getRemixerProjectState unexpected error");
    return conductor500Err(res);
  }
};

const deleteRemixerProjectState = async (
  req: ZodReqWithUser<z.infer<typeof GetRemixerProjectStateSchema>>,
  res: Response,
) => {
  try {
    const { id } = req.params;

    const ctx = await ProjectContext.load(id);
    if (!ctx.canMember(req.user)) {
      return returnProjectError(res, new ProjectError("unauthorized"));
    }

    await ProjectRemixer.deleteOne({ projectID: { $eq: id } });

    return res.send({
      err: false,
      projectID: id,
      currentBook: [],
    });
  } catch (err) {
    if (err instanceof ProjectError) {
      return returnProjectError(res, err);
    }

    remixerLog.error({ err }, "deleteRemixerProjectState unexpected error");
    return conductor500Err(res);
  }
};

const fetchPage = async (
  req: ZodReqWithUser<z.infer<typeof GetRemixerPageSchema>>,
  res: Response,
) => {
  try {
    const { subdomain, path, option, pageDetails, currentbook } = req.body;
    const {
      includeMatter = false,
      linkTitle = false,
      full = false,
    } = option ?? {};

    const numericPath = Number(path);
    const isNumber = !isNaN(numericPath);
    // A loop, not /\/+$/: that regex is quadratic on long runs of "/".
    let end = path.length;
    while (path[end - 1] === "/") end--;
    // The SDK takes an ID, "home", or a raw path (it adds the "=" and encoding).
    const pageRef = isNumber
      ? numericPath <= 0
        ? "home"
        : numericPath
      : path.slice(0, end);

    const expert = await ExpertWithSSM.getInstance().forLibrary(subdomain);
    // `limit` isn't in the SDK's getPage param type, but the SDK forwards it as-is.
    const getPageDetails = () =>
      expert.pages.getPage(pageRef, { limit: 1000 } as GetPageParams);

    let data: unknown;
    try {
      data = pageDetails
        ? await getPageDetails()
        : await expert.pages.getPageSubpages(pageRef, { limit: "all" });
    } catch (err) {
      if (!ExpertError.isExpertError(err) || !err.status) throw err;
      const body = err.responseData as
        | string
        | { message?: string; error?: string }
        | undefined;
      const upstreamMessage =
        typeof body === "string" ? body : body?.message ?? body?.error ?? "";
      const statusMessage = err.statusText || "Request failed";
      const cleanUpstreamMessage =
        normalizeUpstreamErrorMessage(upstreamMessage);
      const messageSuffix = cleanUpstreamMessage
        ? `: ${cleanUpstreamMessage}`
        : "";
      throw new FetchPageError(
        `Failed to fetch remixer page (${err.status} ${statusMessage})${messageSuffix}`,
        err.status,
      );
    }
    if (pageDetails) {
      const remixerPageDetails = remixerService.mapToRemixerPageDetailsResponse(
        data,
        currentbook,
      );
      return res.send({
        err: false,
        response: remixerPageDetails,
      });
    }
    let parentID: string | undefined = isNumber ? path : undefined;

    if (!parentID) {
      // Best effort, as before: an HTTP failure here leaves parentID unset.
      const details = await getPageDetails().catch((err) => {
        if (ExpertError.isExpertError(err) && err.status) return null;
        throw err;
      });
      if (details) parentID = String(details["@id"] ?? "");
    }

    let responseData = remixerService.mapToRemixerSubPageResponse(
      data,
      parentID,
    );
    // console.log(responseData.length);

    const userId = req.user?.decoded?.uuid;
    const isWorkbenchRoot =
      String(path).toLowerCase() === "home" || (isNumber && numericPath <= 0);

    if (path.toLowerCase().includes("workbench") && userId) {
      const allowedCoverIDs = await getUserWorkbenchProjects(subdomain, userId);
      if (allowedCoverIDs.length > 0) {
        const allowedSet = new Set(allowedCoverIDs);
        responseData = responseData.filter((page) =>
          allowedSet.has(page["@id"]),
        );
      }
    }

    return res.send({
      err: false,
      response: responseData,
    });
  } catch (error) {
    const statusCode = error instanceof FetchPageError ? error.statusCode : 500;
    return res.status(statusCode).send({
      err: true,
      errMsg: getFetchPageErrorMessage(error),
    });
  }
};

const getRemixerPageTree = async (
  req: ZodReqWithUser<z.infer<typeof GetRemixerPageTreeSchema>>,
  res: Response,
) => {
  try {
    const { subdomain, path, options = { flatten: true, preserveConfigs: true } } = req.body;
    const { flatten, preserveConfigs } = options;
    const ctx = await ProjectContext.load(req.params.id);
    if (!ctx.canMember(req.user)) {
      return returnProjectError(res, new ProjectError("unauthorized"));
    }

    const bookService = new BookService({
      bookID: `${subdomain}-${path}`,
    });
    const [tree, remixerState] = await Promise.all([
      bookService.getBookTreeFull({ flatten }),
      preserveConfigs
        ? ProjectRemixer.findOne(
            { projectID: req.params.id, archived: false },
            { remixerCurrentBook: 1, _id: 0 },
          )
            .sort({ updatedAt: -1 })
            .exec()
        : Promise.resolve(null),
    ]);

    // Fingerprint the raw live tree, before any saved configs are overlaid.
    const fingerprint = Array.isArray(tree)
      ? remixerService.computeLiveBookFingerprint(tree)
      : undefined;

    let response = tree;
    if (
      preserveConfigs &&
      Array.isArray(tree) &&
      remixerState?.remixerCurrentBook?.length
    ) {
      response = remixerService.mergeTocWithSavedConfigs(
        tree,
        remixerState.remixerCurrentBook,
      );
    }

    return res.send({
      err: false,
      response,
      fingerprint,
    });
  } catch (error) {
    if (error instanceof ProjectError) {
      return returnProjectError(res, error);
    }

    remixerLog.error({ err: error }, "getRemixerPageTree unexpected error");
    return conductor500Err(res);
  }
};

const createMatter = async (
  req: ZodReqWithUser<z.infer<typeof CreateMatterSchema>>,
  res: Response,
) => {
  try {
    const { id } = req.params;
    const { type, overwrite } = req.body;

    const ctx = await ProjectContext.load(id);
    if (!ctx.canMember(req.user)) {
      return returnProjectError(res, new ProjectError("unauthorized"));
    }

    if (!ctx.doc.libreLibrary || !ctx.doc.libreCoverID) {
      return res.status(400).send({
        err: true,
        errMsg: "Project is not attached to a library book; cannot create matter.",
      });
    }

    const bookService = new BookService({
      bookID: `${ctx.doc.libreLibrary}-${ctx.doc.libreCoverID}`,
    });

    const coverPage = await bookService.getCoverPage();
    if (!coverPage) {
      throw new Error("Failed to retrieve cover page for the book.");
    }

    const coverPageFullURL = coverPage["uri.ui"];
    if (!coverPageFullURL) {
      throw new Error("Failed to retrieve cover page URL for the book.");
    }

    const parseResult = parseLibreTextsURL(coverPageFullURL);
    if (!parseResult[0] || !parseResult[1]) {
      throw new Error("Failed to parse cover page URL for the book.");
    }

    const coverPagePath = parseResult[1]; // Second element is the path part of the URL
    const coverPageTitle = coverPage["title"];
    const coverPageSummary = coverPage["summary"];

    const toRun: Promise<void>[] = [];

    if (type === "both" || type === "front") {
      toRun.push(
        bookService.createDefaultFrontMatter({
          coverPagePath,
          coverPageFullURL,
          titlePageInfo: {
            title: coverPageTitle ?? "",
            summary: coverPageSummary ?? "",
            author: "",
          },
          overwriteExisting: overwrite
        }),
      );
    }

    if (type === "both" || type === "back") {
      toRun.push(bookService.createDefaultBackMatter({ coverPagePath, overwriteExisting: overwrite }));
    }

    await Promise.all(toRun);

    return res.send({
      err: false,
      message: `Successfully created ${type} matter.`,
    });
  } catch (error) {
    if (error instanceof ProjectError) {
      return returnProjectError(res, error);
    }
    logger.error({ err: error }, "createMatter failed");
    return conductor500Err(res);
  }
};

export default {
  getRemixerProject,
  saveRemixerProjectState,
  publishRemixerProject,
  getRemixerJobStatus,
  getRemixerProjectState,
  deleteRemixerProjectState,
  fetchPage,
  getRemixerPageTree,
  createMatter,
};
