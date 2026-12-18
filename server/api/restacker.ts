import logger from "../logger.js";
import { runAsBulk } from "../util/CXOne/gate.js";
import { conductor500Err } from "../util/errorutils.js";
import { z } from "zod";
import Project from "../models/project";
import { ZodReqWithUser } from "../types";
import * as RestackerValidators from "./validators/Restacker";
import projectsAPI from "./projects";
import { Response } from "express";
import { randomUUID } from "node:crypto";
import BookService from "./services/book-service";
import Restacker from "../models/restacker";
import RestackerService, { type RestackerRefreshMode } from "../util/Restackerutil";
import AuthorshipService from "../util/Authorshiputil.js";
import {
  acquireScanLocks,
  ensureScanDocs,
  releaseScanLocks,
  resetScanPages,
  runBookScan,
  tryWithScanLocks,
  withScanLocks,
} from "../util/book-scan.js";
import { syncBookStructureFromToc } from "./services/provenance-capture-service.js";
import { replaceLicenseTags, type LicenseTarget } from "../util/book-scan.js";
import { LICENSE_VERSIONS, normalizeLicenseKey } from "../util/license-versions.js";
import { areLicenseKeysCompatible } from "../util/license-compatibility.js";
const LICENSES_WITHOUT_VERSION = new Set(["publicdomain", "arr", "ck12"]);

type RestackerLicenseLike = { label: string; raw: string; version?: string };

const EMPTY_LICENSE: RestackerLicenseLike = { label: "", raw: "" };

/** 409 message while a refresh or bulk update holds the restacker lock. */
const LICENSE_BUSY_MSG =
  "License data is being refreshed or updated. Try again once it has finished.";

/** Strips the "license:" prefix the API adds → "license:ccby" → "ccby" */
function parseLicenseKey(license?: RestackerLicenseLike): string | undefined {
  if (!license?.label) return undefined;
  // Retired identifiers still on library pages read as their current license ("gnu" → GPL).
  return normalizeLicenseKey(license.label.replace(/^license:/, ""));
}

function parseLicenseVersion(version?: string): string | undefined {
  if (!version) return undefined;
  const v = version.replace(/^licenseversion:/, "");
  return v.replace(/^(\d)(\d)$/, "$1.$2");
}

/**
 * Returns true/false if compatibility is known, or null if either license is
 * unrecognized. Mirrors client areLicensesCompatible(licenseAdption, licenseOrigin);
 * both read shared/license-compatibility.json.
 */
function areLicensesCompatible(
  licenseAdption?: RestackerLicenseLike,
  licenseOrigin?: RestackerLicenseLike,
): boolean | null {
  const keyAdption = parseLicenseKey(licenseAdption);
  const keyOrigin = parseLicenseKey(licenseOrigin);
  if (!keyAdption || !keyOrigin) return null;
  return areLicenseKeysCompatible(
    keyAdption,
    parseLicenseVersion(licenseAdption?.version),
    keyOrigin,
    parseLicenseVersion(licenseOrigin?.version),
  );
}

function formatVersionDigits(version?: string): string | undefined {
  if (!version) return undefined;
  if (version.includes(".")) {
    const [major, minor] = version.split(".");
    return `${major}${minor}`;
  }
  return version;
}

/** Same shape as client buildLicenseFromDraft — used for proposed-license checks. */
function buildLicenseFromDraft(
  license: string,
  version?: string,
): RestackerLicenseLike {
  if (!license) return EMPTY_LICENSE;
  const versionDigits = formatVersionDigits(version);
  return {
    label: license,
    raw: versionDigits ?? "",
    version: versionDigits,
  };
}

type LicenseConflict = {
  role: string;
  license: RestackerLicenseLike;
  pageTitle?: string;
};

/**
 * Mirrors client getProposedLicenseCompliance for a page (or book-cover) license change.
 * Returns only definitive incompatibilities (compatible === false).
 */
