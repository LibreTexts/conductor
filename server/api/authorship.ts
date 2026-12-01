import logger from "../logger.js";
import { Response } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { conductor500Err } from "../util/errorutils.js";
import type { HydratedDocument } from "mongoose";
import { ProjectInterface } from "../models/project.js";
import {
  ProjectContext,
  ProjectError,
  returnProjectError,
} from "./services/project-context.js";
import { runAsBulk } from "../util/CXOne/gate.js";
import Author from "../models/author.js";
import Authorship, {
  AUTHORSHIP_DOC_VERSION,
  AuthorshipAuthorRef,
  AuthorshipPage,
} from "../models/authorship.js";
import { ZodReqWithUser } from "../types/index.js";
import * as AuthorshipValidators from "./validators/Authorship.js";
import { NAME_KEY_LOOKUP_REGEX } from "./validators/authors.js";
import BookService from "./services/book-service.js";
import AuthorshipService from "../util/Authorshiputil.js";
import RestackerService from "../util/Restackerutil.js";
import {
  acquireScanLocks,
  buildScanPageList,
  ensureScanDocs,
  releaseScanLocks,
  resetScanPages,
  runBookScan,
  tryWithScanLocks,
  withScanLocks,
} from "../util/book-scan.js";
import {
  addBookCredits,
  applyRoleChange,
  type CreditRole,
  isRoleChangeNoop,
  readAllCreditTags,
  readBookCredits,
  removeBookCredit,
  roleTagPrefix,
  type RoleChange,
} from "../util/author-tags.js";
import { isAuthorGroup } from "../util/author-groups.js";

const BUSY_MSG =
  "Attribution data is being refreshed or another update is running. Try again when it finishes.";

/** Max number of concurrent page-tag updates sent to the library during a bulk change. */
const BULK_CONCURRENCY = 5;

type ProjectReq = { params: { projectID: string }; user: ZodReqWithUser<unknown>["user"] };

/** A project known to have a library book. */
type BookProject = ProjectInterface & { libreLibrary: string; libreCoverID: string };

/**
 * Loads the project and checks the caller may work on it and that it has a library book. Sends
 * the error response and returns null when any of that fails.
 */
async function loadProject(req: ProjectReq, res: Response): Promise<BookProject | null> {
  let ctx: ProjectContext<HydratedDocument<ProjectInterface>>;
  try {
    ctx = await ProjectContext.load(req.params.projectID, { hydrate: true });
  } catch (err) {
    if (err instanceof ProjectError) {
      returnProjectError(res, err);
      return null;
    }
    throw err;
  }
  if (!ctx.canMember(req.user)) {
    returnProjectError(res, new ProjectError("unauthorized"));
    return null;
  }
  const project = ctx.doc;
  if (!project.libreLibrary || !project.libreCoverID) {
    res.status(400).send({
      err: true,
      errMsg: "Project does not have access to a LibreTexts book",
    });
    return null;
  }
  return project as BookProject;
}

const bookServiceFor = (project: ProjectInterface) =>
  new BookService({ bookID: `${project.libreLibrary}-${project.libreCoverID}` });

/** The book cover followed by every page in TOC order, each queued for a scan. */
async function buildPageList(project: ProjectInterface): Promise<AuthorshipPage[]> {
  return (await buildScanPageList(project)).map((p) => ({ ...p, status: "pending" as const }));
}

