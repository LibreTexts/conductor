import logger from "../../logger.js";
import { getLibraryAndPageFromBookID } from "../../util/bookutils";
import { CXOneFetch } from "../../util/librariesclient";
import MindTouch from "../../util/CXOne";
import {
  BookMatterType,
  GetPageSubPagesResponse,
  PageBase,
  PageDetailsResponse,
  PageImagesRes,
  PageFile,
  PageSimpleWOverview,
  PageSimpleWTags,
  PageTag,
  TableOfContents,
} from "../../types";
import { RemixerSubPage } from "../../types/Remixer";
import * as cheerio from "cheerio";
import Book, { BookInterface } from "../../models/book";
import { BookTOC } from "../../models/booktoc.js";
import { encodeXML } from "entities";
import Project from "../../models/project";
import projectsAPI from "../projects";
import NodeCache from "node-cache";
import User from "../../models/user";
import { assembleUrl } from "../../util/helpers";
import axios, { AxiosError } from "axios";
import CXOne from "../../util/CXOne";
import ExpertWithSSM from "../../util/ExpertWithSSM";
import Expert, {
  ExpertError,
  GetPageResponse,
  GetPageTreeResponse,
  many,
  one,
} from "@libretexts/cxone-expert-node";
import {
  isPubliclyListable,
  pageRestriction,
} from "../../util/CXOne/page-restriction.js";
import { mapWithConcurrency } from "../../util/concurrency.js";
import { CXOneUnavailableError, runAsBulk } from "../../util/CXOne/gate.js";
import { toCanonicalPageUrl } from "../../util/remixerutils.js";
import LibraryService from "./library-service";

export interface BookServiceParams {
  bookID: string;
}

/**
 * Visibility and caching for a table-of-contents read.
 *
 * `includeRestricted` has no default on purpose. A book's `Semi-Private` and
 * `Private` pages are hidden deliberately, and a call site that forgot to say
 * which listing it wanted used to get all of them, including on the public,
 * unauthenticated `/commons/book/:bookID/toc` route. Requiring the flag makes
 * every new caller state its intent at the point where the authorization
 * context is actually known.
 */
export type GetBookTOCOptions = {
  /**
   * Include `Semi-Private` and `Private` pages. Only pass `true` from a caller
   * already gated to the book's authors (or from a trusted background job):
   * authorization gates such as {@link BookService.canAccessPage} and the
   * remixer ownership checks need the unfiltered listing, or authors lose
   * access to their own hidden pages.
   */
  includeRestricted: boolean;
  /**
   * Serve from the TOC caches: in-process for 120 seconds, plus (public trees
   * only) the Mongo copy shared across containers, served until
   * {@link BookService.invalidatePublicTOC} or the weekly backstop refreshes it.
   * Defaults to true. `false` always rebuilds from CXOne, and a public rebuild
   * still refreshes both caches.
   */
  cache?: boolean;
};

/**
 * Raised when a page could not be created because the path is already taken.
 *
 * This is a recoverable, user-fixable condition (usually a duplicate book title),
 * not an internal failure, so callers that create pages on a user's behalf can
 * distinguish it from a genuine error and say so in the response.
 */
export class BookPageConflictError extends Error {
  constructor(
    public readonly path: string,
    public readonly label: string,
  ) {
    super(`A page already exists at "${path}" (${label}).`);
    this.name = "BookPageConflictError";
  }
}

type HierarchyPage = (GetPageSubPagesResponse["page"] | PageBase) & {
  id?: number;
  url?: string;
  parentID?: number;
  subpages?: HierarchyPage[];
};

export default class BookService {
  private _bookID: string = "";
  private _library: string = "";
  private _coverID: string = "";

  // Mild caching of books' TOC to reduce the number of calls to CXOne.
  // node-cache TTL/checkperiod are in seconds.
  private static readonly TOC_CACHE_TTL_SECONDS = 120;
  private static readonly TOC_CACHE_CHECKPERIOD_SECONDS = 120;
  private static _tocCacheByBookID = new NodeCache({
    stdTTL: BookService.TOC_CACHE_TTL_SECONDS,
    checkperiod: BookService.TOC_CACHE_CHECKPERIOD_SECONDS,
    useClones: false,
  });
  private static _tocInFlightByBookID = new Map<string, Promise<TableOfContents>>();

  // Shared public TOC (Mongo). Conductor's own writes invalidate it
  // (invalidatePublicTOC). The backstop only bounds how long a change made
  // directly in a library (e.g. a page made private there) stays listed.
  private static readonly PUBLIC_TOC_BACKSTOP_MS = 7 * 24 * 60 * 60_000;
  private static readonly PUBLIC_TOC_LEASE_MS = 2 * 60_000;

  /**
   * How many `subpages` requests may be in flight at once while building a
   * filtered table of contents.
   *
   * The walk is one request per listable page that has children, so a book's
   * shape sets the count. Six keeps a cold build on a normal book under a second
   * without opening a socket per chapter against one library.
   */
  private static readonly SUBPAGE_CONCURRENCY = 6;

  /**
   * Request count past which a filtered build is logged as unusual.
   *
   * Purely diagnostic: the walk is not capped, because a book being large is not
   * an error and the tree-based path it replaced had no size limit either. This
   * only makes an outlier visible, so a book whose shape costs hundreds of
   * requests can be found in the logs rather than guessed at.
   */
  private static readonly SUBPAGE_REQUEST_WARN_THRESHOLD = 200;

  /**
   * Per-call bound on per-page detail requests (overviews, tags). The CXOne
   * gate paces the process as a whole; this keeps one large book from filling
   * its whole queue.
   */
  private static readonly PAGE_DETAIL_CONCURRENCY = 4;

  /**
   * Cold public TOC builds allowed at once per container. Each walk keeps
   * SUBPAGE_CONCURRENCY requests queued on the shared CXOne gate, so unbounded
   * reader/crawler traffic on unseen books would starve every other caller
   * (Remixer included) until requests time out. Overflow gets a fast 503.
   */
  private static readonly PUBLIC_TOC_BUILD_SLOTS = 2;
  private static _publicTOCBuilds = 0;

  /** Per-item failure tolerance for {@link mapWithConcurrency}, like `Promise.allSettled`. */
  private static _settle<T>(
    p: Promise<T>,
  ): Promise<{ status: "fulfilled"; value: T } | { status: "rejected" }> {
    return p.then(
      (value) => ({ status: "fulfilled" as const, value }),
      () => ({ status: "rejected" as const }),
    );
  }

  /**
   * Per-file ceiling for bulk attachment copying (remixer full-copy mode).
   *
   * Sized for the 2 vCPU / 4 GiB ECS task this runs on. A copy holds the
   * downloaded ArrayBuffer while the upload Buffer views it, and undici keeps
   * its own chunk list during `arrayBuffer()`, so budget ~3x the file size in
   * flight. Publish jobs are serialized per project but not across projects,
   * so assume up to 4 concurrent: 50 MiB x 3 x 4 = 600 MiB peak, comfortably
   * inside the container once Node's heap and the rest of the app are paid for.
   *
   * 50 MiB clears every image and effectively every PDF in a LibreTexts book.
   * Anything above it is video-shaped and stays linked to the source library
   * instead of being copied.
   */
  static readonly MAX_COPYABLE_FILE_BYTES = 50 * 1024 * 1024;

  private static readonly MATTER_ROOT_PATHS = {
    Front: "00%3A_Front_Matter",
    Back: "zz%3A_Back_Matter",
  }

  private static readonly DEFAULT_THUMBNAILS = {
    BACK_MATTER: 'https://cdn.libretexts.net/DefaultImages/Back%20matter.jpg',
    DEFAULT: 'https://cdn.libretexts.net/DefaultImages/default.png',
    FRONT_MATTER: 'https://cdn.libretexts.net/DefaultImages/Front%20Matter.jpg',
  };

  /** Guide tab template key used for the "Single (Topic hierarchy)" guide display. */
  private static readonly GUIDE_TAB_TEMPLATE_KEY = 'Topic_hierarchy';

  /**
   * Deki stores a page's thumbnail as an attached file with this reserved name.
   * Pass it raw: the SDK double-encodes filenames internally.
   */
  private static readonly THUMBNAIL_FILE_NAME = 'mindtouch.page#thumbnail';

  /** Deki expects property values as plain text, not JSON. */
  private static readonly PROPERTY_HEADERS = {
    headers: { 'Content-Type': 'text/plain; charset=UTF-8' },
  };

  /** ShowOrg, curly-brace form, optionally wrapped in <p>. */
  private static readonly SHOW_ORG_TEMPLATE_RE =
    /(?:<p>\s*)?\{\{template\.ShowOrg\(\)\}\}(?:\s*<\/p>)?/gi;