function findLicenseConflicts(params: {
  field: "book" | "page";
  proposedLicense: RestackerLicenseLike;
  bookLicense?: RestackerLicenseLike;
  sourceLicense?: RestackerLicenseLike;
  contentLicenses?: RestackerLicenseLike[];
  /** Required for book-wide checks: other pages' current page licenses. */
  allPages?: { title: string; pageLicense?: RestackerLicenseLike }[];
  /** For book-wide checks: the book's main page, whose content is the book's own. */
  bookMainPage?: { title: string; contentLicenses?: RestackerLicenseLike[] };
}): LicenseConflict[] {
  const {
    field,
    proposedLicense,
    bookLicense,
    sourceLicense,
    contentLicenses,
    allPages,
    bookMainPage,
  } = params;
  const conflicts: LicenseConflict[] = [];

  // Book license applies book-wide: proposed book ↔ each page license
  if (field === "book") {
    for (const page of allPages ?? []) {
      if (
        areLicensesCompatible(
          proposedLicense,
          page.pageLicense ?? EMPTY_LICENSE,
        ) === false
      ) {
        conflicts.push({
          role: "page",
          license: page.pageLicense ?? EMPTY_LICENSE,
          pageTitle: page.title,
        });
      }
    }
    // Book (adapting) ↔ each content license on the book's main page
    (bookMainPage?.contentLicenses ?? []).forEach((license, index) => {
      if (areLicensesCompatible(proposedLicense, license) === false) {
        conflicts.push({ role: `content ${index + 1}`, license, pageTitle: bookMainPage?.title });
      }
    });
    return conflicts;
  }

  const pageLicense = proposedLicense;
  const effectiveBookLicense = bookLicense ?? EMPTY_LICENSE;

  // 1. Book (adapting) ↔ Page (original)
  if (
    areLicensesCompatible(effectiveBookLicense, pageLicense) === false
  ) {
    conflicts.push({ role: "book", license: effectiveBookLicense });
  }

  // 2. Page ↔ Source — exact license+version match (client behavior). Versions only count
  // for licenses issued in versions, so a stray tag on e.g. Public Domain is ignored.
  const pageKey = parseLicenseKey(pageLicense);
  const sourceKey = parseLicenseKey(sourceLicense);
  if (sourceKey) {
    const pageVersion = parseLicenseVersion(pageLicense.version);
    const sourceVersion = parseLicenseVersion(sourceLicense?.version);
    const compatible =
      pageKey?.toLowerCase() === sourceKey.toLowerCase() &&
      (!LICENSE_VERSIONS[sourceKey] || (pageVersion ?? "") === (sourceVersion ?? ""));
    if (!compatible && sourceLicense) {
      conflicts.push({ role: "source", license: sourceLicense });
    }
  }

  // 3. Page ↔ each Content license
  (contentLicenses ?? []).forEach((license, index) => {
    if (areLicensesCompatible(pageLicense, license) === false) {
      conflicts.push({ role: `content ${index + 1}`, license });
    }
  });

  return conflicts;
}

/** The library tags for a license: `license:`… on a page, `booklicense:`… for the whole book. */
function buildLicenseTags(
  license: string,
  version?: string,
  target: LicenseTarget = "page",
): string[] {
  if (!license) return [];
  const prefix = target === "book" ? "booklicense" : "license";
  const tags = [`${prefix}:${license}`];
  const versionDigits = formatVersionDigits(version);
  if (
    versionDigits &&
    !LICENSES_WITHOUT_VERSION.has(license)
  ) {
    tags.push(`${prefix}version:${versionDigits}`);
  }
  return tags;
}

/**
 * The book license: the book main page's `booklicense:` tags, or that page's own license
 * while the book has none of its own (every book did before book licenses were split out).
 */
function bookLicenseOf(
  mainPage?: { license?: RestackerLicenseLike; bookLicense?: RestackerLicenseLike },
): RestackerLicenseLike | undefined {
  return mainPage?.bookLicense?.label ? mainPage.bookLicense : mainPage?.license;
}

function toRestackerLicense(
  license: string,
  version?: string,
): { label: string; raw: string; version?: string } | undefined {
  if (!license) return undefined;
  const versionDigits = formatVersionDigits(version);
  const versionTag = versionDigits
    ? `licenseversion:${versionDigits}`
    : "";
  return {
    label: `license:${license}`,
    raw: versionTag,
    version: versionTag || undefined,
  };
}

/**
 * Writes `license` onto only the given pages of the stored restacker, so concurrent
 * edits to other pages (e.g. a parent page and its subpages) can't overwrite each other.
 */
async function setStoredPageLicenses(
  projectID: string,
  pageIDs: string[],
  license: RestackerLicenseLike | undefined,
  field: "license" | "bookLicense" = "license",
) {
  if (pageIDs.length === 0) return;
  const path = `restackerCurrentBook.$[page].${field}`;
  await Restacker.updateOne(
    { projectID: { $eq: projectID } },
    license ? { $set: { [path]: license } } : { $unset: { [path]: "" } },
    { arrayFilters: [{ "page.id": { $in: pageIDs } }] },
  );
}

const getRestackerToc = async (
  req: ZodReqWithUser<
    z.infer<typeof RestackerValidators.GetRestackerPageSchema>
  >,
  res: Response,
) => {
  try {
    const { projectID } = req.params;
    const project = await Project.findOne({ projectID: { $eq: projectID } });
    if (!project) {
      return res.status(404).send({
        err: true,
        errMsg: "Project not found",
      });
    }
    if (!projectsAPI.checkProjectMemberPermission(project, req.user)) {
      return res.status(403).send({
        err: true,
        errMsg: "You do not have permission to access this project",
      });
    }
    if (!project.libreLibrary || !project.libreCoverID) {
      return res.status(400).send({
        err: true,
        errMsg: "Project does not have access to a LibreTexts book",
      });
    }
    const bookService = new BookService({
      bookID: `${project.libreLibrary}-${project.libreCoverID}`,
    });
    // Project-gated: the restacker lists and relicenses a book's own pages, so it
    // reads every page, hidden ones included.
    const toc = await bookService.getBookTOCNew({ includeRestricted: true });
    // Provenance: refresh the book's page structure from the TOC we already
    // hold. Throttled per book and never throws; not awaited so it can't
    // slow the response.
    void syncBookStructureFromToc(project.libreLibrary, project.libreCoverID, toc);
    var restacker = await Restacker.findOne({ projectID: { $eq: projectID } });
    if (!restacker) {
      type RestackerPage = {
        id: string;
        title: string;
        url: string;
        license: undefined;
        contentLicense: undefined;
        quotation: undefined;
      };
      const flattenPages = (pages: typeof toc.children): RestackerPage[] => {
        return (
          pages?.flatMap((page) => [
            {
              id: page.id,
              title: page.title,
              url: page.url,
              license: undefined,
              contentLicense: undefined,
              quotation: undefined,
            },
            ...flattenPages(page.children ?? []),
          ]) ?? []
        );
      };
      const restackerCurrentBook = flattenPages(toc?.children ?? []);
      const bookpage = {
        id: toc?.id,
        title: toc?.title,
        url: toc?.url,
        license: undefined,
        contentLicense: undefined,
        quotation: undefined,
      };
      restackerCurrentBook.unshift(bookpage);
      restacker = await Restacker.create({
        projectID: projectID,
        createdBy: req.user.decoded.uuid,
        updatedBy: req.user.decoded.uuid,
        restackerCurrentBook: restackerCurrentBook,
      });
    }

    const restackerService = new RestackerService();
    const restackerStatus = await restackerService.getRestackerStatus(restacker);

    // Start a fresh doc, or resume one whose run died mid-way (pending pages, stale lock).
    // The shared book scan fills the Restacker and the Attribution Manager together, and takes
    // both locks atomically, so concurrent calls can't double-run.
    if (restackerStatus.statusCode === "pending" && !restackerStatus.processing) {
      runAsBulk(() =>
        ensureScanDocs(project, req.user.decoded.uuid).then(() => runBookScan(project, "content")),
      ).catch((err) => {
          logger.error({ err, projectID }, "Book scan failed");
        });
    }
    return res.send({
      err: false,
      toc: toc,
      status: restackerStatus.statusCode,
    });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "getRestackerToc failed");
    return conductor500Err(res);
  }
};