const getAuthorshipToc = async (
  req: ZodReqWithUser<z.infer<typeof AuthorshipValidators.GetAuthorshipSchema>>,
  res: Response,
) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const { projectID } = req.params;

    const toc = await bookServiceFor(project).getBookTOCNew({ includeRestricted: true });
    let doc = await Authorship.findOne({ projectID: { $eq: projectID } });
    if (!doc) {
      doc = await Authorship.create({
        projectID,
        version: AUTHORSHIP_DOC_VERSION,
        createdBy: req.user.decoded.uuid,
        updatedBy: req.user.decoded.uuid,
        pages: await buildPageList(project),
      });
    } else if (!AuthorshipService.isLockActive(doc) && doc.version !== AUTHORSHIP_DOC_VERSION) {
      // Stored in an older shape (before credits had roles): rescan every page.
      await Authorship.updateOne(
        { projectID: { $eq: projectID } },
        { $set: { pages: await buildPageList(project), version: AUTHORSHIP_DOC_VERSION } },
      );
      doc = await Authorship.findOne({ projectID: { $eq: projectID } });
    } else if (!AuthorshipService.isLockActive(doc)) {
      // Pages added to the book since the last scan are queued here, so they get scanned and can
      // be edited without a full refresh. Skipped while a run holds the lock: its next flush
      // rewrites the page list, and the pages are picked up on the next load instead.
      const known = new Set(doc.pages.map((p) => p.id));
      const missing = (await buildPageList(project)).filter((p) => !known.has(p.id));
      if (missing.length > 0) {
        await Authorship.updateOne(
          { projectID: { $eq: projectID } },
          { $push: { pages: { $each: missing } } },
        );
        doc = await Authorship.findOne({ projectID: { $eq: projectID } });
      }
    }

    const status = new AuthorshipService().getStatus(doc);
    // Start a fresh scan, or resume one whose run died (pending pages, stale lock). The shared
    // book scan fills the Attribution Manager and the License Restacker together, and takes both
    // locks atomically, so concurrent requests can't start two.
    if (status.statusCode === "pending" && !status.processing) {
      runAsBulk(() =>
        ensureScanDocs(project, req.user.decoded.uuid).then(() => runBookScan(project, "content")),
      ).catch((err) => logger.error({ err, projectID }, "Book scan failed"));
    }

    return res.send({ err: false, toc, status: status.statusCode });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "getAuthorshipToc failed");
    return conductor500Err(res);
  }
};

const reloadAuthorship = async (
  req: ZodReqWithUser<z.infer<typeof AuthorshipValidators.AuthorshipReloadSchema>>,
  res: Response,
) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const { projectID } = req.params;
    const mode = req.body?.mode ?? "content";

    if (!(await Authorship.exists({ projectID: { $eq: projectID } }))) {
      return res.status(404).send({ err: true, errMsg: "Authorship not found" });
    }
    // A refresh rescans the pages for the Attribution Manager and the License Restacker together,
    // so it takes both tools' locks before resetting pages (a concurrent /toc request then can't
    // start a second run, and neither tool can be edited mid-scan).
    await ensureScanDocs(project, req.user.decoded.uuid);
    const locks = await acquireScanLocks(projectID);
    if (!locks) return res.status(409).send({ err: true, errMsg: BUSY_MSG });

    try {
      await resetScanPages(project, locks, mode, req.user.decoded.uuid);
    } catch (err) {
      await Promise.all([
        RestackerService.releaseLock(projectID, locks.restacker),
        AuthorshipService.releaseLock(projectID, locks.authorship),
      ]);
      throw err;
    }

    runAsBulk(() => runBookScan(project, mode, locks)).catch((err) =>
      logger.error({ err, projectID, mode }, "Attribution rescan failed"),
    );

    return res.send({ err: false, status: "pending" });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "reloadAuthorship failed");
    return conductor500Err(res);
  }
};

type ResolvedAuthor = {
  nameKey: string;
  name: string;
  nameURL?: string;
  campusName?: string;
  isGroup: boolean;
};

/** Looks up the authors that tag values refer to by key. Values that aren't keys are ignored. */
async function resolveAuthorKeys(values: string[]): Promise<Map<string, ResolvedAuthor>> {
  const keys = [...new Set(values)].filter((v) => NAME_KEY_LOOKUP_REGEX.test(v));
  if (keys.length === 0) return new Map();
  const authors = await Author.find(
    { orgID: process.env.ORG_ID, nameKey: { $in: keys } },
    { _id: 0, nameKey: 1, name: 1, nameURL: 1, campusName: 1, groupMembers: 1 },
  ).lean();
  return new Map(
    authors.map((a) => [
      a.nameKey,
      {
        nameKey: a.nameKey,
        name: a.name,
        nameURL: a.nameURL,
        campusName: a.campusName,
        isGroup: isAuthorGroup(a),
      },
    ]),
  );
}

