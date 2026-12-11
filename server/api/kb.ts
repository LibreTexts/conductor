import { attachmentBetaEnabled } from "../util/agentAttachments.js";
import logger from "../logger.js";
import { z } from "zod";
import {
  AddKbImageValidator,
  AgentDeleteSessionValidator,
  AgentMessageFeedbackValidator,
  AgentQueryLangGraphValidator,
  AgentSpeakValidator,
  AgentToggleServerValidator,
  AgentToggleToolValidator,
  CreateKBFeaturedPageValidator,
  CreateKBFeaturedVideoValidator,
  CreateKBPageValidator,
  DeleteKBFeaturedPageValidator,
  DeleteKBFeaturedVideoValidator,
  DeleteKBPageValidator,
  GetKBPageSubpagesValidator,
  GetKBPageValidator,
  GetKBTreeValidator,
  GetOEmbedValidator,
  SearchKBValidator,
  UpdateKBPageValidator,
} from "./validators/kb.js";
import { NextFunction, Request, Response } from "express";
import { conductor404Err, conductor500Err } from "../util/errorutils.js";
import KBPage, { KBPageInterface } from "../models/kbpage.js";
import authAPI from "./auth.js";
import { v4 } from "uuid";
import User from "../models/user.js";
import KBFeaturedPage from "../models/kbfeaturedpage.js";
import KBFeaturedVideo from "../models/kbfeaturedvideo.js";
import { ZodReqWithOptionalUser, ZodReqWithUser } from "../types/Express.js";
import multer from "multer";
import conductorErrors from "../conductor-errors.js";
import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ClientConfig,
} from "@aws-sdk/client-s3";
import { assembleUrl } from "../util/helpers.js";
import { addHeadingIds } from "../util/kb-headings.js";
import { sanitizeRichHtml } from "../util/sanitize-html.js";
import { AGENT_SPEECH_MODEL, DEFAULT_AGENT_VOICE, resolveAgentVoice, synthesizeAgentSpeech } from "../util/agentSpeech.js";
import { recordAgentUsageEvent } from "./services/agent-usage.js";
import { extractRealtimeUsage, extractTranscriptionUsage } from "../util/agentPricing.js";
import axios from "axios";
import FormData from "form-data";
import projectFilesAPI from "./projectfiles.js";
import OpenAI, { toFile } from 'openai';
import dotenv from "dotenv";
import { qdrantService } from './services/qdrant.js';
import { agentService } from "./services/agent.js";
import { mcpNetworkManager } from "../mcp/index.js";
import { ToolNetworkUnavailableError } from "../mcp/network-unavailable.js";

function getEnvKey(name: string): string | undefined {
  dotenv.config({ override: true });
  return process.env[name]?.trim();
}

// Initialize OpenAI client
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY, 
});

/**
 * Determines whether the requesting user is allowed to view internal-only KB pages.
 * Access is strictly limited to LibreTexts users with the harvester, support, or
 * superadmin role (explicit=true disables the campusadmin override). Works with both
 * a Mongo user document and req.user, since both carry a `roles` array.
 */
function _canViewInternalKB(user?: { roles?: any[] } | null): boolean {
  if (!user) return false;
  return authAPI.checkHasRole(
    user,
    "libretexts",
    ["harvester", "support", "superadmin"],
    true,
    true
  );
}

/**
 * Doc keys are referenced from application code, so changing one can hide help
 * links across the app. Only superadmins may set or clear them.
 */
function _canEditDocKey(user?: { roles?: any[] } | null): boolean {
  if (!user) return false;
  return authAPI.checkHasRole(user, "libretexts", "superadmin");
}

function _isDuplicateDocKeyErr(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === 11000 &&
    "docKey" in ((err as { keyPattern?: object }).keyPattern ?? {})
  );
}

const DUPLICATE_DOC_KEY_MSG = "Doc key already in use by another page";

async function getKBPage(
  req: ZodReqWithOptionalUser<z.infer<typeof GetKBPageValidator>>,
  res: Response
) {
  try {
    const { uuid, slug } = req.params;

    let matchObj = {};
    if (uuid) {
      matchObj = { uuid };
    } else if (slug) {
      matchObj = { slug: slug.toLowerCase() };
    }

    const kbPage = await KBPage.findOne(matchObj)
      .populate({
        path: "lastEditedBy",
        select: "uuid firstName lastName avatar",
      })
      .lean({ virtuals: true })
      .orFail();

    // Internal-only pages are hidden from unauthorized users. Return 404 (not 403)
    // to avoid leaking the existence of the page.
    if (kbPage.internalOnly && !_canViewInternalKB(req.user)) {
      return res.status(404).send({
        err: true,
        msg: "Page not found",
      });
    }

    return res.send({
      err: false,
      page: kbPage,
    });
  } catch (err: any) {
    logger.error({ err }, "getKBPage failed");
    if (
      typeof err === "object" &&
      err &&
      err.name === "DocumentNotFoundError"
    ) {
      return res.status(404).send({
        err: true,
        msg: "Page not found",
      });
    }
    return conductor500Err(res);
  }
}

/**
 * Maps each doc key to the current slug of its page, so in-app help links
 * survive slug renames. Only published, public pages are included: a link to a
 * page the reader can't open is worse than no link.
 */
async function getKBDocLinks(
  _req: Request,
  res: Response
) {
  try {
    const pages = await KBPage.find({
      docKey: { $exists: true, $ne: null },
      status: "published",
      internalOnly: { $ne: true },
    })
      .select("docKey slug")
      .lean();

    const links: Record<string, string> = {};
    for (const p of pages) {
      if (p.docKey) links[p.docKey] = p.slug;
    }

    res.set("Cache-Control", "public, max-age=300");
    return res.send({
      err: false,
      links,
    });
  } catch (err) {
    logger.error({ err }, "getKBDocLinks failed");
    return conductor500Err(res);
  }
}

/** Deepest level a KB page may sit at: 0 = root, 1 = child, 2 = grandchild. */
const KB_MAX_PAGE_DEPTH = 2;

type KBTreeNode = Pick<
  KBPageInterface,
  "uuid" | "title" | "slug" | "status" | "internalOnly"
> & { children: KBTreeNode[] };

/**
 * Checks that `pageUUID` (with any subpages) can sit under `parentUUID` without
 * exceeding KB_MAX_PAGE_DEPTH or creating a cycle.
 * @returns An error message for the editor, or null if the placement is valid.
 */