const restackerReload = async (
  req: ZodReqWithUser<
    z.infer<typeof RestackerValidators.RestackerReloadSchema>
  >,
  res: Response,
) => {
  try {

    const { projectID } = req.params;
    const mode: RestackerRefreshMode = req.body?.mode ?? "content";
    const project = await Project.findOne({ projectID: { $eq: projectID } });
    if (!project) {
      return res.status(404).send({
        err: true,
        errMsg: "Project not found",
      });
    }


    if (!projectsAPI.checkProjectMemberPermission(project, req.user)) {
      return res.status(403).send({
        err: true,
        errMsg: "You do not have permission to access this project",
      });
    }
    if (!project.libreLibrary || !project.libreCoverID) {
      return res.status(400).send({
        err: true,
        errMsg: "Project does not have access to a LibreTexts book",
      });
    }
    const restackerService = new RestackerService();
    const status = await restackerService.getRestackerStatus(projectID);

    if (status.statusCode === "notfound"){
      return res.status(404).send({
        err: true,
        errMsg: "Restacker not found",
      });
    }

    // Pending pages alone don't block a reload: if their run died, the lock is stale
    // and reloading is how the user recovers.
    if (status.processing) {
      return res.status(400).send({
        err: true,
        errMsg: "Restacker is already processing",
      });
    }

    const bookService = new BookService({
      bookID: `${project.libreLibrary}-${project.libreCoverID}`,
    });
    const toc = await bookService.getBookTOCNew({ includeRestricted: true });

    // A refresh rescans the pages for the Restacker and the Attribution Manager together, so it
    // takes both tools' locks before resetting pages: a concurrent /toc request can't see an
    // all-pending doc and start a second run, and neither tool can be edited mid-scan.
    await ensureScanDocs(project, req.user.decoded.uuid);
    const locks = await acquireScanLocks(projectID);
    if (!locks) {
      return res.status(400).send({
        err: true,
        errMsg: "Restacker is already processing",
      });
    }

    try {
      // `page` keeps each page's content-level data (source/content licenses, quotation) and
      // only re-reads tags; pages new to the TOC have no content data yet, so they get a full
      // content scan. `content` drops all stored data so every page is re-scanned.
      await resetScanPages(project, locks, mode, req.user.decoded.uuid);
    } catch (err) {
      await Promise.all([
        RestackerService.releaseLock(projectID, locks.restacker),
        AuthorshipService.releaseLock(projectID, locks.authorship),
      ]);
      throw err;
    }

    // Fire-and-forget so the client doesn't wait; it polls /restacker/status for progress.
    // Started right after the reset so nothing between them can strand the locks.
    runAsBulk(() => runBookScan(project, mode, locks)).catch((err) => {
      logger.error({ err, projectID, mode }, "Restacker reload failed");
    });

    // Every page was just reset to pending.
    return res.send({
      err: false,
      toc: toc,
      status: "pending",
    });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "restackerReload failed");
    return conductor500Err(res);
  }
};