const getAuthorship = async (
  req: ZodReqWithUser<z.infer<typeof AuthorshipValidators.GetAuthorshipSchema>>,
  res: Response,
) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;

    const doc = await Authorship.findOne({ projectID: { $eq: req.params.projectID } }).lean();
    if (!doc) return res.status(404).send({ err: true, errMsg: "Authorship not found" });

    const allRefs = doc.pages.flatMap((p) => [
      ...(p.pageCredits ?? []),
      ...(p.sourceCredits ?? []),
      ...(p.contentCredits ?? []),
      ...(p.bookCredits ?? []),
    ]);
    const authors = await resolveAuthorKeys(allRefs.map((r) => r.value));
    // An unresolved ref is shown as its raw text (e.g. an older `author@<Name>` tag).
    const resolve = (ref: AuthorshipAuthorRef) => ({ ...ref, author: authors.get(ref.value) });

    return res.send({
      err: false,
      bookPageID: project.libreCoverID,
      pages: doc.pages.map((p) => ({
        id: p.id,
        title: p.title,
        url: p.url,
        status: p.status,
        pageCredits: (p.pageCredits ?? []).map(resolve),
        sourceCredits: (p.sourceCredits ?? []).map(resolve),
        contentCredits: (p.contentCredits ?? []).map(resolve),
        bookCredits: (p.bookCredits ?? []).map(resolve),
      })),
    });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "getAuthorship failed");
    return conductor500Err(res);
  }
};

const getAuthorshipStatus = async (
  req: ZodReqWithUser<z.infer<typeof AuthorshipValidators.GetAuthorshipSchema>>,
  res: Response,
) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;

    const doc = await Authorship.findOne({ projectID: { $eq: req.params.projectID } });
    const status = new AuthorshipService().getStatus(doc);
    // A job still "running" after its lock went stale died with the server.
    const bulkJob = doc?.bulkJob
      ? {
          ...doc.toObject().bulkJob,
          status:
            doc.bulkJob.status === "running" && !AuthorshipService.isLockActive(doc)
              ? ("failed" as const)
              : doc.bulkJob.status,
        }
      : undefined;

    return res.send({
      err: false,
      status: status.statusCode,
      processing: "processing" in status ? status.processing : false,
      total: "total" in status ? status.total : 0,
      completed: "completed" in status ? status.completed : 0,
      failed: "failed" in status ? status.failed : 0,
      pending: "pending" in status ? status.pending : 0,
      bulkJob,
    });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "getAuthorshipStatus failed");
    return conductor500Err(res);
  }
};

/** Checks the author exists and has a key. Returns an error message, or null when it is fine. */
async function checkAuthorKey(authorKey: string | null): Promise<string | null> {
  if (typeof authorKey !== "string") return null;
  const exists = await Author.exists({ orgID: process.env.ORG_ID, nameKey: { $eq: authorKey } });
  return exists ? null : `No author has the key "${authorKey}".`;
}


/**
 * Writes one or more roles' tags on one library page, leaving every other tag (other roles included) in
 * place. Returns the page's credit tags as they now stand, for storing.
 */
async function writePageCredit(
  bookService: BookService,
  pageID: string,
  changes: RoleChange[],
): Promise<AuthorshipAuthorRef[]> {
  const current = (await bookService.getPageTags(pageID)).map((t) => t["@value"]);
  const next = changes.reduce(applyRoleChange, current);
  // Written as-is: `updatePageDetails` keeps the page's existing system tags (credit tags among
  // them), so clearing a credit through it would silently do nothing.
  await bookService.setPageTags(pageID, next);
  return readAllCreditTags(next);
}

/**
 * Records a page's credit tags on its stored entry, so the table reflects the change without a
 * rescan. Stores exactly what the page now carries (e.g. an `authorname:` tag left in place).
 */
async function setStoredPageCredits(
  projectID: string,
  pageID: string,
  refs: AuthorshipAuthorRef[],
) {
  const path = "pages.$[page].pageCredits";
  await Authorship.updateOne(
    { projectID: { $eq: projectID } },
    refs.length ? { $set: { [path]: refs } } : { $unset: { [path]: "" } },
    { arrayFilters: [{ "page.id": { $eq: pageID } }] },
  );
}