async function _checkKBParentPlacement(
  parentUUID: string | undefined,
  pageUUID?: string
): Promise<string | null> {
  if (!parentUUID) return null;
  if (parentUUID === pageUUID) return "A page cannot be its own parent.";

  let current = await KBPage.findOne({ uuid: { $eq: parentUUID } })
    .select("uuid parent")
    .lean();
  if (!current) return "The selected parent page does not exist.";

  // Walk up from the proposed parent to find its depth. A missing ancestor
  // ends the walk, matching how getKBTree surfaces orphans at the root.
  let parentDepth = 0;
  while (current?.parent && parentDepth <= KB_MAX_PAGE_DEPTH) {
    if (current.parent === pageUUID) {
      return "A page cannot be nested under one of its own subpages.";
    }
    current = await KBPage.findOne({ uuid: { $eq: current.parent } })
      .select("uuid parent")
      .lean();
    if (current) parentDepth++;
  }

  // Count how many levels of subpages travel with the page being moved.
  let subtreeHeight = 0;
  if (pageUUID) {
    let level = [pageUUID];
    while (level.length > 0 && subtreeHeight <= KB_MAX_PAGE_DEPTH) {
      const children = await KBPage.find({ parent: { $in: level } })
        .select("uuid")
        .lean();
      if (children.length === 0) break;
      subtreeHeight++;
      level = children.map((c) => c.uuid);
    }
  }

  if (parentDepth + 1 + subtreeHeight > KB_MAX_PAGE_DEPTH) {
    return `Insight articles can be nested at most ${KB_MAX_PAGE_DEPTH} levels below a root page.`;
  }
  return null;
}

async function getKBTree(
  req: ZodReqWithOptionalUser<z.infer<typeof GetKBTreeValidator>>,
  res: Response
) {
  try {
    const { uuid } = req.params;
    let isAuthorized = false;
    let canViewInternal = false;

    // If user is logged in, check their KB roles
    if (req.user) {
      const foundUser = await User.findOne({ uuid: { $eq: req.user.decoded.uuid } });
      if (
        foundUser &&
        authAPI.checkHasRole(foundUser, "libretexts", "superadmin")
      ) {
        isAuthorized = true;
      }
      if (_canViewInternalKB(foundUser)) {
        canViewInternal = true;
      }
    }

    // Restrict the tree to only published pages if the user is not authorized,
    // and always exclude internal-only pages from users who can't view them.
    const matchObj: Record<string, any> = {};
    if (!isAuthorized) {
      matchObj.status = "published";
    }
    if (!canViewInternal) {
      matchObj.internalOnly = { $ne: true };
    }

    const pages = await KBPage.find(matchObj)
      .select("uuid title slug status internalOnly parent")
      .lean();

    const nodes = new Map<string, KBTreeNode>();
    for (const p of pages) {
      nodes.set(p.uuid, {
        uuid: p.uuid,
        title: p.title,
        slug: p.slug,
        status: p.status,
        internalOnly: p.internalOnly,
        children: [],
      });
    }

    // A page whose parent isn't visible to this user surfaces at the root.
    const roots: KBTreeNode[] = [];
    for (const p of pages) {
      const node = nodes.get(p.uuid)!;
      const parentNode = p.parent ? nodes.get(p.parent) : undefined;
      if (parentNode) {
        parentNode.children.push(node);
      } else {
        roots.push(node);
      }
    }

    const sortByTitle = (list: KBTreeNode[]): KBTreeNode[] => {
      list.sort((a, b) => a.title.localeCompare(b.title));
      list.forEach((node) => sortByTitle(node.children));
      return list;
    };

    return res.send({
      err: false,
      tree: sortByTitle(roots),
    });
  } catch (err) {
    logger.error({ err }, "getKBTree failed");
    return conductor500Err(res);
  }
}

async function createKBPage(
  req: ZodReqWithUser<z.infer<typeof CreateKBPageValidator>>,
  res: Response
) {
  try {
    const {
      title,
      description,
      body,
      slug,
      status,
      parent,
      internalOnly,
      docKey,
    } = req.body;
    const { decoded } = req.user;

    const placementErr = await _checkKBParentPlacement(parent);
    if (placementErr) {
      return res.status(400).send({ err: true, errMsg: placementErr });
    }

    const editor = await User.findOne({ uuid: { $eq: decoded.uuid } }).orFail();

    const safeSlug = _generatePageSlug(title, slug);

    const kbPage = await KBPage.create({
      uuid: v4(),
      title,
      description,
      body: addHeadingIds(sanitizeRichHtml(body)),
      status,
      // Default to internal-only when unspecified so internal docs are never
      // inadvertently released to the public.
      internalOnly: internalOnly ?? true,
      slug: safeSlug,
      parent,
      ...(docKey && _canEditDocKey(req.user) && { docKey }),
      lastEditedByUUID: editor.uuid,
    });

    // Index all published pages for staff Answer-with-AI (including internal-only).
    // Public Insight agent filters internalOnly=false at search time.
    if (kbPage.status === "published" && kbPage.body) {
      try {
        await qdrantService.initializeCollection();
        await qdrantService.upsertKBPage(kbPage.toObject());
      } catch (err) {
        logger.error({ err }, "createKBPage failed");
      }
    }

    return res.send({
      err: false,
      page: kbPage,
    });
  } catch (err) {
    if (_isDuplicateDocKeyErr(err)) {
      return res.status(400).send({ err: true, errMsg: DUPLICATE_DOC_KEY_MSG });
    }
    logger.error({ err }, "createKBPage failed");
    return conductor500Err(res);
  }
}

async function imageUploadHandler(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const config = multer({
    storage: multer.memoryStorage(),
    limits: {
      files: 1,
      fileSize: 100000000,
    },
    fileFilter: (_req, file, cb) => {
      if (!file.mimetype.startsWith("image")) {
        return cb(new Error("notimagefile"));
      }
      return cb(null, true);
    },
  }).single("file");
  return config(req, res, (err) => {
    if (err) {
      let errMsg = conductorErrors.err53;
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        errMsg = conductorErrors.err60;
      }
      if (err.message === "notimagefile") {
        errMsg = conductorErrors.err55;
      }
      return res.status(400).send({
        err: true,
        errMsg,
      });
    }
    return next();
  });
}