const getRestacker = async (
  req: ZodReqWithUser<
    z.infer<typeof RestackerValidators.GetRestackerPageSchema>
  >,
  res: Response,
) => {
  try {
    const { projectID } = req.params;
    const project = await Project.findOne({ projectID: { $eq: projectID } });
    if (!project) {
      return res.status(404).send({
        err: true,
        errMsg: "Project not found",
      });
    }
    if (!projectsAPI.checkProjectMemberPermission(project, req.user)) {
      return res.status(403).send({
        err: true,
        errMsg: "You do not have permission to access this project",
      });
    }
    const restacker = await Restacker.findOne({ projectID: { $eq: projectID } });
    if (!restacker) {
      return res.status(404).send({
        err: true,
        errMsg: "Restacker not found",
      });
    }
    return res.send({
      err: false,
      restacker: restacker.restackerCurrentBook.map((page) => {
        const licenseMap = new Map<string, { label: string; raw: string; version?: string }>();
        for (const license of page.contentLicense ?? []) {
          licenseMap.set(`${license.label}::${license.version}`, license);
        }

        return {
        id: page.id,
        license: {
          label: page.license?.label.split(":")[1],
          raw: page.license?.raw.split(":")[1],
          version: page.license?.version?.split(":")[1],
        },
        ...(page.bookLicense?.label && {
          bookLicense: {
            label: page.bookLicense.label.split(":")[1],
            raw: page.bookLicense.raw.split(":")[1],
            version: page.bookLicense.version?.split(":")[1],
          },
        }),
        contentLicense: licenseMap.size > 0 ? Array.from(licenseMap.values()) : undefined,
        sourceLicense: page.sourceLicense,
        quotation: page.quotation,
        status: page.status,
      }}),
    });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "getRestacker failed");
    return conductor500Err(res);
  }
};

const updateRestackerLicense = async (
  req: ZodReqWithUser<
    z.infer<typeof RestackerValidators.UpdateRestackerLicenseSchema>
  >,
  res: Response,
) => {
  try {
    const { projectID } = req.params;
    const { pageID, license, version, force } = req.body;

    const project = await Project.findOne({ projectID: { $eq: projectID } });
    if (!project) {
      return res.status(404).send({
        err: true,
        errMsg: "Project not found",
      });
    }
    if (!projectsAPI.checkProjectMemberPermission(project, req.user)) {
    
      return res.status(403).send({
        err: true,
        errMsg: "You do not have permission to access this project",
      });
    }
    if (!project.libreLibrary || !project.libreCoverID) {
      return res.status(400).send({
        err: true,
        errMsg: "Project does not have access to a LibreTexts book",
      });
    }

    const restackerBeforeUpdate = await Restacker.findOne({
      projectID: { $eq: projectID },
    });
    // A running refresh periodically rewrites every page, which would undo this edit.
    if (RestackerService.isLockActive(restackerBeforeUpdate)) {
      return res.status(409).send({
        err: true,
        errMsg: LICENSE_BUSY_MSG,
      });
    }
    const pageBeforeUpdate = restackerBeforeUpdate?.restackerCurrentBook.find(
      (entry) => entry.id === pageID,
    );
    const bookCoverId = project.libreCoverID;
    // The book license lives on the book's main page, which also has a license of its own.
    // Older clients sent only the main page's ID for a book license change.
    const field: LicenseTarget = req.body.field ?? (pageID === bookCoverId ? "book" : "page");
    if (field === "book" && pageID !== bookCoverId) {
      return res.status(400).send({
        err: true,
        errMsg: "The book license can only be set on the book's main page",
      });
    }
    const bookLicense = bookLicenseOf(
      restackerBeforeUpdate?.restackerCurrentBook.find((entry) => entry.id === bookCoverId),
    );
    if (!force) {
      const proposedLicense = buildLicenseFromDraft(license, version);
      const conflicts = parseLicenseKey(proposedLicense)
        ? findLicenseConflicts({
            field,
            proposedLicense,
            bookLicense,
            sourceLicense: pageBeforeUpdate?.sourceLicense,
            // Model field is singular `contentLicense` but stores an array
            // (client maps it to `contentLicenses`).
            contentLicenses: pageBeforeUpdate?.contentLicense,
            // Every page, the book's main page included, is checked against the book license.
            allPages:
              field === "book"
                ? (restackerBeforeUpdate?.restackerCurrentBook ?? [])
                    .map((entry) => ({
                      title: entry.title,
                      pageLicense: entry.license,
                    }))
                : undefined,
            bookMainPage:
              field === "book" && pageBeforeUpdate
                ? { title: pageBeforeUpdate.title, contentLicenses: pageBeforeUpdate.contentLicense }
                : undefined,
          })
        : [];
      if (conflicts.length > 0) {
        const conflictSummary = conflicts
          .map((c) => {
            const key = parseLicenseKey(c.license) ?? "unknown";
            return c.pageTitle
              ? `${c.role} "${c.pageTitle}" (${key})`
              : `${c.role} (${key})`;
          })
          .join(", ");
        return res.send({
          err: false,
          warning: true,
          warningMsg:
            field === "book"
              ? `The selected book license may be incompatible with: ${conflictSummary}. Apply anyway?`
              : `The selected license may be incompatible with this page's ${conflictSummary}. Apply anyway?`,
          conflicts,
        });
      }
    }

    const bookService = new BookService({
      bookID: `${project.libreLibrary}-${project.libreCoverID}`,
    });
  
    const canAccess = await bookService.canAccessPage(req.user.decoded.uuid, pageID);
    if (!canAccess) {
      return res.status(403).send({
        err: true,
        errMsg: "You do not have permission to update this page",
      });
    }

    const updatedLicense = toRestackerLicense(license, version);
    // Under both locks: a scan starting mid-edit would flush an older copy of the page over it,
    // and an Attribution Manager job could rewrite the same page's tags at the same time.
    const result = await tryWithScanLocks(projectID, async () => {
      const currentTags = (await bookService.getPageTags(pageID)).map((tag) => tag["@value"]);
      const { tags, pinnedBookLicense } = replaceLicenseTags(
        currentTags,
        buildLicenseTags(license, version, field),
        field,
        pageID === bookCoverId,
      );

      const [error, success] = await bookService.updatePageDetails(
        pageID,
        undefined,
        tags,
      );
      if (error || !success) return false;

      await setStoredPageLicenses(
        projectID,
        [pageID],
        updatedLicense,
        field === "book" ? "bookLicense" : "license",
      );
      if (pinnedBookLicense) {
        await setStoredPageLicenses(projectID, [pageID], pinnedBookLicense, "bookLicense");
      }
      return true;
    });

    if (!result.ran) {
      return res.status(409).send({
        err: true,
        errMsg: LICENSE_BUSY_MSG,
      });
    }
    if (!result.value) {
      return res.status(500).send({
        err: true,
        errMsg: "Failed to update page license",
      });
    }

    return res.send({
      err: false,
      license: updatedLicense
        ? {
            label: license,
            raw: formatVersionDigits(version) ?? "",
            version: formatVersionDigits(version),
          }
        : undefined,
    });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "updateRestackerLicense failed");
    return conductor500Err(res);
  }
};