/** Applying the change to the page's stored tags would change nothing. */
const isUnchanged = (page: AuthorshipPage, change: RoleChange) =>
  isRoleChangeNoop(
    (page.pageCredits ?? [])
      .filter((r) => r.role === change.role && r.tag === roleTagPrefix(change.role))
      .map((r) => r.value),
    change,
  );

const updateAuthorshipAuthor = async (
  req: ZodReqWithUser<z.infer<typeof AuthorshipValidators.UpdateAuthorshipAuthorSchema>>,
  res: Response,
) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const { projectID } = req.params;
    const { pageID, role, action, authorKey } = req.body;

    const doc = await Authorship.findOne({ projectID: { $eq: projectID } });
    if (!doc) return res.status(404).send({ err: true, errMsg: "Authorship not found" });
    // A running scan periodically rewrites every page entry, which would undo this edit.
    if (AuthorshipService.isLockActive(doc)) {
      return res.status(409).send({ err: true, errMsg: BUSY_MSG });
    }

    // Removing takes the tag value as written, which needn't be an author record.
    const authorError = action === "remove" ? null : await checkAuthorKey(authorKey);
    if (authorError) return res.status(400).send({ err: true, errMsg: authorError });

    const bookService = bookServiceFor(project);
    if (!(await bookService.canAccessPage(req.user.decoded.uuid, pageID))) {
      return res.status(403).send({
        err: true,
        errMsg: "You do not have permission to update this page",
      });
    }

    const result = await tryWithScanLocks(projectID, async () => {
      const credits = await writePageCredit(bookService, pageID, [{ role, action, authorKey }]);
      await setStoredPageCredits(projectID, pageID, credits);
      return credits;
    });
    if (!result.ran) return res.status(409).send({ err: true, errMsg: BUSY_MSG });

    return res.send({ err: false, pageID, role, action, authorKey, pageCredits: result.value });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "updateAuthorshipAuthor failed");
    return conductor500Err(res);
  }
};

type BulkSkipReason = "not-found" | "unchanged" | "no-access";

/**
 * Applies one change (set, add or remove one person in a role) to many pages. Runs in the background (two library calls per page take
 * minutes for a large book) while holding the scan lock, and the client polls /status.
 */
const bulkUpdateAuthorshipAuthor = async (
  req: ZodReqWithUser<z.infer<typeof AuthorshipValidators.BulkUpdateAuthorshipAuthorSchema>>,
  res: Response,
) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const { projectID } = req.params;
    const { pageIDs, role, action, authorKey } = req.body;
    const change: RoleChange = { role, action, authorKey };

    const doc = await Authorship.findOne({ projectID: { $eq: projectID } });
    if (!doc) return res.status(404).send({ err: true, errMsg: "Authorship not found" });
    if (AuthorshipService.isLockActive(doc)) {
      return res.status(409).send({ err: true, errMsg: BUSY_MSG });
    }

    const authorError = action === "remove" ? null : await checkAuthorKey(authorKey);
    if (authorError) return res.status(400).send({ err: true, errMsg: authorError });

    const bookService = bookServiceFor(project);
    const bookPageIDs = new Set(await bookService.getBookPageIDs({ includeRestricted: true, cache: false }));
    const pagesById = new Map(doc.pages.map((p) => [p.id, p]));

    const skipped: { pageID: string; reason: BulkSkipReason }[] = [];
    const updates = new Map<string, RoleChange[]>();
    for (const pageID of new Set(pageIDs)) {
      const page = pagesById.get(pageID);
      if (!page) skipped.push({ pageID, reason: "not-found" });
      else if (isUnchanged(page, change)) skipped.push({ pageID, reason: "unchanged" });
      else if (!bookPageIDs.has(pageID)) skipped.push({ pageID, reason: "no-access" });
      else updates.set(pageID, [change]);
    }

    return await queueBulkJob(res, { projectID, bookService, updates, skipped });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "bulkUpdateAuthorshipAuthor failed");
    return conductor500Err(res);
  }
};