async function addKBImage(
  req: z.infer<typeof AddKbImageValidator> & { file: Express.Multer.File },
  res: Response
) {
  try {
    const pageID = req.params.uuid;
    const page = await KBPage.findOne({ uuid: pageID }).orFail();

    if (
      !process.env.AWS_KBFILES_BUCKET ||
      !process.env.AWS_KBFILES_DOMAIN
    ) {
      throw new Error("Missing file storage config");
    }

    const storageClient = new S3Client({ region: process.env.AWS_KBFILES_REGION || process.env.AWS_REGION });
    const imageFile = req.file;

    if (!imageFile) {
      throw new Error("No image file provided");
    }

    const fileUUID = v4();
    const fileKey = `${page.uuid}/${fileUUID}`;

    const uploadResult = await storageClient.send(
      new PutObjectCommand({
        Bucket: process.env.AWS_KBFILES_BUCKET,
        Key: fileKey,
        Body: imageFile.buffer,
        ContentDisposition: `inline; filename="${fileUUID}"`,
        ContentType: imageFile.mimetype ?? "application/octet-stream",
      })
    );

    if (uploadResult.$metadata.httpStatusCode !== 200) {
      throw new Error("Failed to upload image");
    }

    const url = assembleUrl([
      "https://",
      process.env.AWS_KBFILES_DOMAIN,
      fileKey,
    ]);

    // Add the image URL to the page & save
    page.imgURLs = page.imgURLs ? [...page.imgURLs, url] : [url];
    await page.save();

    return res.send({
      err: false,
      url,
    });
  } catch (err) {
    logger.error({ err }, "addKBImage failed");
    return conductor500Err(res);
  }
}

async function updateKBPage(
  req: ZodReqWithUser<z.infer<typeof UpdateKBPageValidator>>,
  res: Response
) {
  try {
    const {
      title,
      description,
      body,
      status,
      slug,
      parent,
      internalOnly,
      docKey,
    } = req.body; // Image URLs should not be updated directly
    const { uuid } = req.params;
    const { decoded } = req.user;

    const safeURL = _generatePageSlug(title, slug);

    const editor = await User.findOne({ uuid: { $eq: decoded.uuid } }).orFail();
    const kbPage = await KBPage.findOne({ uuid }).orFail();

    // Only re-check placement on a move, so pages already deeper than the
    // limit stay editable.
    if (parent !== kbPage.parent) {
      const placementErr = await _checkKBParentPlacement(parent, kbPage.uuid);
      if (placementErr) {
        return res.status(400).send({ err: true, errMsg: placementErr });
      }
    }

    kbPage.title = title;
    kbPage.description = description;
    kbPage.body = addHeadingIds(sanitizeRichHtml(body));
    kbPage.slug = safeURL;
    kbPage.status = status;
    kbPage.internalOnly = internalOnly ?? kbPage.internalOnly; // Preserve existing value if not provided
    kbPage.parent = parent;
    kbPage.lastEditedByUUID = editor.uuid;
    // Undefined means "not sent", so the existing key is kept.
    if (docKey !== undefined && _canEditDocKey(req.user)) {
      kbPage.docKey = docKey || undefined;
    }

    const urlsToDelete = _checkForDeletedImages(body, kbPage.imgURLs);
    if (urlsToDelete.length > 0) {
      const deleteImagesResult = await _deleteKBImagesFromStorage(urlsToDelete);
      if (!deleteImagesResult) {
        logger.error("Failed to delete one or more images from storage"); // Silently fail, but log
      } else {
        // Remove the deleted images from the page
        kbPage.imgURLs = kbPage.imgURLs?.filter(
          (url) => !urlsToDelete.includes(url)
        );
      }
    }

    await kbPage.save();

    try {
      await qdrantService.initializeCollection();

      if (kbPage.status === "published" && kbPage.body) {
        // Upsert replaces old embedding with new content (includes internal-only for staff AI)
        await qdrantService.upsertKBPage(kbPage.toObject());
      } else {
        // Remove from vector DB if it's no longer published
        await qdrantService.deleteKBPage(kbPage.uuid);
      }
    } catch (err) {
      logger.error({ err }, "updateKBPage failed");
    }

    return res.send({
      err: false,
      page: kbPage,
    });
  } catch (err) {
    if (_isDuplicateDocKeyErr(err)) {
      return res.status(400).send({ err: true, errMsg: DUPLICATE_DOC_KEY_MSG });
    }
    logger.error({ err }, "updateKBPage failed");
    return conductor500Err(res);
  }
}

/**
 * Collects the UUIDs of every page nested below `uuid`, at any depth.
 */
async function _getKBDescendantUUIDs(uuid: string): Promise<string[]> {
  const seen = new Set<string>([uuid]);
  const descendants: string[] = [];
  let level = [uuid];
  while (level.length > 0) {
    const children = await KBPage.find({ parent: { $in: level } })
      .select("uuid")
      .lean();
    // `seen` guards against a cycle in bad data looping forever.
    level = children.map((c) => c.uuid).filter((id) => !seen.has(id));
    for (const id of level) {
      seen.add(id);
      descendants.push(id);
    }
  }
  return descendants;
}

async function getKBPageSubpages(
  req: z.infer<typeof GetKBPageSubpagesValidator>,
  res: Response
) {
  try {
    const { uuid } = req.params;
    await KBPage.findOne({ uuid: { $eq: uuid } }).orFail();

    const descendantUUIDs = await _getKBDescendantUUIDs(uuid);
    const subpages = await KBPage.find({ uuid: { $in: descendantUUIDs } })
      .select("uuid title slug parent")
      .sort({ title: 1 })
      .lean();

    return res.send({
      err: false,
      subpages,
    });
  } catch (err: any) {
    if (err.name === "DocumentNotFoundError") {
      return conductor404Err(res);
    }
    logger.error({ err }, "getKBPageSubpages failed");
    return conductor500Err(res);
  }
}

async function deleteKBPage(
  req: z.infer<typeof DeleteKBPageValidator>,
  res: Response
) {
  try {
    const { uuid } = req.params;
    const cascade = req.query?.cascade === "true";

    const page = await KBPage.findOne({ uuid }).orFail();

    // Subpages are deleted with their parent, but only when the client has
    // explicitly confirmed it.
    const descendantUUIDs = await _getKBDescendantUUIDs(uuid);
    if (descendantUUIDs.length > 0 && !cascade) {
      return res.status(409).send({
        err: true,
        errMsg: `This page has ${descendantUUIDs.length} subpage(s). Confirm that they should be deleted too.`,
      });
    }

    const uuids = [uuid, ...descendantUUIDs];
    const pages = await KBPage.find({ uuid: { $in: uuids } })
      .select("uuid imgURLs")
      .lean();
    const imgURLs = pages.flatMap((p) => p.imgURLs ?? []);
    if (imgURLs.length > 0) {
      const deleteImagesResult = await _deleteKBImagesFromStorage(imgURLs);
      if (!deleteImagesResult) {
        logger.error("Failed to delete one or more images from storage"); // Silently fail, but log
      }
    }

    await KBPage.deleteMany({ uuid: { $in: uuids } });
    await KBFeaturedPage.deleteMany({ page: { $in: uuids } });
    logger.info({ uuid, deletedCount: uuids.length }, "Deleted KB page");

    try {
      await qdrantService.initializeCollection();
      for (const id of uuids) {
        await qdrantService.deleteKBPage(id);
      }
    } catch (err) {
      logger.error({ err }, "deleteKBPage failed");
    }

    return res.send({
      err: false,
      page,
      deletedCount: uuids.length,
    });
  } catch (err) {
    logger.error({ err }, "deleteKBPage failed");
    return conductor500Err(res);
  }
}