/**
 * URL substrings that identify core pages which must always be Public Domain.
 * Mirrors PUBLIC_DOMAIN_PAGE_SUFFIXES in client/src/components/projects/Restacker/index.tsx
 */
const PUBLIC_DOMAIN_PAGE_SUFFIXES = [
  "00%3A_Front_Matter/02%3A_InfoPage",
  "00%3A_Front_Matter/03%3A_Table_of_Contents",
  "00%3A_Front_Matter/04%3A_Licensing",
  "zz%3A_Back_Matter/10%3A_Index",
  "zz%3A_Back_Matter/30%3A_Detailed_Licensing",
];

/** Max number of concurrent page-tag updates sent to the library during a bulk change. */
const BULK_LICENSE_CONCURRENCY = 5;

type BulkLicenseSkipReason =
  | "not-found"
  | "book"
  | "structural"
  | "unchanged"
  | "no-access"
  | "conflict";

/** A page's skip decision, reported back to the client. */
type LicenseSkip = {
  pageID: string;
  reason: BulkLicenseSkipReason;
  conflicts?: LicenseConflict[];
};

/** One page's license write in a background license job. */
type LicenseJobUpdate = {
  pageID: string;
  licenseTags: string[];
  storedLicense: RestackerLicenseLike | undefined;
  /** The page's own license (default), or the book license on the book's main page. */
  target?: LicenseTarget;
};

/**
 * Loads the project and its restacker for a license change, answering the request
 * itself (and returning null) when the user can't make it or a refresh is running.
 */
async function loadLicenseTarget(
  projectID: string,
  user: ZodReqWithUser<unknown>["user"],
  res: Response,
) {
  const project = await Project.findOne({ projectID: { $eq: projectID } });
  if (!project) {
    res.status(404).send({ err: true, errMsg: "Project not found" });
    return null;
  }
  if (!projectsAPI.checkProjectMemberPermission(project, user)) {
    res.status(403).send({
      err: true,
      errMsg: "You do not have permission to access this project",
    });
    return null;
  }
  if (!project.libreLibrary || !project.libreCoverID) {
    res.status(400).send({
      err: true,
      errMsg: "Project does not have access to a LibreTexts book",
    });
    return null;
  }
  const restacker = await Restacker.findOne({ projectID: { $eq: projectID } });
  if (!restacker) {
    res.status(404).send({ err: true, errMsg: "Restacker not found" });
    return null;
  }
  if (RestackerService.isLockActive(restacker)) {
    res.status(409).send({ err: true, errMsg: LICENSE_BUSY_MSG });
    return null;
  }
  const bookService = new BookService({
    bookID: `${project.libreLibrary}-${project.libreCoverID}`,
  });
  const bookPageIDs = new Set(
    await bookService.getBookPageIDs({ includeRestricted: true, cache: false }),
  );
  return {
    project,
    restacker,
    bookService,
    bookPageIDs,
    bookCoverId: project.libreCoverID,
    pagesById: new Map(restacker.restackerCurrentBook.map((entry) => [entry.id, entry])),
  };
}

/**
 * Starts a background license job under both scan locks and records it as the
 * restacker's `bulkLicenseJob`. Returns the job ID, or null (after answering 409)
 * when the locks are taken.
 */