/**
 * Adds possibly different people per page and role in one background job, e.g. the Quick Fix
 * that fills missing roles from each page's parent or from the book's attribution. People a
 * page already has in that role are skipped.
 */
const assignAuthorshipAuthors = async (
  req: ZodReqWithUser<z.infer<typeof AuthorshipValidators.AssignAuthorshipAuthorsSchema>>,
  res: Response,
) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const { projectID } = req.params;
    const { items } = req.body;

    const doc = await Authorship.findOne({ projectID: { $eq: projectID } });
    if (!doc) return res.status(404).send({ err: true, errMsg: "Authorship not found" });
    if (AuthorshipService.isLockActive(doc)) {
      return res.status(409).send({ err: true, errMsg: BUSY_MSG });
    }

    const keys = [...new Set(items.map((i) => i.authorKey))];
    const known = new Set(
      (
        await Author.find(
          { orgID: process.env.ORG_ID, nameKey: { $in: keys } },
          { _id: 0, nameKey: 1 },
        ).lean()
      ).map((a) => a.nameKey),
    );
    const unknown = keys.filter((k) => !known.has(k));
    if (unknown.length) {
      const more = unknown.length > 1 ? ` (and ${unknown.length - 1} more)` : "";
      return res.status(400).send({
        err: true,
        errMsg: `No author has the key "${unknown[0]}"${more}.`,
      });
    }

    const bookService = bookServiceFor(project);
    const bookPageIDs = new Set(await bookService.getBookPageIDs({ includeRestricted: true, cache: false }));
    const pagesById = new Map(doc.pages.map((p) => [p.id, p]));

    const skipped: { pageID: string; reason: BulkSkipReason }[] = [];
    const updates = new Map<string, RoleChange[]>();
    for (const { pageID, role, authorKey } of items) {
      const change: RoleChange = { role, action: "add", authorKey };
      const page = pagesById.get(pageID);
      if (!page) skipped.push({ pageID, reason: "not-found" });
      else if (isUnchanged(page, change)) skipped.push({ pageID, reason: "unchanged" });
      else if (!bookPageIDs.has(pageID)) skipped.push({ pageID, reason: "no-access" });
      // All of a page's changes go in one tag write; adding twice is harmless.
      else updates.set(pageID, [...(updates.get(pageID) ?? []), change]);
    }

    return await queueBulkJob(res, { projectID, bookService, updates, skipped });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "assignAuthorshipAuthors failed");
    return conductor500Err(res);
  }
};

/**
 * Takes both tools' locks, records a running bulk job and starts it in the background; the
 * client polls /status. Sends the response: the job and its counts, or why nothing was queued.
 * The License Restacker's lock is held too, so its license edits can't interleave with these
 * tag writes on the same pages.
 */
async function queueBulkJob(
  res: Response,
  params: {
    projectID: string;
    bookService: BookService;
    updates: Map<string, RoleChange[]>;
    skipped: { pageID: string; reason: BulkSkipReason }[];
  },
) {
  const { projectID, bookService, updates, skipped } = params;
  if (updates.size === 0) {
    return res.send({ err: false, queued: 0, skipped });
  }

  const locks = await acquireScanLocks(projectID);
  if (!locks) return res.status(409).send({ err: true, errMsg: BUSY_MSG });

  const jobID = randomUUID();
  try {
    await Authorship.updateOne(
      { projectID: { $eq: projectID } },
      {
        $set: {
          bulkJob: {
            jobID,
            status: "running",
            total: updates.size,
            processed: 0,
            updated: 0,
            failed: 0,
            skipped: skipped.length,
          },
        },
      },
    );
  } catch (err) {
    await releaseScanLocks(projectID, locks);
    throw err;
  }

  runAsBulk(() =>
    withScanLocks(projectID, locks, () =>
      runBulkJob({ projectID, jobID, bookService, updates }),
    ),
  ).catch(async (err) => {
    logger.error({ err, projectID, jobID }, "Bulk authorship update job failed");
    await Authorship.updateOne(
      { projectID: { $eq: projectID }, "bulkJob.jobID": { $eq: jobID } },
      { $set: { "bulkJob.status": "failed" } },
    ).catch((updateErr) =>
      logger.error({ err: updateErr, projectID, jobID }, "Failed to mark bulk job failed"),
    );
  });

  return res.send({ err: false, jobID, queued: updates.size, skipped });
}