async function searchKB(
  req: ZodReqWithOptionalUser<z.infer<typeof SearchKBValidator>>,
  res: Response
) {
  try {
    const { query } = req.query;
    const canViewInternal = _canViewInternalKB(req.user);

    // Use MongoDB Atlas Search to search for pages
    const pipeline: Record<string, any>[] = [
      {
        $search: {
          text: {
            query,
            path: ["title", "description", "body"],
            fuzzy: {
              maxEdits: 2,
            },
          },
          highlight: {
            path: ["title", "description", "body"],
          },
        },
      },
    ];

    // Exclude internal-only pages from users who can't view them ($match must
    // come after the $search stage).
    if (!canViewInternal) {
      pipeline.push({ $match: { internalOnly: { $ne: true } } });
    }

    pipeline.push({
      $project: {
        uuid: 1,
        title: 1,
        description: 1,
        slug: 1,
        status: 1,
        internalOnly: 1,
        parent: 1,
        highlight: { $meta: "searchHighlights" },
      },
    });

    const pages = await KBPage.aggregate(pipeline).limit(10);

    return res.send({
      err: false,
      pages,
    });
  } catch (err) {
    logger.error({ err }, "searchKB failed");
    return conductor500Err(res);
  }
}

async function getKBFeaturedContent(
  req: ZodReqWithOptionalUser<Request>,
  res: Response
) {
  try {
    const canViewInternal = _canViewInternalKB(req.user);

    const pipeline: Record<string, any>[] = [
      {
        $lookup: {
          from: "kbpages",
          localField: "page",
          foreignField: "uuid",
          as: "page",
        },
      },
      {
        $unwind: "$page",
      },
    ];

    // Hide featured pages that are internal-only from users who can't view them.
    if (!canViewInternal) {
      pipeline.push({ $match: { "page.internalOnly": { $ne: true } } });
    }

    pipeline.push({
      $project: {
        uuid: 1,
        page: {
          uuid: "$page.uuid",
          title: "$page.title",
          description: "$page.description",
          slug: "$page.slug",
          status: "$page.status",
          internalOnly: "$page.internalOnly",
          parent: "$page.parent",
        },
      },
    });

    const pages = await KBFeaturedPage.aggregate(pipeline);

    const videos = await KBFeaturedVideo.find().lean();

    return res.send({
      err: false,
      pages: pages ?? [],
      videos: videos ?? [],
    });
  } catch (err) {
    logger.error({ err }, "getKBFeaturedContent failed");
    return conductor500Err(res);
  }
}

async function createKBFeaturedPage(
  req: z.infer<typeof CreateKBFeaturedPageValidator>,
  res: Response
) {
  try {
    const { page } = req.body;

    const kbPage = await KBPage.findOne({
      uuid: page,
      status: "published",
    }).orFail();

    const newFeaturedPage = await KBFeaturedPage.create({
      uuid: v4(),
      page: kbPage.uuid,
    });

    return res.send({
      err: false,
      page: newFeaturedPage,
    });
  } catch (err: any) {
    if (err.name === "DocumentNotFoundError") {
      return conductor404Err(res);
    }
    logger.error({ err }, "createKBFeaturedPage failed");
    return conductor500Err(res);
  }
}

async function deleteKBFeaturedPage(
  req: z.infer<typeof DeleteKBFeaturedPageValidator>,
  res: Response
) {
  try {
    const { uuid } = req.params;

    await KBFeaturedPage.findOneAndDelete({ uuid }).orFail();

    return res.send({
      err: false,
    });
  } catch (err) {
    logger.error({ err }, "deleteKBFeaturedPage failed");
    return conductor500Err(res);
  }
}

async function createKBFeaturedVideo(
  req: z.infer<typeof CreateKBFeaturedVideoValidator>,
  res: Response
) {
  try {
    const { title, url } = req.body;

    const newFeaturedVideo = await KBFeaturedVideo.create({
      uuid: v4(),
      title,
      url,
    });

    return res.send({
      err: false,
      video: newFeaturedVideo,
    });
  } catch (err) {
    logger.error({ err }, "createKBFeaturedVideo failed");
    return conductor500Err(res);
  }
}

async function deleteKBFeaturedVideo(
  req: z.infer<typeof DeleteKBFeaturedVideoValidator>,
  res: Response
) {
  try {
    const { uuid } = req.params;

    await KBFeaturedVideo.findOneAndDelete({ uuid }).orFail();

    return res.send({
      err: false,
    });
  } catch (err) {
    logger.error({ err }, "deleteKBFeaturedVideo failed");
    return conductor500Err(res);
  }
}

async function getOEmbed(
  req: z.infer<typeof GetOEmbedValidator>,
  res: Response
) {
  try {
    const { url } = req.query;

    const decoded = decodeURIComponent(url);
    // Handle native Conductor videos
    if(decoded.startsWith("https://commons.libretexts.org/file/")){
      const remainder = decoded.split("https://commons.libretexts.org/file/")[1];
      const projectID = remainder.split("/")[0];
      const fileID = remainder.split("/")[1];

      if(!projectID || !fileID){
        return res.send({
          err: true,
          errMsg: "Invalid video URL",
        });
      }

      const fileRes = await projectFilesAPI._getProjectFileEmbedHTML(projectID.trim(), fileID.trim());
      if('err' in fileRes ) {
        if(fileRes.err === 'notfound') {
          return conductor404Err(res);
        }
        
        if (fileRes.err === 'unauthorized') {
          return res.status(401).send({
            err: true,
            errMsg: conductorErrors.err8,
          });
        } else {
          return conductor500Err(res);
        }
      }

      const cloudflareID = fileRes.media_id;
      const oEmbedURL = `https://customer-${process.env.CLOUDFLARE_STREAM_CUSTOMER_CODE}.cloudflarestream.com/oembed?url=${encodeURIComponent(`https://customer-${process.env.CLOUDFLARE_STREAM_CUSTOMER_CODE}.cloudflarestream.com/${cloudflareID}/watch`)}`;
      const oEmbedRes = await axios.get(oEmbedURL);
      const oEmbedData = oEmbedRes.data;

      return res.send({
        err: false,
        oembed: oEmbedData.html,
      });
    }

    const oEmbedRes = await axios.get(`https://noembed.com/embed?url=${url}`);
    const oEmbedData = oEmbedRes.data;

    if (!oEmbedData || !oEmbedData.html) {
      return res.send({
        err: true,
        errMsg: "Failed to get oEmbed data",
      });
    }

    return res.send({
      err: false,
      oembed: oEmbedData.html,
    });
  } catch (err) {
    logger.error({ err }, "getOEmbed failed");
    return conductor500Err(res);
  }
}