async function startLicenseJob(params: {
  projectID: string;
  bookService: BookService;
  /** The book's main page, which keeps the book license as well as its own. */
  bookCoverId: string;
  updates: LicenseJobUpdate[];
  /** Written one at a time after every other update (the book cover goes last). */
  finalUpdates?: LicenseJobUpdate[];
  requested: number;
  skipped: number;
  res: Response;
}): Promise<string | null> {
  const { projectID, res } = params;
  const total = params.updates.length + (params.finalUpdates?.length ?? 0);

  // Hold both tools' locks for the whole job: a refresh flushes the entire page list and
  // would otherwise overwrite licenses written here, and an Attribution Manager job rewrites
  // the same pages' tags, so the two would undo each other's edits.
  const locks = await acquireScanLocks(projectID);
  if (!locks) {
    res.status(409).send({ err: true, errMsg: LICENSE_BUSY_MSG });
    return null;
  }

  const jobID = randomUUID();
  try {
    await Restacker.updateOne(
      { projectID: { $eq: projectID } },
      {
        $set: {
          bulkLicenseJob: {
            jobID,
            status: "running",
            total,
            processed: 0,
            updated: 0,
            failed: 0,
            skipped: params.skipped,
          },
        },
      },
    );
  } catch (err) {
    await releaseScanLocks(projectID, locks);
    throw err;
  }

  // Updating hundreds of pages takes minutes (two library calls per page), well past
  // proxy timeouts, so the work runs in the background and the client polls
  // /restacker/status for `bulkJob`.
  // runAsBulk: the bulk queue, and shutdown waits for the job and its failure write.
  runAsBulk(() =>
    withScanLocks(projectID, locks, () =>
      runBulkLicenseJob({
        projectID,
        jobID,
        bookService: params.bookService,
        bookCoverId: params.bookCoverId,
        updates: params.updates,
        finalUpdates: params.finalUpdates ?? [],
        requested: params.requested,
        skipped: params.skipped,
      }),
    ).catch(async (err) => {
      logger.error({ err, projectID, jobID }, "Bulk license update job failed");
      await Restacker.updateOne(
        { projectID: { $eq: projectID }, "bulkLicenseJob.jobID": { $eq: jobID } },
        { $set: { "bulkLicenseJob.status": "failed" } },
      ).catch((updateErr) => {
        logger.error({ err: updateErr, projectID, jobID }, "Failed to mark bulk license job failed");
      });
    }),
  );
  return jobID;
}

/**
 * Applies one license to many pages at once. Pages whose Source or Content
 * licenses conflict with the proposed license are skipped (never forced), as are
 * the book cover page and core pages that must stay Public Domain.
 * The client expands "recursive" selections into explicit page IDs.
 */
const bulkUpdateRestackerLicense = async (
  req: ZodReqWithUser<
    z.infer<typeof RestackerValidators.BulkUpdateRestackerLicenseSchema>
  >,
  res: Response,
) => {
  try {
    const { projectID } = req.params;
    const { pageIDs, license, version } = req.body;

    const target = await loadLicenseTarget(projectID, req.user, res);
    if (!target) return;
    const { bookService, bookPageIDs, bookCoverId, pagesById } = target;
    const proposedLicense = buildLicenseFromDraft(license, version);
    const proposedKey = parseLicenseKey(proposedLicense);
    const proposedVersion = parseLicenseVersion(proposedLicense.version);

    const skipped: LicenseSkip[] = [];
    const toUpdate: string[] = [];

    for (const pageID of new Set(pageIDs)) {
      const page = pagesById.get(pageID);
      if (!page) {
        skipped.push({ pageID, reason: "not-found" });
        continue;
      }
      if (
        PUBLIC_DOMAIN_PAGE_SUFFIXES.some((s) => page.url?.includes(s)) &&
        proposedKey !== "publicdomain"
      ) {
        skipped.push({ pageID, reason: "structural" });
        continue;
      }
      if (
        (parseLicenseKey(page.license) ?? "") === (proposedKey ?? "") &&
        (parseLicenseVersion(page.license?.version) ?? "") ===
          (proposedVersion ?? "")
      ) {
        skipped.push({ pageID, reason: "unchanged" });
        continue;
      }
      if (!bookPageIDs.has(pageID)) {
        skipped.push({ pageID, reason: "no-access" });
        continue;
      }
      // Only Source/Content conflicts block a bulk change; the book license is
      // the adapting license and is reviewed separately.
      const conflicts = proposedKey
        ? findLicenseConflicts({
            field: "page",
            proposedLicense,
            sourceLicense: page.sourceLicense,
            contentLicenses: page.contentLicense,
          }).filter((c) => c.role !== "book")
        : [];
      if (conflicts.length > 0) {
        skipped.push({ pageID, reason: "conflict", conflicts });
        continue;
      }
      toUpdate.push(pageID);
    }

    const responseLicense = proposedKey
      ? {
          label: license,
          raw: formatVersionDigits(version) ?? "",
          version: formatVersionDigits(version),
        }
      : undefined;

    if (toUpdate.length === 0) {
      return res.send({ err: false, license: responseLicense, queued: 0, skipped });
    }

    const licenseTags = buildLicenseTags(license, version);
    const storedLicense = toRestackerLicense(license, version);
    const jobID = await startLicenseJob({
      projectID,
      bookService,
      bookCoverId,
      updates: toUpdate.map((pageID) => ({ pageID, licenseTags, storedLicense })),
      requested: pageIDs.length,
      skipped: skipped.length,
      res,
    });
    if (!jobID) return;

    return res.send({
      err: false,
      license: responseLicense,
      jobID,
      queued: toUpdate.length,
      skipped,
    });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "bulkUpdateRestackerLicense failed");
    return conductor500Err(res);
  }
};

/**
 * Applies a license plan from the Restacker's "Suggest fixes": a license per page and,
 * optionally, a new book license. Each assignment is re-checked against the plan's book
 * license and skipped (never forced) when it conflicts. The book license is written last,
 * after the pages. If it would add a conflict to a page that has none today, the whole plan
 * is refused (409), so a plan is never half-applied.
 */