async function runBulkJob(params: {
  projectID: string;
  jobID: string;
  bookService: BookService;
  updates: Map<string, RoleChange[]>;
}) {
  const { projectID, jobID, bookService, updates } = params;
  const pageIDs = [...updates.keys()];
  const jobFilter = { projectID: { $eq: projectID }, "bulkJob.jobID": { $eq: jobID } };
  let updated = 0;
  let failed = 0;

  const updatePage = async (pageID: string) => {
    let ok = false;
    try {
      const pageCredits = await writePageCredit(bookService, pageID, updates.get(pageID) ?? []);
      await setStoredPageCredits(projectID, pageID, pageCredits);
      ok = true;
    } catch (err) {
      logger.warn({ err, projectID, pageID }, "Bulk credit update failed for page");
    }
    if (ok) updated += 1;
    else failed += 1;
    await Authorship.updateOne(jobFilter, {
      $inc: { "bulkJob.processed": 1, [ok ? "bulkJob.updated" : "bulkJob.failed"]: 1 },
    }).catch((err) => logger.warn({ err, projectID, jobID }, "Failed to record bulk progress"));
  };

  const queue = [...pageIDs];
  await Promise.all(
    Array.from({ length: Math.min(BULK_CONCURRENCY, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        await updatePage(next);
      }
    }),
  );

  // Counters are set outright at the end in case a progress write was lost.
  await Authorship.updateOne(jobFilter, {
    $set: {
      "bulkJob.status": "completed",
      "bulkJob.processed": pageIDs.length,
      "bulkJob.updated": updated,
      "bulkJob.failed": failed,
    },
  });
  logger.info({ projectID, updated, failed }, "Bulk credit update finished");
}

/**
 * Rewrites the main page's tags through `transform` and stores its page and book credits as
 * they now stand. Only `book<role>@` tags are meant to change; every other tag is written back.
 */
async function writeBookCredits(
  project: BookProject,
  transform: (tags: string[]) => string[],
): Promise<{ pageCredits: AuthorshipAuthorRef[]; bookCredits: AuthorshipAuthorRef[] }> {
  const coverID = project.libreCoverID;
  const bookService = bookServiceFor(project);
  const current = (await bookService.getPageTags(coverID)).map((t) => t["@value"]);
  const next = transform(current);
  await bookService.setPageTags(coverID, next);

  const pageCredits = readAllCreditTags(next);
  const bookCredits = readBookCredits(next);
  const stored = { pageCredits, bookCredits };
  const set: Record<string, AuthorshipAuthorRef[]> = {};
  const unset: Record<string, ""> = {};
  for (const [field, value] of Object.entries(stored)) {
    if (value.length) set[`pages.$[page].${field}`] = value;
    else unset[`pages.$[page].${field}`] = "";
  }
  await Authorship.updateOne(
    { projectID: { $eq: project.projectID } },
    { $set: set, $unset: unset },
    { arrayFilters: [{ "page.id": { $eq: coverID } }] },
  );
  return { pageCredits, bookCredits };
}

/**
 * Loads the project and its Authorship doc for a book-credit change, and checks nothing is
 * running and the caller may edit the main page. Sends the error response and returns null
 * when any of that fails.
 */
async function loadForBookCreditChange(
  req: ProjectReq,
  res: Response,
): Promise<{ project: BookProject; pages: AuthorshipPage[] } | null> {
  const project = await loadProject(req, res);
  if (!project) return null;
  const doc = await Authorship.findOne({ projectID: { $eq: req.params.projectID } }).lean();
  if (!doc) {
    res.status(404).send({ err: true, errMsg: "Authorship not found" });
    return null;
  }
  // A running scan rewrites every page entry, which would undo this edit.
  if (AuthorshipService.isLockActive(doc)) {
    res.status(409).send({ err: true, errMsg: BUSY_MSG });
    return null;
  }
  if (!(await bookServiceFor(project).canAccessPage(req.user.decoded.uuid, project.libreCoverID))) {
    res.status(403).send({
      err: true,
      errMsg: "You do not have permission to update this book's main page",
    });
    return null;
  }
  return { project, pages: doc.pages };
}