// Function to generate embeddings from text
async function _generateEmbeddings(text: string): Promise<number[]> {
  try {
    // Clean the HTML content to plain text
    const cleanText = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    
    const response = await openai.embeddings.create({
      model: "text-embedding-3-small", // or "text-embedding-3-large" for better quality
      input: cleanText,
    });

    return response.data[0].embedding;
  } catch (error) {
    logger.error({ err: error }, 'Error generating embeddings');
    throw new Error('Failed to generate embeddings');
  }
}

// New API function to generate and store embeddings
async function generateKBPageEmbeddings(
  req: z.infer<typeof GetKBPageValidator>,
  res: Response
) {
  try {
    const { uuid, slug } = req.params;

    let matchObj = {};
    if (uuid) {
      matchObj = { uuid };
    } else if (slug) {
      matchObj = { slug: slug.toLowerCase() };
    }

    // Find the KB page
    const kbPage = await KBPage.findOne(matchObj).orFail();

    // Generate embeddings from the body content
    const embeddings = await _generateEmbeddings(kbPage.body);

    // Update the page with embeddings
    const updatedPage = await KBPage.findOneAndUpdate(
      matchObj,
      {
        embeddings: embeddings,
        embeddingsUpdatedAt: new Date(),
      },
      { new: true }
    )
    .populate({
      path: "lastEditedBy",
      select: "uuid firstName lastName avatar",
    })
    .lean();

    return res.send({
      err: false,
      page: updatedPage,
      message: "Embeddings generated and stored successfully",
      embeddingsLength: embeddings.length,
    });
  } catch (err: any) {
    logger.error({ err }, "generateKBPageEmbeddings failed");
    if (err.name === "DocumentNotFoundError") {
      return res.status(404).send({
        err: true,
        msg: "Page not found",
      });
    }
    return conductor500Err(res);
  }
}

async function migrateKBPagesToQdrant(req: Request, res: Response) {
  try {
    const start = parseInt(req.query.start as string) || 0;
    const stopParam = req.query.stop as string;
    
    // If stop is not provided or is "all", migrate everything
    const stop = stopParam === 'all' || !stopParam ? Number.MAX_SAFE_INTEGER : parseInt(stopParam);
    const limit = stop === Number.MAX_SAFE_INTEGER ? 0 : stop - start;

    logger.info(`🚀 Starting KB pages migration to Qdrant (${start} to ${stop === Number.MAX_SAFE_INTEGER ? 'end' : stop})...`);

    // Initialize Qdrant collection
    await qdrantService.initializeCollection();

    // Get published KB pages with content (including internal-only for staff AI)
    const query = KBPage.find({
      status: 'published',
      body: { $exists: true, $ne: '' } // Only pages with content
    })
    .skip(start);
  
    // Only apply limit if it's not unlimited
    if (limit > 0) {
      query.limit(limit);
    }
    
    const kbPages = await query.lean();

    logger.info(`📊 Found ${kbPages.length} KB pages to migrate (requested ${start}-${stop})`);

    if (kbPages.length === 0) {
      return res.send({
        err: false,
        message: 'No KB pages found to migrate',
        start,
        stop,
        migrated: 0,
        errors: 0,
      });
    }

    logger.info('📋 Pages to migrate:');
    kbPages.slice(0, 3).forEach((page, idx) => {
      logger.info(`  ${start + idx}. ${page.title} (${page.uuid})`);
    });
    if (kbPages.length > 3) {
      logger.info(`  ... and ${kbPages.length - 3} more`);
    }

    // Batch migrate to Qdrant (smaller batches to avoid rate limits)
    const results = await qdrantService.batchUpsertKBPages(kbPages, 2);

    const successful = results.filter(r => r.success);
    const failed = results.filter(r => !r.success);

    logger.info(`\n✅ Migration completed!`);
    logger.info(`   Range: ${start}-${stop}`);
    logger.info(`   Successful: ${successful.length}`);
    logger.info(`   Failed: ${failed.length}`);

    if (failed.length > 0) {
      logger.info('\n❌ Failed pages:');
      failed.forEach(f => logger.info(`   - ${f.title} (${f.uuid}): ${f.error}`));
    }

    return res.send({
      err: false,
      message: 'Migration completed',
      start,
      stop,
      total: kbPages.length,
      migrated: successful.length,
      errors: failed.length,
      successfulPages: successful.map(s => ({ uuid: s.uuid, title: s.title })),
      failedPages: failed.map(f => ({ uuid: f.uuid, title: f.title, error: f.error })),
    });

  } catch (error) {
    logger.error({ err: error }, '💥 Migration error');
    logger.error({ err: error }, "migrateKBPagesToQdrant failed");
    return conductor500Err(res);
  }
}

// Get Qdrant collection status
async function getQdrantStatus(req: Request, res: Response) {
  try {
    const info = await qdrantService.getCollectionInfo();
    
    return res.send({
      err: false,
      collection: info,
      status: 'connected',
      pointsCount: info.points_count,
    });
  } catch (error) {
    logger.error({ err: error }, 'Qdrant status error');
    return res.send({
      err: true,
      message: 'Failed to connect to Qdrant',
      error: (error as Error).message,
    });
  }
}