const applyRestackerLicensePlan = async (
  req: ZodReqWithUser<
    z.infer<typeof RestackerValidators.ApplyRestackerLicensePlanSchema>
  >,
  res: Response,
) => {
  try {
    const { projectID } = req.params;
    const { assignments, book } = req.body;

    const target = await loadLicenseTarget(projectID, req.user, res);
    if (!target) return;
    const { bookService, bookPageIDs, bookCoverId, pagesById } = target;

    const currentBook = bookLicenseOf(pagesById.get(bookCoverId));
    const proposedBook = book ? buildLicenseFromDraft(book.license, book.version) : undefined;
    const bookChanges =
      !!proposedBook &&
      ((parseLicenseKey(currentBook) ?? "") !== (parseLicenseKey(proposedBook) ?? "") ||
        (parseLicenseVersion(currentBook?.version) ?? "") !==
          (parseLicenseVersion(proposedBook.version) ?? ""));
    const effectiveBook = (bookChanges ? proposedBook : currentBook) ?? EMPTY_LICENSE;

    const skipped: LicenseSkip[] = [];
    const updates: LicenseJobUpdate[] = [];
    /** Each page's license once the plan is applied. */
    const finalLicenses = new Map(
      [...pagesById].map(([id, entry]) => [id, entry.license]),
    );
    const seen = new Set<string>();

    for (const { pageID, license, version } of assignments) {
      if (seen.has(pageID)) continue;
      seen.add(pageID);
      const page = pagesById.get(pageID);
      if (!page) {
        skipped.push({ pageID, reason: "not-found" });
        continue;
      }
      if (
        PUBLIC_DOMAIN_PAGE_SUFFIXES.some((s) => page.url?.includes(s)) &&
        license !== "publicdomain"
      ) {
        skipped.push({ pageID, reason: "structural" });
        continue;
      }
      const proposedLicense = buildLicenseFromDraft(license, version);
      if (
        (parseLicenseKey(page.license) ?? "") === license &&
        (parseLicenseVersion(page.license?.version) ?? "") ===
          (parseLicenseVersion(proposedLicense.version) ?? "")
      ) {
        skipped.push({ pageID, reason: "unchanged" });
        continue;
      }
      if (!bookPageIDs.has(pageID)) {
        skipped.push({ pageID, reason: "no-access" });
        continue;
      }
      const conflicts = findLicenseConflicts({
        field: "page",
        proposedLicense,
        bookLicense: effectiveBook,
        sourceLicense: page.sourceLicense,
        contentLicenses: page.contentLicense,
      });
      if (conflicts.length > 0) {
        skipped.push({ pageID, reason: "conflict", conflicts });
        continue;
      }
      const storedLicense = toRestackerLicense(license, version);
      finalLicenses.set(pageID, storedLicense);
      updates.push({
        pageID,
        licenseTags: buildLicenseTags(license, version),
        storedLicense,
      });
    }

    const finalUpdates: LicenseJobUpdate[] = [];
    if (book && bookChanges && proposedBook) {
      // Pages the plan leaves in conflict may conflict with any book license; only refuse
      // a book license that breaks a page that is fine today. The pages above were checked
      // against this book, so refusing it refuses the whole plan rather than half-applying it.
      const newConflicts: LicenseConflict[] = [];
      // Every page, the book's main page included, is checked against the book license.
      for (const [id, entry] of pagesById) {
        const finalLicense = finalLicenses.get(id);
        if (
          areLicensesCompatible(proposedBook, finalLicense ?? EMPTY_LICENSE) === false &&
          areLicensesCompatible(currentBook ?? EMPTY_LICENSE, entry.license ?? EMPTY_LICENSE) !==
            false
        ) {
          newConflicts.push({
            role: "page",
            license: finalLicense ?? EMPTY_LICENSE,
            pageTitle: entry.title,
          });
        }
      }
      // The main page's content is the book's own, so the book license must accept it too.
      const mainPage = pagesById.get(bookCoverId);
      for (const license of mainPage?.contentLicense ?? []) {
        if (
          areLicensesCompatible(proposedBook, license) === false &&
          areLicensesCompatible(currentBook ?? EMPTY_LICENSE, license) !== false
        ) {
          newConflicts.push({ role: "content", license, pageTitle: mainPage?.title });
        }
      }
      if (newConflicts.length > 0) {
        const titles = newConflicts
          .slice(0, 5)
          .map((c) => `"${c.pageTitle}"`)
          .join(", ");
        return res.status(409).send({
          err: true,
          errMsg: `The plan's book license would conflict with ${newConflicts.length} license(s) that are compliant today (${titles}${
            newConflicts.length > 5 ? ", …" : ""
          }). Reload the license data and suggest fixes again.`,
          conflicts: newConflicts,
        });
      }
      finalUpdates.push({
        pageID: bookCoverId,
        licenseTags: buildLicenseTags(book.license, book.version, "book"),
        storedLicense: toRestackerLicense(book.license, book.version),
        target: "book",
      });
    }

    const queued = updates.length + finalUpdates.length;
    if (queued === 0) {
      return res.send({ err: false, queued: 0, skipped });
    }

    const jobID = await startLicenseJob({
      projectID,
      bookService,
      bookCoverId,
      updates,
      finalUpdates,
      requested: assignments.length + (book ? 1 : 0),
      skipped: skipped.length,
      res,
    });
    if (!jobID) return;

    return res.send({ err: false, jobID, queued, skipped });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "applyRestackerLicensePlan failed");
    return conductor500Err(res);
  }
};