/** Adds or removes one `book<role>@<key>` tag on the book's main page. */
const updateBookCredit = async (
  req: ZodReqWithUser<z.infer<typeof AuthorshipValidators.UpdateBookCreditSchema>>,
  res: Response,
) => {
  try {
    const { role, authorKey, action } = req.body;
    if (action === "add") {
      const authorError = await checkAuthorKey(authorKey);
      if (authorError) return res.status(400).send({ err: true, errMsg: authorError });
    }
    const loaded = await loadForBookCreditChange(req, res);
    if (!loaded) return;

    const result = await tryWithScanLocks(loaded.project.projectID, () =>
      writeBookCredits(loaded.project, (tags) =>
        action === "add"
          ? addBookCredits(tags, [{ role, key: authorKey }])
          : removeBookCredit(tags, role, authorKey),
      ),
    );
    if (!result.ran) return res.status(409).send({ err: true, errMsg: BUSY_MSG });
    return res.send({ err: false, pageID: loaded.project.libreCoverID, ...result.value });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "updateBookCredit failed");
    return conductor500Err(res);
  }
};

/**
 * Collects every page's own credits (main page included) from the last scan and adds the people
 * not yet credited on the book as `book<role>@` tags. Existing book credits are kept. Credits
 * that aren't author keys (older `author@<Name>` text, `authorname:`) can't become book tags and
 * are only counted. With `apply: false` it returns the preview without writing.
 */
const compileBookCredits = async (
  req: ZodReqWithUser<z.infer<typeof AuthorshipValidators.CompileBookCreditsSchema>>,
  res: Response,
) => {
  try {
    const loaded = await loadForBookCreditChange(req, res);
    if (!loaded) return;
    const { project, pages } = loaded;

    const refs = pages.flatMap((p) => p.pageCredits ?? []);
    const authors = await resolveAuthorKeys(
      refs.filter((r) => r.tag === roleTagPrefix(r.role)).map((r) => r.value),
    );
    const cover = pages.find((p) => p.id === project.libreCoverID);
    const credited = new Set((cover?.bookCredits ?? []).map((r) => `${r.role}|${r.value}`));

    const additions: { role: CreditRole; key: string; name: string }[] = [];
    let unlinked = 0;
    for (const ref of refs) {
      // `authorname:` values and older `author@<Name>` text don't name an author by key.
      const author = ref.tag === roleTagPrefix(ref.role) ? authors.get(ref.value) : undefined;
      if (!author) {
        unlinked += 1;
        continue;
      }
      const id = `${ref.role}|${author.nameKey}`;
      if (credited.has(id)) continue;
      credited.add(id);
      additions.push({ role: ref.role, key: author.nameKey, name: author.name });
    }

    if (!req.body?.apply || additions.length === 0) {
      return res.send({ err: false, applied: false, additions, unlinked });
    }

    const result = await tryWithScanLocks(project.projectID, () =>
      writeBookCredits(project, (tags) => addBookCredits(tags, additions)),
    );
    if (!result.ran) return res.status(409).send({ err: true, errMsg: BUSY_MSG });
    const credits = result.value;
    logger.info({ projectID: project.projectID, added: additions.length }, "Compiled book credits");
    return res.send({
      err: false,
      applied: true,
      additions,
      unlinked,
      pageID: project.libreCoverID,
      ...credits,
    });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "compileBookCredits failed");
    return conductor500Err(res);
  }
};

export default {
  getAuthorshipToc,
  reloadAuthorship,
  getAuthorship,
  getAuthorshipStatus,
  updateAuthorshipAuthor,
  bulkUpdateAuthorshipAuthor,
  assignAuthorshipAuthors,
  updateBookCredit,
  compileBookCredits,
};