  /** ShowOrg, raw/script span form, optionally wrapped in <p>. */
  private static readonly SHOW_ORG_SCRIPT_RE =
    /(?:<p>\s*)?<span\s+class=["']script["']\s*>\s*template\.ShowOrg\(\)\s*<\/span>(?:\s*<\/p>)?/gi;

  /** True when `body` already calls ShowOrg in either supported form. */
  static bodyHasShowOrg(body: string): boolean {
    return (
      /\{\{template\.ShowOrg\(\)\}\}/i.test(body) ||
      /<span\s+class=["']script["']\s*>\s*template\.ShowOrg\(\)\s*<\/span>/i.test(
        body,
      )
    );
  }

  /** Removes every ShowOrg call from `body`, collapsing the gap it leaves. */
  static stripShowOrg(body: string): string {
    return body
      .replace(BookService.SHOW_ORG_TEMPLATE_RE, "")
      .replace(BookService.SHOW_ORG_SCRIPT_RE, "")
      .replace(/\n{3,}/g, "\n\n")
      .trimEnd();
  }

  constructor(params: BookServiceParams) {
    if (!params.bookID) {
      throw new Error("Missing bookID");
    }
    this._bookID = params.bookID;

    const [library, coverID] = getLibraryAndPageFromBookID(params.bookID);
    if (!library || !coverID) {
      throw new Error("Invalid bookID");
    }

    this._library = library;
    this._coverID = coverID;
  }

  get bookID(): string {
    return this._bookID;
  }

  get library(): string {
    return this._library;
  }

  get coverID(): string {
    return this._coverID;
  }

  /**
   * Page tag prefixes that should be disabled/ignored for UI display
   */
  public DISABLED_PAGE_TAG_PREFIXES = [
    "article:",
    "authorname:",
    "license:",
    "licenseversion:",
    "source@",
    "stage:",
    "lulu@",
    "author@",
    // Credit roles managed by the Attribution Manager (author@ is above).
    "editor@",
    "remixer@",
    "translator@",
    "contributor@",
    "illustrator@",
    "reviewedBy@",
    // Book-level credits on the main page (book<role>@).
    "bookauthor@",
    "bookeditor@",
    "bookremixer@",
    "booktranslator@",
    "bookcontributor@",
    "bookillustrator@",
    "bookreviewedBy@",
    "printoptions:",
    "showtoc:",
    "coverpage:",
    "columns:",
    "transclude:",
    "transcluded:",
    "field:",
    "printoptions:",
  ];

  /**
  * Helper to check if an error is a 409 Conflict (page already exists when using abort='exists').
  * This is actually a success case when we're trying to create pages only if they don't exist.
  */
  private static is409Conflict(error: unknown): boolean {
    return BookService._httpStatusOf(error) === 409;
  }

  /**
   * Extracts the HTTP status from an error thrown by the CXOne SDK, axios, or
   * anything else that carries one. Returns `null` when no status is present.
   */
  private static _httpStatusOf(error: unknown): number | null {
    // The CXOne SDK wraps every axios failure in an ExpertError before rejecting,
    // so this is the shape we see in practice.
    if (ExpertError.isExpertError(error)) {
      return error.status ?? null;
    }
    if (error instanceof AxiosError) {
      return error.response?.status ?? error.status ?? null;
    }
    // Fallback for anything else that carries an HTTP status
    const err = error as any;
    return err?.status ?? err?.response?.status ?? null;
  }

  /**
   * Reports whether a page already exists at `path` on `library`.
   *
   * Deliberately **throws** on anything other than a clean hit or a clean 404.
   * A caller uses this to decide whether it is safe to write, so an unreachable
   * library must not be reported as "available" — that is how you end up
   * writing into somebody else's book.
   *
   * @throws If the library could not be reached or answered with anything other
   * than a success or a 404.
   */
  public static async pageExists(library: string, path: string): Promise<boolean> {
    const expert = await ExpertWithSSM.getInstance().forLibrary(library);
    if (!expert) {
      throw new Error(`Unable to reach library "${library}".`);
    }

    try {
      const res = await expert.pages.getPage(path);
      // A body without an id isn't a real page. Reading that as "taken" would
      // block creation outright, whereas reading it as "free" is caught by the
      // conflict guard on the create itself, so err toward free.
      return !!res?.["@id"];
    } catch (error) {
      if (BookService._httpStatusOf(error) === 404) {
        return false;
      }
      throw error;
    }
  }


  async canAccessPage(userID: string, pageID: string | number): Promise<boolean> {
    try {
      const project = await Project.findOne({
        libreLibrary: this._library,
        libreCoverID: this._coverID,
      });

      if (!project) {
        return false;
      }

      // Todo: move the user lookup and permission check into a single function in projectsAPI for cleanliness.
      const user = await User.findOne({ uuid: { $eq: userID } });
      if (!user) {
        return false;
      }
      const canAccessProject = projectsAPI.checkProjectMemberPermission(project, user);

      // If the user can't access the project in general, they can't access the page. Fail-fast.
      if (!canAccessProject) {
        return false;
      }

      // Load all page ID's from the book's TOC and check if the requested pageID is in that list.
      // This is an authorization gate, so it reads the unfiltered listing: filtering here would
      // deny the project's own members access to their book's hidden pages.
      const toc = await this.getBookPageIDs({
        includeRestricted: true,
        cache: false,
      });
      return toc.includes(pageID.toString());
    } catch (err) {
      logger.error({ err }, "canAccessPage failed");
      return false;
    }
  }

  async getBookRecord(): Promise<BookInterface | undefined> {
    try {
      return (await Book.findOne({ bookID: this._bookID })) ?? undefined;
    } catch (err) {
      logger.error({ err }, "getBookRecord failed");
      return undefined;
    }
  }

  async getBookSummary(): Promise<string | undefined> {
    try {
      const book = await Book.findOne({ bookID: this._bookID });
      if (!book) {
        return undefined;
      }
      return book?.summary || "";
    } catch (err) {
      logger.error({ err }, "getBookSummary failed");
      return undefined;
    }
  }

  private _buildHierarchy(
    page: GetPageSubPagesResponse["page"] | PageBase,
    parentID?: number,
  ): HierarchyPage {
    const pageID = Number.parseInt(page["@id"], 10);
    const subpages: HierarchyPage[] = [];

    if ("subpages" in page) {
      const nested = page.subpages?.page;
      if (Array.isArray(nested)) {
        nested.forEach((p) => subpages.push(this._buildHierarchy(p, pageID)));
      } else if (typeof nested === "object" && nested) {
        subpages.push(this._buildHierarchy(nested, pageID));
      }
    }

    return {
      ...page,
      id: pageID,
      url: page["uri.ui"],
      ...(parentID ? { parentID } : {}),
      ...(subpages.length ? { subpages } : {}),
    } as HierarchyPage;
  }

  private _toRemixerSubPage(page: HierarchyPage): RemixerSubPage {
    const children = Array.isArray(page.subpages) ? page.subpages : [];
    // Canonical (%-encoded pathname, never MindTouch's `?title=` form), the
    // same rule the remixer applies to every URL it stores; see
    // toCanonicalPageUrl. Pages whose path holds `&`, `%`, `?`… otherwise
    // arrive here in query form.
    const rawUiUri = page["uri.ui"] ?? page.url;
    const uiUri = toCanonicalPageUrl(rawUiUri ?? "");
    return {
      "@id": String(page["@id"] ?? page.id ?? ""),
      "@title": page.title ?? "",
      // Same fallback as before canonicalization: the API-form `@href` only
      // when there is no UI URL at all, never in place of an empty one.
      "@href": rawUiUri !== undefined ? uiUri : (page["@href"] ?? ""),
      "@subpages": children.length > 0,
      article: "article" in page && page.article ? String(page.article) : "",
      namespace: page.namespace ?? this._library,
      title: page.title ?? "",
      "uri.ui": uiUri,
      parentID: page.parentID != null ? String(page.parentID) : "-1",
    };
  }

  /** Breadth-first flatten of a hierarchy tree into RemixerSubPage rows. */
  private _flattenHierarchyBfs(root: HierarchyPage): RemixerSubPage[] {
    const result: RemixerSubPage[] = [];
    const queue: HierarchyPage[] = [root];
    while (queue.length > 0) {
      const node = queue.shift()!;
      result.push(this._toRemixerSubPage(node));
      if (Array.isArray(node.subpages) && node.subpages.length > 0) {
        queue.push(...node.subpages);
      }
    }
    return result;
  }

  /**
   * Cache and in-flight key for a TOC read.
   *
   * The visibility mode is part of the key. Keying on the book alone would let a
   * cached unfiltered TOC be served to a public request (or the reverse) for the
   * next 120 seconds, which is the bug this filtering exists to fix, just with a
   * fuse on it.
   */
  private _tocCacheKey(includeRestricted: boolean): string {
    return `${this._bookID}:${includeRestricted ? "all" : "public"}`;
  }

  /**
   * Normalizes an SDK page-tree node into the repo-local tree shape.
   *
   * The SDK types every field as `Partial`/`Maybe`/`OneOrMany`, while
   * `_buildHierarchy` (shared with `getBookTreeFull`, which still reads through
   * `CXOneFetch`) expects the raw Deki JSON shape. Converting here keeps that
   * shared helper and its other caller untouched.
   */
  private static _toLocalTreePage(
    page: unknown,
  ): GetPageSubPagesResponse["page"] | undefined {
    if (!page || typeof page !== "object") {
      return undefined;
    }
    const node = page as Record<string, any>;
    const children = many<Record<string, any>>(node.subpages?.page)
      .map((child) => BookService._toLocalTreePage(child))
      .filter((child): child is GetPageSubPagesResponse["page"] => !!child);

    return {
      ...node,
      ...(children.length
        ? { subpages: { page: children as any } }
        : { subpages: node.subpages ?? "" }),
    } as GetPageSubPagesResponse["page"];
  }

  /**
   * Builds the full table of contents from the page tree, in one request.
   *
   * The tree response carries no `security`, so this cannot filter. Callers that
   * need a filtered listing go through {@link BookService._buildFilteredTOC}.
   */
  private async _buildFullTOC(expert: Expert): Promise<TableOfContents> {
    const tree = (await expert.pages.getPageTree(parseInt(this._coverID), {
      include: "properties,lastmodified",
    })) as GetPageTreeResponse;

    const rootPage = BookService._toLocalTreePage(one(tree?.page as any));
    if (!rootPage) {
      throw new Error(`No page data in tree response for book ${this._bookID}`);
    }

    const buildStructure = (page: HierarchyPage): TableOfContents => ({
      children: (Array.isArray(page.subpages) ? page.subpages : []).map((child) =>
        buildStructure(child),
      ),
      id: page["@id"],
      title: page.title,
      url: page["uri.ui"],
    });

    return buildStructure(this._buildHierarchy(rootPage));
  }

  /**
   * Builds the table of contents from `subpages`, keeping only pages an
   * anonymous visitor may see listed.
   *
   * `GET /pages/{id}/subpages` reports each child's
   * `security.permissions.page.restriction` alongside `@subpages`, so one
   * request per parent yields both the structure and the visibility of its
   * children. That is the whole filter: no separate restriction lookup, and
   * nothing inferred.
   *
   * The tree endpoint returns the entire hierarchy in one request but omits
   * `security`, which is why the unfiltered path still uses it and this one does
   * not. The cost here is one request per listable page that has children, and
   * hidden branches cost nothing: a page that fails the check is never descended
   * into, which is also what makes its subtree disappear from the result. A
   * restricted cover short-circuits the walk entirely.
   */
  private async _buildFilteredTOC(expert: Expert): Promise<TableOfContents> {
    // `GET /pages/{id}` rather than `/info`: it carries the cover's `security`
    // alongside its title and `@subpages`, so the cover's own restriction costs
    // no extra request.
    const cover = await expert.pages.getPage(parseInt(this._coverID));
    if (!cover?.["@id"]) {
      throw new Error(`No page data for book ${this._bookID}`);
    }

    // The cover node is always returned, even when restricted: callers read
    // `toc.children`, so a hidden book has to come back as an empty book rather
    // than as a null that would change this method's return type everywhere.
    const root: TableOfContents = {
      id: String(cover["@id"]),
      title: cover.title ?? "",
      url: cover["uri.ui"] ?? "",
      children: [],
    };

    // A restricted cover hides the whole book, including any public page under
    // it. Walking into it would list those children on the unauthenticated
    // route, which is the leak this filtering exists to close.
    if (!isPubliclyListable(pageRestriction(cover))) {
      logger.debug(
        { bookID: this._bookID, restriction: pageRestriction(cover) },
        "Book cover is restricted; serving an empty filtered TOC",
      );
      return root;
    }

    type Pending = { node: TableOfContents; pageID: string };
    let frontier: Pending[] =
      cover["@subpages"] === "false" ? [] : [{ node: root, pageID: root.id }];

    // Deki gives every page one parent, so the hierarchy is a tree and no page
    // should be reached twice. This makes that an invariant of the walk rather
    // than an assumption: each page is requested at most once, so the walk
    // terminates on any shape, however deep or wide, without a size limit.
    const visited = new Set<string>([root.id]);
    let requests = 0;

    // Level by level: a book is wide and shallow, so this bounds fan-out to one
    // level's worth of parents while keeping the whole walk to a few round
    // trips.
    while (frontier.length > 0) {
      requests += frontier.length;
      const nextFrontier: Pending[] = [];

      await mapWithConcurrency(
        frontier,
        BookService.SUBPAGE_CONCURRENCY,
        async ({ node, pageID }) => {
          const res = await expert.pages.getPageSubpages(pageID, {
            limit: "all",
          });

          // Appended in response order, and each parent owns its own array, so
          // the result keeps the order the library serves.
          for (const child of many<Record<string, any>>(
            res?.["page.subpage"] as any,
          )) {
            if (child["@deleted"] === "true") continue;
            if (!isPubliclyListable(pageRestriction(child))) continue;

            const childNode: TableOfContents = {
              id: String(child["@id"]),
              title: child.title ?? "",
              url: child["uri.ui"] ?? "",
              children: [],
            };
            node.children.push(childNode);

            if (child["@subpages"] === "true" && !visited.has(childNode.id)) {
              visited.add(childNode.id);
              nextFrontier.push({ node: childNode, pageID: childNode.id });
            }
          }
        },
      );

      frontier = nextFrontier;
    }

    if (requests > BookService.SUBPAGE_REQUEST_WARN_THRESHOLD) {
      logger.warn(
        { bookID: this._bookID, requests, parents: visited.size },
        "Filtered TOC build needed an unusual number of subpage requests",
      );
    }

    return root;
  }

  /**
   * The book's table of contents as a nested tree, rooted at the cover page.
   *
   * @param opts.includeRestricted - Required. See {@link GetBookTOCOptions}.
   * When false, `Semi-Private` and `Private` pages are dropped along with their
   * subtrees: a public page under a hidden parent cannot be navigated to, so
   * listing it would orphan it. The cover page itself is never dropped - a
   * restricted book yields a root with no children rather than nothing at all.
   * A page whose restriction cannot be established is omitted, on the grounds
   * that wrongly hiding a page is recoverable and wrongly listing a hidden one
   * is not.
   * @throws If the tree or (when filtering) the restriction lookup fails.
   * Serving the unfiltered tree because the restriction lookup broke would
   * silently reinstate the leak.
   *
   * Public trees are also persisted to Mongo ({@link BookTOC}) and served from
   * there across containers and deploys, so reader traffic does not turn into
   * CXOne traffic. See {@link BookService._readStoredPublicTOC}.
   */
  async getBookTOCNew({
    includeRestricted,
    cache = true,
  }: GetBookTOCOptions): Promise<TableOfContents> {
    const cacheKey = this._tocCacheKey(includeRestricted);
    const cached = BookService._tocCacheByBookID.get<TableOfContents>(cacheKey);
    if (cached && cache) {
      return cached;
    }

    if (cache && !includeRestricted) {
      const stored = await this._readStoredPublicTOC();
      if (stored) {
        // Never let the in-process copy outlive the stored copy's freshness.
        BookService._tocCacheByBookID.set(
          cacheKey,
          stored.toc,
          Math.max(1, Math.min(BookService.TOC_CACHE_TTL_SECONDS, Math.floor(stored.ttlMs / 1000))),
        );
        return stored.toc;
      }
    }

    const inFlight = BookService._tocInFlightByBookID.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    if (!includeRestricted) {
      if (BookService._publicTOCBuilds >= BookService.PUBLIC_TOC_BUILD_SLOTS) {
        throw new CXOneUnavailableError(10_000, "Too many public TOC builds in progress");
      }
      BookService._publicTOCBuilds++;
    }

    const tocPromise = (async () => {
      const startedAt = new Date();
      const expert = await ExpertWithSSM.getInstance().forLibrary(this._library);

      // Two endpoints, picked by what the caller needs. `tree` returns the whole
      // hierarchy in one request but carries no `security`, so it can only serve
      // the unfiltered listing; `subpages` reports each child's restriction, at
      // one request per parent. See _buildFilteredTOC.
      const toc = includeRestricted
        ? await this._buildFullTOC(expert)
        : await runAsBulk(() => this._buildFilteredTOC(expert));

      BookService._tocCacheByBookID.set(cacheKey, toc);
      if (!includeRestricted) {
        await this._storePublicTOC(toc, startedAt);
      }
      return toc;
    })();

    BookService._tocInFlightByBookID.set(cacheKey, tocPromise);

    try {
      return await tocPromise;
    } finally {
      BookService._tocInFlightByBookID.delete(cacheKey);
      if (!includeRestricted) BookService._publicTOCBuilds--;
    }
  }

  /**
   * The shared public TOC, whatever its age. A stale copy (invalidated, or past
   * the backstop) is still served while one background refresh rebuilds it.
   * Mongo trouble falls back to building from CXOne, as before this store.
   */
  private async _readStoredPublicTOC(): Promise<{ toc: TableOfContents; ttlMs: number } | null> {
    const doc = await BookTOC.findOne({ bookID: { $eq: this._bookID } })
      .lean()
      .catch((err) => {
        logger.warn({ err, bookID: this._bookID }, "Reading the stored public TOC failed");
        return null;
      });
    if (!doc) return null;

    const builtAt = new Date(doc.builtAt).getTime();
    const ttlMs = BookService.PUBLIC_TOC_BACKSTOP_MS - (Date.now() - builtAt);
    const invalidated = !!doc.invalidatedAt && new Date(doc.invalidatedAt).getTime() > builtAt;
    if (ttlMs <= 0 || invalidated) {
      void this._refreshPublicTOC();
      return { toc: doc.toc, ttlMs: 0 };
    }
    return { toc: doc.toc, ttlMs };
  }

  /**
   * Marks the book's public TOC stale and rebuilds it in the background.
   * Readers keep the old copy until the rebuild lands. Call after any Conductor
   * write that changes a book's structure, page titles or page visibility.
   * Never throws: callers fire and forget it after their write succeeded.
   */
  static async invalidatePublicTOC(bookID: string): Promise<void> {
    try {
      BookService._tocCacheByBookID.del([`${bookID}:public`, `${bookID}:all`]);
      await BookTOC.updateOne({ bookID: { $eq: bookID } }, { $set: { invalidatedAt: new Date() } });
      await new BookService({ bookID })._refreshPublicTOC();
    } catch (err) {
      logger.warn({ err, bookID }, "Invalidating the stored public TOC failed");
    }
  }

  /** Rebuilds a stale public TOC, but only in the one container holding the lease. */
  private async _refreshPublicTOC(): Promise<void> {
    try {
      const now = Date.now();
      const lease = await BookTOC.findOneAndUpdate(
        { bookID: { $eq: this._bookID }, refreshLeaseUntil: { $lt: new Date(now) } },
        { $set: { refreshLeaseUntil: new Date(now + BookService.PUBLIC_TOC_LEASE_MS) } },
      );
      if (!lease) return;
      await this.getBookTOCNew({ includeRestricted: false, cache: false });
    } catch (err) {
      logger.warn(
        { err, bookID: this._bookID },
        "Background public TOC refresh failed; serving the stored copy",
      );
    }
  }

  /**
   * `builtAt` is when the walk started, not when it finished: a build that
   * began before an invalidation then still reads as stale, so its pre-write
   * tree gets rebuilt instead of passing for fresh.
   */
  private async _storePublicTOC(toc: TableOfContents, startedAt: Date): Promise<void> {
    await BookTOC.updateOne(
      { bookID: { $eq: this._bookID } },
      { $set: { toc, builtAt: startedAt } },
      { upsert: true },
    ).catch((err) => {
      logger.warn({ err, bookID: this._bookID }, "Storing the public TOC failed");
    });
  }

  async getBookTreeFull(
    { flatten = false }: { flatten?: boolean } = {},
  ): Promise<HierarchyPage | RemixerSubPage[] | undefined> {
    const res = await CXOneFetch({
      scope: "page",
      path: parseInt(this._coverID),
      api: MindTouch.API.Page.GET_Page_Tree + "?include=uri.ui",
      subdomain: this._library,
      options: {
        method: "GET",
      },
    });

    if (!res.ok) {
      throw new Error(`Error fetching tree: ${res.statusText}`);
    }

    const rawTree = (await res.json()) as GetPageSubPagesResponse;
    if (!rawTree?.page) {
      throw new Error("No page data found in tree response");
    }

    const structured = this._buildHierarchy(rawTree?.page);

    if (flatten) {
      return this._flattenHierarchyBfs(structured);
    }

    return structured;
  }

  /**
   * Retrieves a flat array of all pages in the book's table of contents
   * Calls getBookTOCNew() to get the structured TOC, then flattens it into an array of pages
   * @param opts - Visibility and caching. See {@link GetBookTOCOptions}.
   * @returns {Promise<{ id: string; title: string; url: string }[]>} - An array of pages with their ID, title, and URL
   */
  async getBookTOCFlat(
    opts: GetBookTOCOptions,
  ): Promise<{ id: string; title: string; url: string }[]> {
    const structured = await this.getBookTOCNew(opts);

    const flattenTOC = (toc: TableOfContents): { id: string; title: string; url: string }[] => {
      const result = [{ id: toc.id, title: toc.title, url: toc.url }];
      if (toc.children && toc.children.length > 0) {
        toc.children.forEach((child) => {
          result.push(...flattenTOC(child));
        });
      }
      return result;
    };

    return flattenTOC(structured);
  }

  /**
   * Convenience method to get an array of all page IDs in the book's table of contents
   * Calls getBookTOCFlat() to get the flat array of pages, then maps it to an array of page IDs
   * @param opts - Visibility and caching. See {@link GetBookTOCOptions}.
   * @returns {Promise<string[]>} - An array of page IDs
   */
  async getBookPageIDs(opts: GetBookTOCOptions): Promise<string[]> {
    const toc = await this.getBookTOCFlat(opts);
    return toc.map((page) => page.id);
  }

  /**
   * @param toc - The table of contents to read overviews for. Required: the
   * caller is the only party that knows whether restricted pages belong in the
   * listing, so this must not fetch a TOC of its own.
   */
  async getAllPageOverviews(
    toc: TableOfContents
  ): Promise<PageSimpleWOverview[]> {
    // Recursive function to collect all page IDs
    const collectPageData = (
      toc: TableOfContents
    ): { id: string; title: string; url: string }[] => {
      return [
        { id: toc.id, title: toc.title, url: toc.url },
        ...toc.children.flatMap(collectPageData),
      ];
    };

    const flattenedPageData = collectPageData(toc);

    const results = await runAsBulk(() => mapWithConcurrency(
      flattenedPageData,
      BookService.PAGE_DETAIL_CONCURRENCY,
      (page) => BookService._settle(this.getPageOverview(page.id)),
    ));

    // Create an array of objects with the page ID, title, url, and its overview property
    const pageOverviews: PageSimpleWOverview[] = [];
    for (let i = 0; i < results.length; i++) {
      const _page = flattenedPageData[i];
      const _result = results[i];
      if (_result.status === "fulfilled") {
        pageOverviews.push({
          id: _page.id,
          title: _page.title,
          url: _page.url,
          overview: _result.value.overview,
        });
      }
    }

    return pageOverviews;
  }

  /**
   * @param toc - The table of contents to read tags for. Required, for the same
   * reason as {@link BookService.getAllPageOverviews}.
   */
  async getAllPageTags(toc: TableOfContents): Promise<PageSimpleWTags[]> {
    // Recursive function to collect all page IDs
    const collectPageData = (
      toc: TableOfContents
    ): { id: string; title: string; url: string }[] => {
      return [
        { id: toc.id, title: toc.title, url: toc.url },
        ...toc.children.flatMap(collectPageData),
      ];
    };

    const flattenedPageData = collectPageData(toc);

    const results = await runAsBulk(() => mapWithConcurrency(
      flattenedPageData,
      BookService.PAGE_DETAIL_CONCURRENCY,
      (page) => BookService._settle(this.getPageTags(page.id)),
    ));

    // Create an array of objects with the page ID, title, url, and its tags
    const pageTags: PageSimpleWTags[] = [];
    for (let i = 0; i < results.length; i++) {
      const _page = flattenedPageData[i];
      const _result = results[i];
      if (_result.status === "fulfilled") {
        const tags = _result.value;
        const valueOnly = tags.map((t) => t["@value"]);
        pageTags.push({
          id: _page.id,
          title: _page.title,
          url: _page.url,
          tags: valueOnly,
        });
        continue;
      } else {
        const tags: PageTag[] = [];
        pageTags.push({
          id: _page.id,
          title: _page.title,
          url: _page.url,
          tags: [],
        });
      }
    }

    return pageTags;
  }

  async getCoverPage(): Promise<GetPageResponse | null> {
    try {
      const expert = await (ExpertWithSSM.getInstance()).forLibrary(this._library);
      if (!expert) {
        throw new Error("internal");
      }

      const pageIntID = parseInt(this._coverID);
      if (isNaN(pageIntID)) {
        throw new Error("Invalid cover ID");
      }

      const coverPageRes = await expert.pages.getPage(pageIntID);
      if (!coverPageRes) {
        throw new Error("Cover page not found");
      }

      return coverPageRes;
    } catch (err) {
      logger.error({ err }, "getCoverPage failed");
      return null;
    }
  }

  /**
   * Retrieves a base64 encoded string of a file from a page
   * @param pageID - The ID of the page to fetch the file from
   * @param fileName - The name of the file to fetch (should include the file extension)
   * @param size - The size of the file to fetch (original, thumb, webview, bestfit)
   * @returns {string} - The base64 encoded string of the file
   */
  async getFileContent(
    pageID: string,
    fileID: string,
    size: "original" | "thumb" | "webview" | "bestfit" = "thumb"
  ) {
    const fileContentRes = await CXOneFetch({
      scope: "files",
      path: parseInt(fileID.toString()),
      api: MindTouch.API.File.GET_File(size),
      subdomain: this._library,
      query: {
        size,
      },
    }).catch((err) => {
      logger.error({ err }, "fileContentRes failed");
      throw new Error(`Error fetching file content: ${err}`);
    });

    if (!fileContentRes.ok) {
      throw new Error(
        `Error fetching file content: ${fileContentRes.statusText}`
      );
    }

    // Get the file stream and convert it to a base64 string
    const fileStream = await fileContentRes.blob();
    const arrayBuffer = await fileStream.arrayBuffer();
    const fileData = Buffer.from(arrayBuffer).toString("base64");

    return fileData;
  }

  /**
   * Retrieves the content of a page as a string with unicode escape sequences
   * @param pageID - The ID of the page to fetch content from
   * @param format - The format of the content to fetch (html or json)
   * @param mode - The MindTouch content mode. Defaults to MindTouch's own default (`view`), which is
   * *rendered* output. Callers that intend to write the content back must pass `edit` so authored
   * DekiScript/template/transclusion source is preserved.
   * @returns {string} - The raw content of the page
   */
  async getPageContent(
    pageID: string,
    format: "html" | "json",
    mode?: "edit" | "view" | "raw",
    /**
     * Rethrow instead of returning "" when the page can't be read. For callers
     * that must tell an empty page from a failed fetch.
     */
    options?: { throwOnError?: boolean }
  ): Promise<string> {
    try {
      const pageContentsRes = await CXOneFetch({
        scope: "page",
        path: parseInt(pageID),
        api: MindTouch.API.Page.GET_Page_Contents(format, mode),
        subdomain: this._library,
      }).catch((err) => {
        logger.error({ err }, "pageContentsRes failed");
        throw new Error(`Error fetching page details: ${err}`);
      });

      if (!pageContentsRes.ok) {
        throw new Error(
          `Page content retrieval failed with status: ${pageContentsRes.statusText}`
        );
      }

      if (format === "html") {
        const rawText = await pageContentsRes.text();
        return rawText?.toString();
      }

      const rawContent = await pageContentsRes.json();
      // MindTouch returns `body` as a bare string, an array whose first entry is the main body
      // (later entries are section objects), or "" for an empty page. Indexing a string would yield
      // a single character, so discriminate before extracting.
      const rawBody = rawContent?.body;
      if (typeof rawBody === "string") {
        return rawBody;
      }
      if (Array.isArray(rawBody) && typeof rawBody[0] === "string") {
        return rawBody[0];
      }
      return "";
    } catch (err) {
      logger.error({ err }, "getPageContent failed");
      if (options?.throwOnError) throw err;
      return "";
    }
  }

  async getPageRawContent(
    pageID: string
  ): Promise<string> {
    const pageRawContentRes = await CXOneFetch({
      scope: "page",
      path: parseInt(pageID),
      api: MindTouch.API.Page.GET_page_RawContents,
      subdomain: this._library,
    });

    if (!pageRawContentRes.ok) {
      throw new Error(
        `Error fetching page raw content: ${pageRawContentRes.statusText}`
      );
    }
    return await pageRawContentRes.text();
  }

  async getPageDetails(
    pageID: string
  ): Promise<PageDetailsResponse | undefined> {
    if (!pageID) {
      throw new Error("Missing pageID");
    }

    const { overview } = await this.getPageOverview(pageID);
    const tags = await this.getPageTags(pageID);

    return {
      overview,
      tags,
    };
  }

  async getPageOverview(
    pageID: string
  ): Promise<{ overview: string; etag?: string }> {
    if (!pageID) {
      throw new Error("Missing page ID");
    }

    const pagePropertiesRes = await CXOneFetch({
      scope: "page",
      path: parseInt(pageID),
      api: MindTouch.API.Page.GET_Page_Properties,
      subdomain: this._library,
      options: {
        headers: {
          "Cache-Control": "no-cache",
        },
      },
    }).catch((err) => {
      logger.error({ err }, "pagePropertiesRes failed");
      throw new Error(`Error fetching page details: ${err}`);
    });

    if (!pagePropertiesRes.ok) {
      throw new Error(
        `Error fetching page details: ${pagePropertiesRes.statusText}`
      );
    }

    const pagePropertiesRaw = await pagePropertiesRes.json();
    const pageProperties = Array.isArray(pagePropertiesRaw?.property)
      ? pagePropertiesRaw.property
      : [pagePropertiesRaw?.property];
    const overviewProperty = pageProperties
      .filter((p: any) => !!p)
      .find((prop: any) => prop["@name"] === MindTouch.PageProps.PageOverview);
    const overviewText = overviewProperty?.contents?.["#text"] || "";

    return {
      overview: overviewText,
      etag: overviewProperty?.["@etag"],
    };
  }

  async getPageTags(pageID: string): Promise<PageTag[]> {
    if (!pageID) {
      throw new Error("Missing page ID");
    }
    const path = !isNaN(Number(pageID)) ? parseInt(pageID) : pageID;
    const pageTagsRes = await CXOneFetch({
      scope: "page",
      path,
      api: MindTouch.API.Page.GET_Page_Tags,
      subdomain: this._library,
      options: {
        headers: {
          "Cache-Control": "no-cache",
        },
      },
    }).catch((err) => {
      logger.error({ err }, "pageTagsRes failed");
      throw new Error(`Error fetching page tags: ${err}`);
    });

    if (!pageTagsRes.ok) {
      throw new Error(`Error fetching page tags: ${pageTagsRes.statusText}`);
    }

    const pageTagsData = await pageTagsRes.json();
    const pageTags = [];
    if (Array.isArray(pageTagsData.tag)) {
      pageTags.push(...pageTagsData.tag);
    } else if (pageTagsData.tag) {
      pageTags.push(pageTagsData.tag);
    }

    return pageTags;
  }

  /**
   * Retrieves the pure text content of a page, excluding HTML tags
   * @param pageID
   * @returns {string} - The text content of the page
   */
  async getPageTextContent(pageID: string): Promise<string> {
    try {
      const pageRawBody = await this.getPageContent(pageID, "json");
      if (!pageRawBody) {
        return "";
      }
      const cheerioObj = cheerio.load(pageRawBody);
      const pageText = cheerioObj.text(); // Extract text from HTML

      return pageText;
    } catch (err) {
      logger.error({ err }, "getPageTextContent failed");
      return "";
    }
  }

  async getPageImages(pageID: string): Promise<PageImagesRes | undefined> {
    const pageImagesRes = await CXOneFetch({
      scope: "page",
      path: parseInt(pageID),
      api: MindTouch.API.Page.GET_Page_Images,
      subdomain: this._library,
    }).catch((err) => {
      logger.error({ err }, "pageImagesRes failed");
      throw new Error(`Error fetching page images: ${err}`);
    });

    if (!pageImagesRes.ok) {
      throw new Error(
        `Error fetching page images: ${pageImagesRes.statusText}`
      );
    }

    const parsed = await pageImagesRes.json();
    if (!parsed.file) {
      return undefined;
    }

    return parsed;
  }

  async getPageFiles(pageID: string): Promise<PageFile[]> {
    // silentFail: CXOneFetch throws on any non-2xx unless told otherwise, which
    // would bypass the caller-facing error below (and, in getFileBytes /
    // putPageFile, the per-file skip their callers rely on).
    const pageFilesRes = await CXOneFetch({
      scope: "page",
      path: parseInt(pageID),
      api: MindTouch.API.Page.GET_Page_Files,
      subdomain: this._library,
      silentFail: true,
    });

    if (!pageFilesRes.ok) {
      throw new Error(`Error fetching page files: ${pageFilesRes.statusText}`);
    }

    const parsed = (await pageFilesRes.json()) as PageImagesRes | undefined;
    if (!parsed?.file) return [];
    return Array.isArray(parsed.file) ? parsed.file : [parsed.file];
  }

  /**
   * Downloads a file's original bytes. `fileID` is the MindTouch files API id,
   * not a page id.
   *
   * `maxBytes` is checked against `Content-Length` *before* the body is read,
   * so an oversized attachment is reported rather than buffered. Callers that
   * copy attachments in bulk must pass it — see BookService.MAX_COPYABLE_FILE_BYTES.
   */
  async getFileBytes(
    fileID: string,
    { maxBytes }: { maxBytes?: number } = {},
  ): Promise<
    | { ok: true; bytes: ArrayBuffer; contentType: string }
    | { ok: false; reason: "unavailable" }
    | { ok: false; reason: "too-large"; size: number }
  > {
    const fileContentRes = await CXOneFetch({
      scope: "files",
      path: parseInt(fileID, 10),
      api: MindTouch.API.File.GET_File("original"),
      subdomain: this._library,
      silentFail: true,
    });

    if (!fileContentRes.ok) {
      return { ok: false, reason: "unavailable" };
    }

    if (maxBytes != null) {
      const declared = Number(fileContentRes.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > maxBytes) {
        // Drain rather than leave the socket hanging on an unread body.
        await fileContentRes.body?.cancel().catch(() => {});
        return { ok: false, reason: "too-large", size: declared };
      }
    }

    const contentType =
      fileContentRes.headers.get("content-type") ?? "application/octet-stream";
    const bytes = await fileContentRes.arrayBuffer();

    // A chunked response carries no Content-Length, so the pre-read check above
    // cannot fire. Re-check the real size and drop the buffer rather than hand a
    // multi-hundred-MB payload on to an upload that would double it.
    if (maxBytes != null && bytes.byteLength > maxBytes) {
      return { ok: false, reason: "too-large", size: bytes.byteLength };
    }

    return { ok: true, bytes, contentType };
  }

  async putPageFile(
    pageID: string,
    fileName: string,
    body: ArrayBuffer | Buffer,
    contentType: string,
  ): Promise<PageFile | undefined> {
    const putRes = await CXOneFetch({
      scope: "page",
      path: parseInt(pageID, 10),
      api: MindTouch.API.Page.PUT_Page_File(fileName),
      subdomain: this._library,
      silentFail: true,
      options: {
        method: "PUT",
        // Buffer.from(arrayBuffer) is a zero-copy view. Buffer.from(new
        // Uint8Array(...)) would copy, doubling peak memory for every
        // attachment the remixer's full-copy mode moves.
        body: Buffer.isBuffer(body) ? body : Buffer.from(body),
        headers: {
          "Content-Type": contentType,
        },
      },
    });

    if (!putRes.ok) {
      return undefined;
    }

    return (await putRes.json()) as PageFile;
  }

  async getPageVisibility(pageID: string): Promise<string> {
    try {
      if (!pageID) {
        throw new Error("Missing page ID");
      }

      const pageSecurityRes = await CXOneFetch({
        scope: "page",
        path: parseInt(pageID),
        api: MindTouch.API.Page.GET_Page_Security,
        subdomain: this._library,
        options: {
          headers: {
            "Cache-Control": "no-cache",
          }
        }
      }).catch((err) => {
        logger.error({ err }, "pageSecurityRes failed");
        throw new Error(`Error fetching page security: ${err}`);
      });

      if (!pageSecurityRes.ok) {
        throw new Error(
          `Error fetching page details: ${pageSecurityRes.statusText}`
        );
      }

      const pageSecurityRaw = await pageSecurityRes.json();
      const visibility = pageSecurityRaw?.["permissions.page"]?.restriction?.["#text"]?.toString() ?? "Semi-Private";

      return visibility;
    } catch (err) {
      logger.error({ err }, "getPageVisibility failed");
      throw new Error("internal");
    }
  }

  /**
   * @param opts.allowEmpty - Permit writing an empty body. Only for callers whose intended result
   * genuinely is a blank page (e.g. stripping a page whose entire body was a template). By default
   * an empty payload is rejected, since for every other caller it means the content was lost.
   */
  async updatePageContent(
    pageID: string,
    xmlEncodedContent: string,
    opts?: { allowEmpty?: boolean }
  ): Promise<boolean> {
    try {
      if (!opts?.allowEmpty && !xmlEncodedContent?.trim()) {
        throw new Error(`Refusing to write empty content to page ${pageID}`);
      }

      const expert = await (ExpertWithSSM.getInstance()).forLibrary(this._library);
      if (!expert) {
        throw new Error("internal");
      }

      const updatedContentRes = await expert.pages.postPageContents(
        parseInt(pageID),
        `<content><body>${xmlEncodedContent}</body></content>`,
        {
          edittime: "now",
          comment: "Updated by LibreBot",
        },
        {
          headers: {
            "Content-Type": "application/xml",
          }
        }
      )

      if (updatedContentRes?.["@status"] !== "success") {
        throw new Error("internal");
      }

      return true;
    } catch (err) {
      logger.error({ err }, "updatePageContent failed");
      return false;
    }
  }

  /**
   * Replaces a page's tags with exactly `tags`. Unlike `updatePageDetails`, which always carries
   * the page's existing system tags over (so it can't remove one, e.g. clear an `author@` tag),
   * this writes the list as given. Callers should start from the page's current tags and change
   * only what they mean to.
   */
  async setPageTags(pageID: string, tags: string[]): Promise<void> {
    const body = `<tags>${[...new Set(tags)]
      .map((tag) => `<tag value="${encodeXML(tag)}" />`)
      .join("")}</tags>`;
    const res = await CXOneFetch({
      scope: "page",
      path: parseInt(pageID),
      api: MindTouch.API.Page.PUT_Page_Tags,
      subdomain: this._library,
      options: {
        method: "PUT",
        headers: { "Content-Type": "application/xml" },
        body,
      },
    });
    if (!res.ok) {
      throw new Error(`Failed to update page tags: ${res.status} ${res.statusText}`);
    }
  }

  async updatePageDetails(
    pageID: string,
    summary?: string,
    tags?: string[],
    options?: { preserveExisting?: boolean }
  ): Promise<["location" | "internal" | null, boolean]> {
    let error = null;
    let success = false;
    try {
      if (!pageID) {
        throw new Error("location");
      }

      if (summary) {
        // Ensure new summary is XML encoded and newlines/whitespace is removed
        const newLinesRemoved = summary.replace(/\n/g, "").trim();
        const encodedSummary = encodeXML(newLinesRemoved);
        const _body = `<overview>${encodedSummary}</overview>`;

        // Update or set page overview property
        const updatedOverviewRes = await CXOneFetch({
          scope: "page",
          path: parseInt(pageID),
          api: MindTouch.API.Page.PUT_Page_Overview,
          subdomain: this._library,
          options: {
            method: "PUT",
            headers: {
              "Content-Type": "application/xml",
            },
            body: _body,
          },
        });

        if (!updatedOverviewRes.ok) {
          throw new Error("internal");
        }
      }

      if (tags && tags.length) {
        const currentPageTags = await this.getPageTags(pageID.toString());

        // Book functionality tags that should not be removed
        const systemTags = currentPageTags.filter((tag) =>
          this.DISABLED_PAGE_TAG_PREFIXES.some((prefix) =>
            tag["@value"].startsWith(prefix)
          )
        );
        const systemTagValues = Array.from(
          new Set<string>([...systemTags.map((tag) => tag["@value"])])
        );

        // preserveExisting: `tags` is a set of additions, not the page's full
        // tag list. Keep every existing tag (PUT replaces the whole set), except
        // those sharing a system prefix with an incoming tag, which the incoming
        // tag supersedes.
        if (options?.preserveExisting) {
          const incomingPrefixes = this.DISABLED_PAGE_TAG_PREFIXES.filter(
            (prefix) => tags.some((t) => t.startsWith(prefix))
          );
          const kept = currentPageTags
            .map((tag) => tag["@value"])
            .filter(
              (v) => !incomingPrefixes.some((prefix) => v.startsWith(prefix))
            );
          const merged = Array.from(new Set<string>([...kept, ...tags]));
          const mergedRes = await CXOneFetch({
            scope: "page",
            path: parseInt(pageID),
            api: MindTouch.API.Page.PUT_Page_Tags,
            subdomain: this._library,
            options: {
              method: "PUT",
              headers: { "Content-Type": "application/xml" },
              body: MindTouch.Templates.PUT_PageTags(merged),
            },
          });
          if (!mergedRes.ok) {
            throw new Error("internal");
          }
          return [null, true];
        }

        const withNewTags = [...systemTagValues, ...tags];

        // Prefer new system tags over old ones
        // For each item in this.DISABLED_PAGE_TAG_PREFIXES, check if there are multiple tags with the same prefix
        // If so, keep the one from the new tags, and remove the old one (from toKeepValues)
        // If not, keep the old one
        const withNewSystemTagsPreferred = withNewTags.reduce((acc, tag) => {
          // If it's not a system tag, keep it
          if (
            !this.DISABLED_PAGE_TAG_PREFIXES.some((prefix) =>
              tag.startsWith(prefix)
            )
          ) {
            return [...acc, tag];
          }

          const prefix = this.DISABLED_PAGE_TAG_PREFIXES.find((prefix) =>
            tag.startsWith(prefix)
          );
          if (!prefix) {
            return [...acc, tag];
          }

          const oldTag = systemTagValues.find((t) => t.startsWith(prefix));
          const newTag = tags.find((t) => t.startsWith(prefix));
          if (oldTag && newTag) {
            return [...acc, newTag];
          }
          return [...acc, tag];
        }, [] as string[]);

        // Ensure no duplicates
        const newTagsSet = new Set<string>([...withNewSystemTagsPreferred]);

        // Update the page tags
        const updatedTagsRes = await CXOneFetch({
          scope: "page",
          path: parseInt(pageID),
          api: MindTouch.API.Page.PUT_Page_Tags,
          subdomain: this._library,
          options: {
            method: "PUT",
            headers: {
              "Content-Type": "application/xml",
            },
            body: MindTouch.Templates.PUT_PageTags(Array.from(newTagsSet)),
          },
        });

        if (!updatedTagsRes.ok) {
          throw new Error("internal");
        }
      }

      success = true;
    } catch (err: any) {
      error = err.message ?? "internal";
      success = false;
    }

    return [error, success];
  }

  /**
   * Add or remove ShowOrg from a page body.
   * Handles both `{{template.ShowOrg()}}` and `<span class="script">template.ShowOrg()</span>`.
   * @returns true if the page was updated (or already in the desired state)
   */
  async activateShowOrg(pageID: string, active: boolean): Promise<boolean> {
    if (!pageID) {
      throw new Error("Missing pageID");
    }

    const SHOW_ORG_TOKEN = "{{template.ShowOrg()}}";

    const rawContents = await this.getPageRawContent(pageID);
    let content = rawContents ?? "";
    try {
      const parsed = JSON.parse(rawContents);
      if (typeof parsed?.body === "string") {
        content = parsed.body;
      } else if (Array.isArray(parsed?.body) && parsed.body[0] != null) {
        content = String(parsed.body[0]);
      }
    } catch {
      // rawContents is already HTML/text
    }
    const currentShowOrg = BookService.bodyHasShowOrg(content);
    let nextContent = content;
    if (active) {
      if (currentShowOrg) {
        return true;
      }
      
      nextContent = `${content}\n<p>${SHOW_ORG_TOKEN}</p>`;
    } else {
      if (!currentShowOrg) {
        return true;
      }
      nextContent = BookService.stripShowOrg(content);
    }

    // Stripping ShowOrg from a page whose body was only the template legitimately empties it.
    return this.updatePageContent(pageID, nextContent, { allowEmpty: true });
  }

  public getMatterRootPagePath(basePath: string, matterType: BookMatterType): string {
    const rootPage = matterType === 'Front' ? BookService.MATTER_ROOT_PATHS.Front : BookService.MATTER_ROOT_PATHS.Back;
    return assembleUrl([basePath, rootPage]);
  }

  async _setMatterRootPageProperties(basePath: string, matterType: BookMatterType): Promise<void> {
    try {
      const expert = await ExpertWithSSM.getInstance().forLibrary(this._library);
      if (!expert) {
        throw new Error("internal");
      }

      const path = assembleUrl([basePath]);
      const label = `${matterType} matter root page`;

      const thumbnailURL = matterType === 'Front'
        ? BookService.DEFAULT_THUMBNAILS.FRONT_MATTER
        : BookService.DEFAULT_THUMBNAILS.BACK_MATTER;
      const thumbnail = await BookService._fetchThumbnail(thumbnailURL);
      if (thumbnail) {
        await BookService._setPageThumbnail(expert, path, thumbnail, label);
      }

      await BookService._setGuidePageProperties(expert, this._library, path, label);
    } catch (err) {
      logger.error({ err }, `Error setting ${matterType} matter root page properties`);
    }
  }

  /**
   * Creates a single matter page, treating "page already exists" as a non-fatal outcome
   * when `overwriteExisting` is false.
   *
   * Deki reports an existing page two different ways under `abort=exists`: an HTTP 409,
   * or a 200 whose body carries `edit["@status"] === "conflict"`. Both mean "the author
   * already has a page here, leave it alone"; anything else is a real failure and is
   * re-thrown so the caller can abort.
   *
   * @param label - Human-readable page name used in log output (e.g. `'TitlePage'`).
   * @returns The page ID when this call created or overwrote the page, or `null` on conflict.
   */
  private static async _createPage({
    expert,
    path,
    contents,
    title,
    label,
    overwriteExisting,
    conflictBehavior = 'skip',
  }: {
    expert: Expert;
    path: string;
    contents: string;
    title: string;
    label: string;
    overwriteExisting: boolean;
    conflictBehavior?: 'skip' | 'throw';
  }): Promise<number | null> {
    const onConflict = (): null => {
      if (conflictBehavior === 'throw') {
        throw new BookPageConflictError(path, label);
      }
      logger.warn(`${label} already exists, skipping creation.`);
      return null;
    };

    try {
      const res = await expert.pages.postPageContents(path, contents, {
        title,
        edittime: 'now',
        abort: overwriteExisting ? 'never' : 'exists',
      })

      const status = res?.['@status'];
      if (status === 'conflict') {
        return onConflict();
      }
      if (status !== 'success') {
        throw new Error(
          `Failed to create ${label}: unexpected response status "${status ?? 'none'}".`,
        );
      }

      const pageID = Number(res.page?.['@id']);
      return Number.isFinite(pageID) ? pageID : null;
    } catch (error) {
      if (error instanceof BookPageConflictError) {
        throw error;
      }
      if (!BookService.is409Conflict(error)) {
        throw error; // Re-throw anything that isn't "page already exists"
      }
      return onConflict();
    }
  }

  /**
   * Resolves a page's numeric ID from its path. Used when {@link BookService._createPage}
   * returns `null` because the page already existed and was left in place.
   *
   * @returns The page ID, or `null` if it could not be resolved (never throws).
   */
  private static async _resolvePageID(expert: Expert, path: string): Promise<number | null> {
    try {
      const info = await expert.pages.getPageInfo(path);
      const pageID = Number(info?.['@id']);
      return Number.isFinite(pageID) ? pageID : null;
    } catch (error) {
      logger.warn({ err: error, path }, 'Error resolving page ID');
      return null;
    }
  }

  /**
   * Numeric slot at the start of a matter page's URL leaf: `01:_TitlePage` → `01`,
   * `01.02:_Preface` → `01.02`, `11:_Answers` → `11`. Custom pages are slotted between the
   * defaults this way (see the Remixer's matter numbering), so sorting by it restores
   * the intended order.
   */
  private static _matterSlotFromPath(path: string): string | null {
    const leaf = path.split('/').pop() ?? '';
    let decoded = leaf;
    try {
      decoded = decodeURIComponent(leaf);
    } catch {
      // Malformed encoding — fall through with the raw leaf.
    }
    return decoded.match(/^(\d+(?:\.\d+)*):/)?.[1] ?? null;
  }

  /**
   * Orders matter pages so they appear where readers and PDF generation expect them.
   *
   * CXOne appends newly created pages to the end of a custom-ordered sibling list, so without
   * this Front Matter can land after the chapters and Back Matter before them. The root page
   * goes first (Front) or last (Back) among the cover's children, and all of its children —
   * defaults and any custom pages slotted between them — are ordered by their URL slot.
   * Children without a slot keep their relative order after the slotted ones.
   *
   * Non-fatal: the matter pages are usable even if ordering fails, so errors are logged, not thrown.
   *
   * @param rootPageID - ID of the matter root page, or `null` to resolve it from `rootPath`.
   */
  private static async _orderMatterPages({
    expert,
    coverPagePath,
    matterType,
    rootPath,
    rootPageID,
  }: {
    expert: Expert;
    coverPagePath: string;
    matterType: BookMatterType;
    rootPath: string;
    rootPageID: number | null;
  }): Promise<void> {
    try {
      const rootID = rootPageID ?? await BookService._resolvePageID(expert, rootPath);
      if (rootID === null) {
        logger.warn(`Could not resolve ${matterType} Matter root page ID; skipping ordering.`);
        return;
      }

      if (matterType === 'Front') {
        await expert.pages.putPageOrder(rootID, { afterid: 0 }); // 0 places it first
      } else {
        // Read the tree directly rather than through the cached TOC helpers, which may not
        // include the page we just created.
        const treeRes = await expert.pages.getPageTree(coverPagePath);
        const subpages = treeRes?.page?.subpages;
        const rootPages = subpages ? subpages.page : undefined;
        const pagesArr = rootPages ? (Array.isArray(rootPages) ? rootPages : [rootPages]) : [];
        const lastPageID = Number(pagesArr.at(-1)?.['@id']);

        if (!Number.isFinite(lastPageID)) {
          logger.warn('Could not determine last page in book; skipping Back Matter ordering.');
        } else if (lastPageID !== rootID) {
          await expert.pages.putPageOrder(rootID, { afterid: lastPageID });
        }
      }

      const subpagesRes = await expert.pages.getPageSubpages(rootID, { limit: 'all' });
      const rawChildren = subpagesRes?.['page.subpage'];
      const children = (rawChildren ? (Array.isArray(rawChildren) ? rawChildren : [rawChildren]) : [])
        .map((child, index) => ({
          pageID: Number(child['@id']),
          slot: BookService._matterSlotFromPath(
            (child.path && typeof child.path === 'object' ? child.path['#text'] : '') ?? '',
          ),
          index,
        }))
        .filter((child) => Number.isFinite(child.pageID));

      // Stable: slotted pages by slot, then unslotted pages in their current order.
      children.sort((a, b) => {
        if (a.slot === null || b.slot === null) {
          return a.slot === b.slot ? a.index - b.index : a.slot === null ? 1 : -1;
        }
        return a.slot.localeCompare(b.slot, undefined, { numeric: true }) || a.index - b.index;
      });

      let previousID = 0;
      for (const child of children) {
        await expert.pages.putPageOrder(child.pageID, { afterid: previousID });
        previousID = child.pageID;
      }
    } catch (error) {
      logger.warn({ err: error }, `Error ordering ${matterType} Matter pages`);
    }
  }

  /**
   * Fetches a thumbnail image so it can be attached to a page.
   *
   * @returns The image bytes, or `null` if the fetch failed (never throws; a missing
   * thumbnail must not fail page creation).
   */
  private static async _fetchThumbnail(url: string): Promise<Buffer | null> {
    try {
      const res = await axios.get(url, { responseType: 'arraybuffer' });
      return Buffer.from(res.data);
    } catch (error) {
      logger.warn({ err: error }, `Error fetching thumbnail "${url}"`);
      return null;
    }
  }

  /**
   * Attaches a thumbnail to a page. Best-effort: failures are logged, never thrown.
   *
   * @param label - Human-readable page name used in log output.
   */
  private static async _setPageThumbnail(
    expert: Expert,
    path: string,
    thumbnail: Buffer,
    label: string,
  ): Promise<void> {
    try {
      await expert.pages.putPageFileName(path, BookService.THUMBNAIL_FILE_NAME, thumbnail);
    } catch (error) {
      logger.error({ detail: [label, error] }, 'Error setting thumbnail for %s');
    }
  }

  /**
   * Writes page properties, skipping any whose value is missing.
   *
   * Property names must be the full Deki `namespace#key` form, so always pass values from
   * {@link CXOne.PageProps} rather than string literals; a name Deki does not recognise is
   * stored without complaint and then silently ignored by the renderer.
   *
   * Best-effort: failures are logged, never thrown.
   *
   * @param properties - `[propertyName, value]` pairs; entries with a nullish value are skipped.
   * @param label - Human-readable page name used in log output.
   */
  private static async _setPageProperties(
    expert: Expert,
    path: string,
    properties: Array<[string, string | undefined]>,
    label: string,
  ): Promise<void> {
    try {
      await Promise.all(
        properties
          .filter((entry): entry is [string, string] => entry[1] != null)
          .map(([name, value]) =>
            expert.pages.postPageProperties(
              path,
              name,
              value,
              { abort: 'never' },
              BookService.PROPERTY_HEADERS,
            ),
          ),
      );
    } catch (error) {
      logger.error({ detail: [label, error] }, 'Error setting properties for %s');
    }
  }

  /**
   * Looks up the library's configured "Topic hierarchy" guide tab template.
   *
   * The template carries a library-specific `guid`, so it must be read from the Library
   * record rather than hardcoded.
   *
   * @returns The template JSON, or `undefined` if the library has none configured.
   */
  private static async _getGuideTabTemplate(library: string): Promise<string | undefined> {
    const libraryService = new LibraryService();
    const template = await libraryService
      .getGuideTabTemplate(library, BookService.GUIDE_TAB_TEMPLATE_KEY)
      .catch((err) => {
        logger.error({ err }, 'Error fetching guide tab template');
        return undefined;
      });

    if (!template) {
      logger.warn(`No "${BookService.GUIDE_TAB_TEMPLATE_KEY}" guide tab template configured for library "${library}"; ${CXOne.PageProps.GuideTabs} will not be set.`);
    }
    return template;
  }

  /**
   * Applies the properties that make a page render as a "Single (Topic hierarchy)" guide:
   * a hidden welcome block, `guideDisplay=single`, and the library's guide tab template.
   *
   * Best-effort: failures are logged, never thrown.
   *
   * @param label - Human-readable page name used in log output.
   */
  private static async _setGuidePageProperties(
    expert: Expert,
    library: string,
    path: string,
    label: string,
  ): Promise<void> {
    const guideTabTemplate = await BookService._getGuideTabTemplate(library);
    await BookService._setPageProperties(
      expert,
      path,
      [
        [CXOne.PageProps.WelcomeHidden, 'true'],
        [CXOne.PageProps.GuideDisplay, 'single'],
        [CXOne.PageProps.GuideTabs, guideTabTemplate],
      ],
      label,
    );
  }

  /**
   * Creates a book's cover page and applies its default properties and thumbnail.
   *
   * Static because the cover page is what a book's ID is derived from, so callers cannot
   * construct a {@link BookService} until after this resolves.
   *
   * @param library - Library subdomain (e.g. `chem`).
   * @param coverPagePath - CXOne path of the cover page to create.
   * @param overwriteExisting - When false (default), an existing cover page is left untouched.
   * @throws If the cover page could not be created. Property and thumbnail failures are
   * logged but do not throw, since the book is usable without them.
   */
  public static async createBookCoverPage({
    library,
    coverPagePath,
    title,
    overwriteExisting = false,
    throwOnConflict = false,
  }: {
    library: string;
    coverPagePath: string;
    title: string;
    overwriteExisting?: boolean;
    throwOnConflict?: boolean;
  }): Promise<number | null> {
    const expert = await ExpertWithSSM.getInstance().forLibrary(library);

    const pageID = await BookService._createPage({
      expert,
      path: coverPagePath,
      contents: CXOne.Templates.POST_CreateBook,
      title,
      label: `book cover page "${title}"`,
      overwriteExisting,
      conflictBehavior: throwOnConflict ? 'throw' : 'skip',
    });

    // The page was already there and we didn't create it. Applying our properties
    // and thumbnail here would overwrite whatever the existing book has set, so
    // leave it untouched.
    if (pageID === null) {
      return null;
    }

    await BookService._setPageProperties(
      expert,
      coverPagePath,
      [
        [CXOne.PageProps.WelcomeHidden, 'true'],
        [CXOne.PageProps.SubPageListing, 'simple'],
      ],
      `book cover page "${title}"`,
    );

    const thumbnail = await BookService._fetchThumbnail(BookService.DEFAULT_THUMBNAILS.DEFAULT);
    if (thumbnail) {
      await BookService._setPageThumbnail(expert, coverPagePath, thumbnail, `book cover page "${title}"`);
    }

    return pageID;
  }

  /**
   * Creates a book's first chapter and applies the guide properties and default thumbnail.
   *
   * Static for the same reason as {@link BookService.createBookCoverPage}: it runs before
   * the book's ID is known.
   *
   * @param library - Library subdomain (e.g. `chem`).
   * @param chapterPath - CXOne path of the chapter to create.
   * @param overwriteExisting - When false (default), an existing chapter is left untouched.
   * @throws If the chapter page could not be created. Property and thumbnail failures are
   * logged but do not throw.
   */
  public static async createFirstChapter({
    library,
    chapterPath,
    title = '1: First Chapter',
    overwriteExisting = false,
  }: {
    library: string;
    chapterPath: string;
    title?: string;
    overwriteExisting?: boolean;
  }): Promise<number | null> {
    const expert = await ExpertWithSSM.getInstance().forLibrary(library);

    const pageID = await BookService._createPage({
      expert,
      path: chapterPath,
      contents: CXOne.Templates.POST_CreateBookChapter,
      title,
      label: `first chapter "${title}"`,
      overwriteExisting,
    });

    // Pre-existing page: don't overwrite its properties or thumbnail.
    if (pageID === null) {
      return null;
    }

    await BookService._setGuidePageProperties(expert, library, chapterPath, `first chapter "${title}"`);

    const thumbnail = await BookService._fetchThumbnail(BookService.DEFAULT_THUMBNAILS.DEFAULT);
    if (thumbnail) {
      await BookService._setPageThumbnail(expert, chapterPath, thumbnail, `first chapter "${title}"`);
    }

    return pageID;
  }

  /**
 * Creates the default LibreTexts front matter pages (Title Page, Info Page, Table of Contents, Licensing, etc.)
 * as subpages of the given cover page. Provides an overwriteExisting option to control whether to only create pages if they don't already exist, or to overwrite existing pages,
 * which is useful for ensuring the correct structure and content for PDF generation, but should be used with caution as some authors have customized their front matter pages.
 * @param param0
 */
  public async createDefaultFrontMatter({
    coverPagePath,
    coverPageFullURL,
    titlePageInfo,
    overwriteExisting = false,
  }: {
    coverPagePath: string;
    coverPageFullURL: string;
    titlePageInfo: { title: string; author: string; summary: string; };
    overwriteExisting?: boolean;
  }) {
    try {
      const expert = await ExpertWithSSM.getInstance().forLibrary(this._library);
      const basePath = this.getMatterRootPagePath(coverPagePath, 'Front');

      const QRoptions = { errorCorrectionLevel: 'L', margin: 2, scale: 2 };

      // Root page first, then its children. A conflict on any of them is expected when
      // overwriteExisting is false and must not stop the remaining pages from being created.
      const frontMatterRootPageId = await BookService._createPage({
        expert,
        path: assembleUrl([basePath]),
        contents: CXOne.Templates.POST_MatterRootPage,
        title: 'Front Matter',
        label: 'Front Matter root page',
        overwriteExisting,
      });

      const frontMatterPages = [
        {
          path: assembleUrl([basePath, '01%3A_TitlePage']),
          contents: CXOne.Templates.POST_TitlePage(titlePageInfo.title, titlePageInfo.author, titlePageInfo.summary, coverPageFullURL, QRoptions),
          title: 'TitlePage',
          label: 'TitlePage',
        },
        {
          path: assembleUrl([basePath, '02%3A_InfoPage']),
          contents: CXOne.Templates.POST_InfoPage,
          title: 'InfoPage',
          label: 'InfoPage',
        },
        {
          path: assembleUrl([basePath, '03%3A_Table_of_Contents']),
          contents: CXOne.Templates.POST_DynamicTOCLayout,
          title: 'Table of Contents',
          label: 'Table of Contents',
        },
        {
          path: assembleUrl([basePath, '04%3A_Licensing']),
          contents: CXOne.Templates.POST_DynamicLicensingLayout,
          title: 'Licensing',
          label: 'Licensing page',
        },
      ];

      // Sequential: Deki serialises writes under the same parent anyway, and ordering keeps log output readable.
      for (const page of frontMatterPages) {
        await BookService._createPage({ expert, overwriteExisting, ...page });
      }

      await BookService._orderMatterPages({
        expert,
        coverPagePath,
        matterType: 'Front',
        rootPath: basePath,
        rootPageID: frontMatterRootPageId,
      });

      // Set thumbnail and misc properties
      await this._setMatterRootPageProperties(basePath, 'Front');
      void BookService.invalidatePublicTOC(this._bookID);
    } catch (err) {
      logger.error({ err }, 'Fatal error creating default front matter pages');
      throw err;
    }
  }

  /**
 * Creates the default LibreTexts back matter pages (Index, Glossary, Detailed Licensing, etc.) as subpages of the given cover page.
 * Provides an overwriteExisting option to control whether to only create pages if they don't already exist, or to overwrite existing pages,
 * which is useful for ensuring the correct structure and content for PDF generation, but should be used with caution as some authors have customized their back matter pages.
 * @param param0
 */
  public async createDefaultBackMatter({
    coverPagePath,
    overwriteExisting = false,
  }: {
    coverPagePath: string;
    overwriteExisting?: boolean;
  }) {
    try {
      const expert = await ExpertWithSSM.getInstance().forLibrary(this._library);
      const basePath = this.getMatterRootPagePath(coverPagePath, 'Back');

      // Root page first, then its children. A conflict on any of them is expected when
      // overwriteExisting is false and must not stop the remaining pages from being created.
      const backMatterRootPageId = await BookService._createPage({
        expert,
        path: assembleUrl([basePath]),
        contents: CXOne.Templates.POST_MatterRootPage,
        title: 'Back Matter',
        label: 'Back Matter root page',
        overwriteExisting,
      });

      const backMatterPages = [
        {
          path: assembleUrl([basePath, '10%3A_Index']),
          contents: CXOne.Templates.POST_DynamicIndexLayout,
          title: 'Index',
          label: 'Index page',
        },
        {
          path: assembleUrl([basePath, '20%3A_Glossary']),
          contents: `
        ${CXOne.Templates.POST_DynamicGlossaryLayout}
        \n<p class="template:tag-insert"><em>Tags recommended by the template: </em><a href="#">article:topic</a><a href="#">showtoc:no</a><a href="#">printoptions:no-header</a><a href="#">columns:three</a></p>
        `,
          title: 'Glossary',
          label: 'Glossary page',
        },
        {
          path: assembleUrl([basePath, '30%3A_Detailed_Licensing']),
          contents: CXOne.Templates.POST_DynamicDetailedLicensingLayout,
          title: 'Detailed Licensing',
          label: 'Detailed Licensing page',
        },
      ];

      // Sequential: Deki serialises writes under the same parent anyway, and ordering keeps log output readable.
      for (const page of backMatterPages) {
        await BookService._createPage({ expert, overwriteExisting, ...page });
      }

      await BookService._orderMatterPages({
        expert,
        coverPagePath,
        matterType: 'Back',
        rootPath: basePath,
        rootPageID: backMatterRootPageId,
      });

      // Set thumbnail and misc properties
      await this._setMatterRootPageProperties(basePath, 'Back');
      void BookService.invalidatePublicTOC(this._bookID);
    } catch (err) {
      logger.error({ err }, 'Fatal error creating default back matter pages');
      throw err;
    }
  }
}