async function createSinglePageEmbedding(req: Request, res: Response) {
  try {
    const { uuid } = req.params;

    // Get the KB page from MongoDB
    const kbPage = await KBPage.findOne({ uuid }).lean();

    logger.info({ detail: [kbPage] }, 'kbPage');
    
    if (!kbPage) {
      return res.status(404).send({
        err: true,
        message: 'KB page not found',
      });
    }

    logger.info(`📄 Creating embedding for: ${kbPage.title}`);

    // Initialize Qdrant collection if needed
    await qdrantService.initializeCollection();

    // Create and store the embedding
    const result = await qdrantService.upsertKBPage(kbPage);

    if (result.success) {
      return res.send({
        err: false,
        message: 'Embedding created successfully',
        page: {
          uuid: kbPage.uuid,
          title: kbPage.title,
          slug: kbPage.slug,
        },
      });
    } else {
      return res.status(500).send({
        err: true,
        message: 'Failed to create embedding',
        error: result.error,
      });
    }
  } catch (error) {
    logger.error({ err: error }, 'Error creating single page embedding');
    logger.error({ err: error }, "createSinglePageEmbedding failed");
    return conductor500Err(res);
  }
}

function _checkForDeletedImages(newBody: string, oldURLs?: string[]) {
  try {
    if (!oldURLs || oldURLs.length === 0) {
      return [];
    }
    // if url is not in newBody, delete it
    const urlsToDelete = [];
    for (const url of oldURLs) {
      if (!newBody.includes(url)) {
        urlsToDelete.push(url);
      }
    }
    return urlsToDelete;
  } catch (err) {
    throw err;
  }
}

async function _deleteKBImagesFromStorage(urls: string[]): Promise<boolean> {
  try {
    if (
      !process.env.AWS_KBFILES_BUCKET ||
      !process.env.AWS_KBFILES_DOMAIN
    ) {
      throw new Error("Missing file storage config");
    }
    const storageClient = new S3Client({ region: process.env.AWS_KBFILES_REGION || process.env.AWS_REGION });
    const promises = [];

    for (const url of urls) {
      //split url on '/' and get last two elements
      const urlSplit = url.split("/");
      const fileKey = `${urlSplit[urlSplit.length - 2]}/${
        urlSplit[urlSplit.length - 1]
      }`;
      if (!fileKey) {
        throw new Error("invalidurl");
      }

      promises.push(
        storageClient.send(
          new DeleteObjectCommand({
            Bucket: process.env.AWS_KBFILES_BUCKET,
            Key: fileKey,
          })
        )
      );
    }

    await Promise.all(promises);

    return true;
  } catch (err: any) {
    // if the image doesn't exist, no-op, return false
    if (err.message === "invalidurl" || err.code === "NoSuchKey") {
      return false;
    } else {
      throw err;
    }
  }
}

function _generatePageSlug(title: string, userInput?: string) {
  let val = "";
  if (userInput && userInput.length > 0) {
    val = userInput;
  } else {
    val = title;
  }
  const trimmed = val.trim(); // remove leading and trailing whitespace
  const spacesReplaced = trimmed.replace(/\s/g, "-"); // replace spaces with hyphens
  const urlFriendly = spacesReplaced.replace(/[^\w-_]/g, ""); // remove all non-alphanumeric characters (except hyphens and underscores)
  return encodeURIComponent(urlFriendly.toLowerCase()); // encode the slug
}

// async function queryWithToolsHandler(req: Request, res: Response) {
//   try {
//     const { query, sessionId, collectionName, systemPrompt, limit } = req.body;

//     console.log(`🤖 Query With Tools Request: "${query}" (Session: ${sessionId})`);
//     if (!query || !sessionId) {
//       return res.status(400).send({
//         err: true,
//         msg: "Both 'query' and 'sessionId' are required.",
//       });
//     }

//     // Call the queryWithTools function from AgentService
//     const response = await agentService.queryWithTools(
//       query,
//       sessionId,
//       collectionName || "kb_pages",
//       systemPrompt || "You are a helpful AI assistant for LibreTexts Knowledge Base. Answer questions based on the provided context.",
//       limit || 3
//     );

//     return res.send({
//       err: false,
//       response,
//     });
//   } catch (err) {
//     console.error({ err }, "Error in queryWithToolsHandler");
//     return res.status(500).send({
//       err: true,
//       msg: "An error occurred while processing the query.",
//     });
//   }
// }

async function requireVerifiedInstructor(
  req: ZodReqWithOptionalUser<any>,
  res: Response,
  next: NextFunction
) {
  try {
    const userUUID = req.user?.decoded?.uuid;
    if (!userUUID) {
      return res.status(401).send({
        err: true,
        errMsg: conductorErrors.err5,
      });
    }
    const user = await User.findOne(
      { uuid: { $eq: userUUID } },
      { _id: 0, verifiedInstructor: 1 }
    ).lean();
    if (user?.verifiedInstructor !== true) {
      return res.status(403).send({
        err: true,
        errMsg: conductorErrors.err94,
      });
    }
    return next();
  } catch (err) {
    logger.error({ err }, "requireVerifiedInstructor failed");
    return conductor500Err(res);
  }
}

async function createSessionHandler(req: ZodReqWithOptionalUser<{}>, res: Response) {
  try {
    const userId = req.user?.decoded?.uuid;

    // Call the AgentService to create a session
    const sessionId = await agentService.createSession(userId);

    return res.send({
      err: false,
      sessionId,
    });
  } catch (err) {
    logger.error({ err }, "Error in createSessionHandler");
    return res.status(500).send({
      err: true,
      msg: "An error occurred while creating the session.",
    });
  }
}

async function getUserAgentSessionsHandler(req: ZodReqWithOptionalUser<{}>, res: Response) {
  try {
    const userId = req.user?.decoded?.uuid;
    if (!userId) {
      return res.send({ err: false, sessions: [] });
    }
    const sessions = await agentService.getUserSessions(userId);
    return res.send({ err: false, sessions });
  } catch (err) {
    logger.error({ err }, "Error in getUserAgentSessionsHandler");
    return conductor500Err(res);
  }
}

async function deleteAgentSessionHandler(
  req: ZodReqWithOptionalUser<z.infer<typeof AgentDeleteSessionValidator>>,
  res: Response
) {
  try {
    const { sessionId } = req.params;
    const userId = req.user?.decoded?.uuid;
    await agentService.softDeleteSession(sessionId, userId);
    return res.send({ err: false, sessionId, is_deleted: true });
  } catch (err) {
    logger.error({ err }, "Error in deleteAgentSessionHandler");
    return conductor500Err(res);
  }
}