/**
 * Writes each update's license to its page on the library, recording progress and each
 * page's stored license as it goes so an interrupted job leaves consistent data.
 * `finalUpdates` run one at a time after all other pages (the book cover goes last).
 */
async function runBulkLicenseJob(params: {
  projectID: string;
  jobID: string;
  bookService: BookService;
  bookCoverId: string;
  updates: LicenseJobUpdate[];
  finalUpdates: LicenseJobUpdate[];
  requested: number;
  skipped: number;
}) {
  const { projectID, jobID, bookService, bookCoverId, updates, finalUpdates } = params;
  const jobFilter = {
    projectID: { $eq: projectID },
    "bulkLicenseJob.jobID": { $eq: jobID },
  };
  let updated = 0;
  let failed = 0;

  const updatePage = async ({
    pageID,
    licenseTags,
    storedLicense,
    target = "page",
  }: LicenseJobUpdate) => {
    let ok = false;
    try {
      const currentTags = (await bookService.getPageTags(pageID)).map((tag) => tag["@value"]);
      const { tags, pinnedBookLicense } = replaceLicenseTags(
        currentTags,
        licenseTags,
        target,
        pageID === bookCoverId,
      );
      const [error, success] = await bookService.updatePageDetails(pageID, undefined, tags);
      if (error || !success) throw new Error(error ?? "unknown");
      ok = true;
      await setStoredPageLicenses(
        projectID,
        [pageID],
        storedLicense,
        target === "book" ? "bookLicense" : "license",
      );
      if (pinnedBookLicense) {
        await setStoredPageLicenses(projectID, [pageID], pinnedBookLicense, "bookLicense");
      }
    } catch (err) {
      logger.warn({ err, projectID, pageID }, "Bulk license update failed for page");
    }
    if (ok) updated += 1;
    else failed += 1;
    await Restacker.updateOne(jobFilter, {
      $inc: {
        "bulkLicenseJob.processed": 1,
        [ok ? "bulkLicenseJob.updated" : "bulkLicenseJob.failed"]: 1,
      },
    }).catch((err) => {
      logger.warn({ err, projectID, jobID }, "Failed to record bulk license progress");
    });
  };

  const queue = [...updates];
  await Promise.all(
    Array.from(
      { length: Math.min(BULK_LICENSE_CONCURRENCY, queue.length) },
      async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          await updatePage(next);
        }
      },
    ),
  );
  for (const update of finalUpdates) {
    await updatePage(update);
  }

  // Counters are set outright at the end in case a progress write was lost.
  await Restacker.updateOne(jobFilter, {
    $set: {
      "bulkLicenseJob.status": "completed",
      "bulkLicenseJob.processed": updates.length + finalUpdates.length,
      "bulkLicenseJob.updated": updated,
      "bulkLicenseJob.failed": failed,
    },
  });

  logger.info(
    {
      projectID,
      requested: params.requested,
      updated,
      skipped: params.skipped,
      failed,
    },
    "Bulk license update finished",
  );
}

/**
 * Lightweight, pollable progress endpoint. Reads only the persisted status counts —
 * it never fetches the book TOC and never triggers a restacker run, so it is safe to poll.
 */
const getRestackerProgress = async (
  req: ZodReqWithUser<
    z.infer<typeof RestackerValidators.GetRestackerPageSchema>
  >,
  res: Response,
) => {
  try {
    const { projectID } = req.params;
    const project = await Project.findOne({ projectID: { $eq: projectID } });
    if (!project) {
      return res.status(404).send({
        err: true,
        errMsg: "Project not found",
      });
    }
    if (!projectsAPI.checkProjectMemberPermission(project, req.user)) {
      return res.status(403).send({
        err: true,
        errMsg: "You do not have permission to access this project",
      });
    }

    const restacker = await Restacker.findOne({ projectID: { $eq: projectID } });
    const restackerService = new RestackerService();
    const status = restacker
      ? await restackerService.getRestackerStatus(restacker)
      : { statusCode: "notfound" as const };

    // A job still "running" after its lock went stale died with the server.
    const bulkJob = restacker?.bulkLicenseJob
      ? {
          jobID: restacker.bulkLicenseJob.jobID,
          status:
            restacker.bulkLicenseJob.status === "running" &&
            !RestackerService.isLockActive(restacker)
              ? ("failed" as const)
              : restacker.bulkLicenseJob.status,
          total: restacker.bulkLicenseJob.total,
          processed: restacker.bulkLicenseJob.processed,
          updated: restacker.bulkLicenseJob.updated,
          failed: restacker.bulkLicenseJob.failed,
          skipped: restacker.bulkLicenseJob.skipped,
        }
      : undefined;

    return res.send({
      err: false,
      status: status.statusCode,
      processing: status.processing ?? false,
      bulkJob,
      total: status.total ?? 0,
      completed: status.completed ?? 0,
      failed: status.failed ?? 0,
      pending: status.pending ?? 0,
    });
  } catch (err) {
    logger.error({ err, projectID: req.params.projectID }, "getRestackerProgress failed");
    return conductor500Err(res);
  }
};

export default {
  getRestackerToc,
  getRestacker,
  getRestackerProgress,
  restackerReload,
  updateRestackerLicense,
  bulkUpdateRestackerLicense,
  applyRestackerLicensePlan,
};