async function recordAgentMessageFeedbackHandler(
  req: ZodReqWithOptionalUser<z.infer<typeof AgentMessageFeedbackValidator>>,
  res: Response
) {
  try {
    const { sessionId } = req.params;
    const { messageIndex, feedback } = req.body;
    await agentService.recordMessageFeedback(sessionId, messageIndex, feedback);
    return res.send({ err: false, sessionId, messageIndex, feedback });
  } catch (err) {
    logger.error({ err }, "Error in recordAgentMessageFeedbackHandler");
    return conductor500Err(res);
  }
}

async function agentQueryLangGraph(
  req: ZodReqWithOptionalUser<z.infer<typeof AgentQueryLangGraphValidator>>,
  res: Response
) {
  const wantsStream =
    req.query?.stream === "true" ||
    String(req.headers.accept || "").includes("text/event-stream");

  const controller = new AbortController();
  const disconnect = () => { if (!res.writableEnded) controller.abort(); };
  res.once("close", disconnect);
  try {
    const { query, sessionId, screenContext, attachments } = req.body;
    const userId = req.user?.decoded?.uuid;
    const userCookie = req.headers.cookie;

    if (!query || typeof query !== "string") {
      return res.status(400).send({
        err: true,
        msg: "Query is required and must be a string",
      });
    }

    if (!sessionId || typeof sessionId !== "string") {
      return res.status(400).send({
        err: true,
        msg: "SessionId is required and must be a string",
      });
    }

    if (wantsStream) {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      if (typeof (res as any).flushHeaders === "function") {
        (res as any).flushHeaders();
      }

      const sendSse = (payload: Record<string, any>) => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
          if (typeof (res as any).flush === "function") {
            (res as any).flush();
          }
        }
      };

      const response = await agentService.queryWithLangGraph(
        query,
        sessionId,
        undefined,
        userId,
        userCookie,
        (traceEvent) => {
          sendSse(traceEvent);
        },
        screenContext,
        undefined,
        attachments,
        controller.signal
      );

      // Strip tokenUsage from the instructor-facing widget payload (stored in DB for SuperAdmin /insights only)
      const { tokenUsage: _omitTokens, ...publicResponse } = response;
      sendSse({
        type: "done",
        err: false,
        ...publicResponse,
      });
      return res.end();
    }

    const response = await agentService.queryWithLangGraph(
      query,
      sessionId,
      undefined,
      userId,
      userCookie,
      undefined,
      screenContext,
      undefined,
      attachments,
      controller.signal
    );

    const { tokenUsage: _omitTokens, ...publicResponse } = response;
    return res.send({
      err: false,
      ...publicResponse,
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    logger.error({ err: error }, "LangGraph agent query error");
    logger.error({ err: error }, "agentQueryLangGraph failed");
    const contextLimit = (error as any)?.code === "BENNY_CONTEXT_LIMIT";
    if (wantsStream && res.headersSent) {
      if (!res.writableEnded) {
        res.write(
          `data: ${JSON.stringify({
            type: "error",
            err: true,
            code: contextLimit ? "BENNY_CONTEXT_LIMIT" : "AGENT_QUERY_FAILED",
            errMsg: contextLimit ? "This request is too large. Please split it into smaller requests." : "Failed to run agent query.",
          })}\n\n`
        );
        res.end();
      }
      return;
    }
    if (contextLimit) return res.status(400).send({ err: true, code: "BENNY_CONTEXT_LIMIT", errMsg: "Please split this request into smaller messages." });
    return conductor500Err(res);
  } finally {
    res.off("close", disconnect);
  }
}

async function resolveAgentApprovalHandler(req: Request, res: Response) {
  let stream = false;
  const send = (payload: unknown) => { if (!res.destroyed && !res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`); };
  try {
    stream = req.query?.stream === "true";
    const userId = (req as any).user?.decoded?.uuid;
    if (!userId) return res.status(401).send({ err: true, errMsg: "Sign in to respond to this approval." });
    if (stream) {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
    }
    const result = await agentService.resolveApproval(req.params.approvalId, req.body.approved, userId, req.headers.cookie, stream ? send : undefined);
    const { tokenUsage: _omitTokens, ...publicResult } = result;
    if (stream) { send({ type: "done", err: false, ...publicResult }); return res.end(); }
    return res.send({ err: false, ...publicResult });
  } catch (error: any) {
    logger.warn({ err: error }, "Agent approval could not be resolved");
    const payload = { err: true, errMsg: "This approval is unavailable or already being handled. Refresh the conversation to check its status." };
    if (stream && res.headersSent) { send({ type: "error", ...payload }); return res.end(); }
    return res.status(409).send(payload);
  }
}

async function getAgentCapabilitiesHandler(_req: Request, res: Response) {
  try {
    await mcpNetworkManager.ensureSynced();
    const screen = mcpNetworkManager.isLocalToolEnabled("read_current_screen");
    res.send({ err: false, screenSharing: { enabled: screen.enabled }, attachments: { enabled: attachmentBetaEnabled(), beta: true } });
  } catch (error) {
    if (error instanceof ToolNetworkUnavailableError) {
      res.setHeader("Retry-After", String(error.retryAfterSeconds));
      return res.status(503).send({ err: true, code: error.code, errMsg: error.message, screenSharing: { enabled: false }, attachments: { enabled: false, beta: true } });
    }
    logger.error({ err: error }, "getAgentCapabilitiesHandler failed");
    res.status(503).send({ err: true, screenSharing: { enabled: false }, attachments: { enabled: false, beta: true } });
  }
}

async function getAgentNetworkHandler(_req: Request, res: Response) {
  try {
    const network = await mcpNetworkManager.getNetworkState();
    return res.send({
      err: false,
      network,
    });
  } catch (error) {
    logger.error({ err: error }, "getAgentNetworkHandler failed");
    if (sendNetworkUnavailable(error, res)) return;
    return conductor500Err(res);
  }
}

async function getAgentAnalyticsHandler(req: Request, res: Response) {
  const userId = req.query.userId;
  const sessionId = req.query.sessionId;
  if ([userId, sessionId].some(value => value !== undefined && (typeof value !== "string" || !value.trim() || value.length > 160))) {
    return res.status(400).send({ err: true, errMsg: "Invalid user or session ID." });
  }
  try {
    const analytics = await agentService.getAllAnalytics(userId as string | undefined, sessionId as string | undefined);
    return res.send({
      err: false,
      ...analytics,
    });
  } catch (error) {
    logger.error({ err: error }, "getAgentAnalyticsHandler failed");
    return conductor500Err(res);
  }
}

async function toggleAgentNetworkServerHandler(
  req: ZodReqWithOptionalUser<z.infer<typeof AgentToggleServerValidator>>,
  res: Response
) {
  try {
    const { serverName, enabled } = req.body;
    const network = await mcpNetworkManager.setServerEnabled(
      serverName,
      enabled
    );
    return res.send({
      err: false,
      network,
    });
  } catch (error) {
    logger.error({ err: error }, "toggleAgentNetworkServerHandler failed");
    if (sendNetworkUnavailable(error, res)) return;
    return conductor500Err(res);
  }
}

async function toggleAgentNetworkToolHandler(
  req: ZodReqWithOptionalUser<z.infer<typeof AgentToggleToolValidator>>,
  res: Response
) {
  try {
    const { toolName, enabled } = req.body;
    const network = await mcpNetworkManager.setToolEnabled(toolName, enabled);
    return res.send({
      err: false,
      network,
    });
  } catch (error) {
    logger.error({ err: error }, "toggleAgentNetworkToolHandler failed");
    if (sendNetworkUnavailable(error, res)) return;
    return conductor500Err(res);
  }
}

function sendNetworkUnavailable(error: unknown, res: Response): boolean {
  if (!(error instanceof ToolNetworkUnavailableError)) return false;
  res.setHeader("Retry-After", String(error.retryAfterSeconds));
  res.status(503).send({ err: true, code: error.code, errMsg: error.message });
  return true;
}

function agentAudioUploadHandler(req: Request, res: Response, next: NextFunction) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      files: 1,
      fileSize: 25 * 1024 * 1024, // 25MB max for OpenAI audio transcription
    },
  }).single("audio");

  return upload(req, res, (err) => {
    if (err) {
      logger.error({ err }, "agentAudioUploadHandler error");
      return res.status(400).send({
        err: true,
        errMsg: "Failed to upload audio recording.",
      });
    }
    return next();
  });
}

async function agentTranscribeAudio(req: Request & { file?: Express.Multer.File }, res: Response) {
  try {
    const audioFile = req.file;
    if (!audioFile || !audioFile.buffer || audioFile.buffer.length === 0) {
      return res.status(400).send({
        err: true,
        errMsg: "No audio file provided.",
      });
    }

    const ext = audioFile.mimetype?.includes("mp4")
      ? "m4a"
      : audioFile.mimetype?.includes("ogg")
      ? "ogg"
      : audioFile.mimetype?.includes("wav")
      ? "wav"
      : "webm";

    const uploadableFile = await toFile(
      audioFile.buffer,
      `benny-voice.${ext}`,
      { type: audioFile.mimetype || "audio/webm" }
    );

    logger.info(
      { bytes: audioFile.buffer.length, mime: audioFile.mimetype },
      "Transcribing audio buffer with gpt-transcribe"
    );

    const transcriptionRequest = {
      file: uploadableFile,
      model: "gpt-transcribe",
      prompt:
        "An instructor speaking to Benny about LibreTexts Conductor, LibreTexts libraries, textbooks, and course projects.",
    };
    const result = await openai.audio.transcriptions.create(transcriptionRequest, {
      body: { ...transcriptionRequest, languages: ["en"] },
    });

    const userId = (req as any).user?.decoded?.uuid;
    void recordAgentUsageEvent(
      { userId },
      extractTranscriptionUsage(result, "gpt-transcribe")
    );

    const transcriptionText = result.text?.trim() || "";
    logger.info({ characters: transcriptionText.length }, "gpt-transcribe completed");

    return res.send({
      err: false,
      text: transcriptionText,
    });
  } catch (error) {
    logger.error({ err: error }, "agentTranscribeAudio failed");
    return conductor500Err(res);
  }
}

async function agentSpeakText(
  req: ZodReqWithOptionalUser<z.infer<typeof AgentSpeakValidator>>,
  res: Response
) {
  const controller = new AbortController();
  const onClose = () => controller.abort();
  res.once("close", onClose);
  try {
    const isSuperAdmin = authAPI.checkHasRole(
      req.user,
      "libretexts",
      "superadmin"
    );
    const {
      text,
      voice: requestedVoice = DEFAULT_AGENT_VOICE,
      styleInstructions,
    } = req.body;
    // Keep the default voice consistent with the client; translate older voice IDs.
    const voice = isSuperAdmin ? resolveAgentVoice(requestedVoice) : DEFAULT_AGENT_VOICE;
    const activeInstructions = isSuperAdmin ? styleInstructions : undefined;

    // Strip markdown formatting so TTS reads cleanly and naturally
    const cleanText = text
      .replace(/```[\s\S]*?```/g, "")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[#*_~>•]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 4000);

    if (!cleanText) {
      return res.status(400).send({
        err: true,
        errMsg: "No speakable text provided.",
      });
    }

    const userId = req.user?.decoded?.uuid;
    const audioBuffer = await synthesizeAgentSpeech(openai, {
      text: cleanText,
      voice,
      styleInstructions: activeInstructions,
      signal: controller.signal,
      onUsage: (usage) => {
        void recordAgentUsageEvent(
          { userId },
          extractRealtimeUsage(usage, AGENT_SPEECH_MODEL)
        );
      },
    });

    if (controller.signal.aborted) return;
    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("Content-Length", audioBuffer.length.toString());
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).send(audioBuffer);
  } catch (error) {
    if (controller.signal.aborted) return;
    logger.error({ err: error }, "agentSpeakText failed");
    return conductor500Err(res);
  } finally {
    res.off("close", onClose);
  }
}

export default {
  getKBPage,
  getKBDocLinks,
  getKBTree,
  createKBPage,
  imageUploadHandler,
  addKBImage,
  updateKBPage,
  getKBPageSubpages,
  deleteKBPage,
  getOEmbed,
  searchKB,
  getKBFeaturedContent,
  createKBFeaturedPage,
  deleteKBFeaturedPage,
  createKBFeaturedVideo,
  deleteKBFeaturedVideo,
  generateKBPageEmbeddings,
  migrateKBPagesToQdrant,
  getQdrantStatus,
  createSinglePageEmbedding,
  // queryWithToolsHandler,
  requireVerifiedInstructor,
  createSessionHandler,
  getUserAgentSessionsHandler,
  deleteAgentSessionHandler,
  recordAgentMessageFeedbackHandler,
  agentQueryLangGraph,
  resolveAgentApprovalHandler,
  getAgentCapabilitiesHandler,
  getAgentNetworkHandler,
  getAgentAnalyticsHandler,
  toggleAgentNetworkServerHandler,
  toggleAgentNetworkToolHandler,
  agentAudioUploadHandler,
  agentTranscribeAudio,
  agentSpeakText,
};
