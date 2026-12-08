import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import axios from "axios";
import { useParams } from "react-router-dom";
import { useMediaQuery } from "react-responsive";

import api from "../../api";
import { useNotifications } from "../../context/NotificationContext";
import { useTypedSelector } from "../../state/hooks";
import { flattenCatalogResponse } from "../../utils/booksManagerHelpers";

import BookImportModal from "./BookImportModal";
import ContextMenu from "./BookContent/ContextMenu";
import TreeDnd from "./BookContent/Dashboard";
import TreeSkeleton from "./BookContent/TreeSkeleton";
import CatalogList from "./CatalogBook/CatalogList";
import EditPanel from "./EditPanel";
import PathNameFormat from "./PathNameFormat";
import PublishPanel from "./PublishPanel";
import RecoveryModal from "./RecoveryModal";
import PublishSuccessDialog from "./PublishSuccessDialog";
import StartOverModal from "./StartOverModal";
import CorePageDeleteModal from "./CorePageDeleteModal";
import {
  Library,
  PathLevelFormat,
  PublishJobStatus,
  RemixerData,
  RemixerSubPage,
  RemixerUiState,
  copyModeStates,
  libraries,
  remixerDataInit,
  remixerUiStateInit,
} from "./model";
import {
  DraftTocReconcileReport,
  DropPosition,
  applyBookNodeDeletion,
  applyBookNodeRestore,
  isNodeUnderDeletedAncestor,
  applyDefaultBookArticleTypes,
  applySiblingDuplicateTitleSuffixes,
  buildBookPaths,
  clearLocalDraft,
  cloneBook,
  computeHighestPathLevel,
  computeLibraryImportInsertion,
  computeNodeDepth,
  getLocalDraft,
  getNewNodeTitleForDepth,
  getNodeTypeLabelForDepth,
  isBookLevelCatalogNode,
  isLibrary,
  isMatterBranchNode as isMatterBranchNodePure,
  isRemixerBookRoot,
  isRestrictedLibraryShelfNode,
  isBackMatterNode,
  isDefaultMatterPage,
  isMatterRootNode,
  isRootBookNode,
  applyCreatedPageIds,
  reconcileDraftWithToc,
  reorderBookNodes,
  sanitizePathLevelFormats,
  setLocalDraft,
  hasFormattedPathChanged,
  hasOverrideUriEndingChanged,
  joinPrefixAndIndex,
  splitFormattedPathParts,
  splitStoredFormattedPath,
  syncRenamedItemFromAutonumberTitle,
  toEditableRemixerTitle,
  withDerivedStatusFlags,
} from "./services";
import {
  Breadcrumb,
  Card,
  Heading,
  Stack,
  Text,
  Grid,
  Spinner,
} from "@libretexts/davis-react";
import useProject from "../../hooks/useProject";
import { useModals } from "../../context/ModalContext";
import PublishImportOptionsModal, {
  type PublishImportOptions,
} from "./PublishImportOptionsModal";
import ControlPanelNewUITemp from "./ControlPanel";
import { useDocumentTitle } from "usehooks-ts";
import BookActions from "./BookActions";
import LibraryActions from "./LibraryActions";
import CreateMatterModal from "./CreateMatterModal";
import { Icon } from "semantic-ui-react";

/** Stable empty fallback so `pathLevelFormats ?? EMPTY_PATH_LEVEL_FORMATS`
 * doesn't hand a fresh `[]` to the memoized <TreeDnd> on every render. */
const EMPTY_PATH_LEVEL_FORMATS: PathLevelFormat[] = [];

/**
 * Pages the server dropped from the saved book because they no longer exist in
 * the live library book, plus any kept pages it had to reparent as a result.
 */
type UntrackedNotice = {
  untracked: RemixerSubPage[];
  reparented: RemixerSubPage[];
};

/**
 * The server recomputes this on every load and cannot clear it, so the same
 * removal would be announced on every visit until the user next saves (which is
 * what actually persists the pruned book). Remember what we have already
 * reported for this project so it is announced once per session, and again only
 * if the set of missing pages actually changes.
 */
const shouldAnnounceUntracked = (
  projectID: string,
  notice: UntrackedNotice,
): boolean => {
  const signature = notice.untracked
    .map((page) => page["@id"])
    .sort()
    .join(",");
  if (!signature) return false;
  const key = `remixer_untracked_notice_${projectID}`;
  try {
    if (sessionStorage.getItem(key) === signature) return false;
    sessionStorage.setItem(key, signature);
  } catch {
    // Private-mode / storage-disabled: announcing twice beats staying silent.
  }
  return true;
};

const RemixerDashboard: React.FC = () => {
  // ==========================================================================
  // State
  // ==========================================================================
  const user = useTypedSelector((state) => state.user);
  const isSupportOrSuperAdmin = user?.isSupport || user?.isSuperAdmin;
  const { addNotification } = useNotifications();
  const { openModal, closeAllModals } = useModals();
  const { id } = useParams<{ id: string }>();

  /** Below `lg` (~1024px): book toolbar actions collapse into a dropdown (Tailwind `md` + `sm` + `xs`). */
  const isNarrowScreen = useMediaQuery({ maxWidth: 1023 });
  /** The header area is busier, so we break earlier on mid-sized screens (~1280px). */
  const isMidSizedScreen = useMediaQuery({ maxWidth: 1279 });

  const [remixerData, setRemixerData] = useState<RemixerData>(remixerDataInit);
  const [uiState, setUiState] = useState<RemixerUiState>(remixerUiStateInit);

  const [expandedNodeIdsBook, setExpandedNodeIdsBook] = useState<Set<string>>(
    new Set(),
  );
  const [expandedNodeIdsLibrary, setExpandedNodeIdsLibrary] = useState<
    Set<string>
  >(new Set());
  /** Catalog-opened library node; stays highlighted until another catalog book is loaded. */
  const [highlightedLibraryNodeId, setHighlightedLibraryNodeId] = useState<
    string | undefined
  >();

  const [undoStack, setUndoStack] = useState<RemixerSubPage[][]>([]);
  const [redoStack, setRedoStack] = useState<RemixerSubPage[][]>([]);

  const [publishStatus, setPublishStatus] = useState<PublishJobStatus>("idle");
  const [publishMessages, setPublishMessages] = useState<string[]>([]);
  /** Unchanged pages the job passed over without a per-page log line. */
  const [publishSkippedPages, setPublishSkippedPages] = useState<number>(0);
  const [publishPolling, setPublishPolling] = useState<boolean>(false);
  const [publishPanelOpen, setPublishPanelOpen] = useState<boolean>(false);
  const [publishSuccessOpen, setPublishSuccessOpen] = useState<boolean>(false);
  /** Default matter page awaiting "delete anyway" confirmation. */
  const [pendingCorePageDeleteId, setPendingCorePageDeleteId] = useState<
    string | undefined
  >();

  const [loadingRecovery, setLoadingRecovery] = useState(false);

  const { project, isLoading: isLoadingProject } = useProject(id ?? "");
  useDocumentTitle(`Remixer | ${project?.title ?? ""} | LibreTexts Conductor`);

  const [contextMenu, setContextMenu] = useState<{
    nodeId: string;
    x: number;
    y: number;
    /** Row Actions button that opened the menu; focus returns to it. */
    returnFocusTo?: HTMLElement | null;
  } | null>(null);

  const [pendingBookImport, setPendingBookImport] = useState<{
    node: RemixerSubPage;
    targetNodeId: string;
    position: DropPosition;
    targetParentId: string;
  } | null>(null);
  const [bookImportSubtree, setBookImportSubtree] = useState<
    RemixerSubPage[] | null
  >(null);
  const [bookImportSubtreeLoading, setBookImportSubtreeLoading] =
    useState(false);
  const [bookImportSelectedIds, setBookImportSelectedIds] = useState<
    Set<string>
  >(new Set());
  const [bookImportExpandedIds, setBookImportExpandedIds] = useState<
    Set<string>
  >(new Set());
  const [isImportingFromLibrary, setIsImportingFromLibrary] =
    useState<boolean>(false);

  /** When true, the selected-library useEffect skips one fetch (catalog-driven load already populated `library`). */
  const skipLibraryAutoLoadRef = useRef(false);
  /** True while a catalog pick is building the library tree (visible even when the library is unchanged). */
  const [catalogBookLoading, setCatalogBookLoading] = useState(false);
  const catalogLoadSeqRef = useRef(0);
  /**
   * Structural fingerprint of the live book as of the last time it was loaded
   * (see `computeLiveBookFingerprint` on the server). Sent with a publish so the
   * server can refuse it if the book was changed in the library since.
   */
  const liveBookFingerprintRef = useRef<string | null>(null);
  /**
   * Pages the last publish run created (draft id → live id) when that run
   * failed partway. Applied to any draft before it's re-based on the live
   * book, so pages already created aren't created again on retry — even ones
   * whose default title keeps `reconcileDraftWithToc` from matching them.
   */
  const failedRunCreatedPagesRef = useRef<
    { draftID: string; pageID: string }[]
  >([]);
  /** Last known server-persisted book state; used by the recovery modal so we don't refetch. */
  const serverStateRef = useRef<{
    book: RemixerSubPage[];
    settings: {
      autoNumbering?: boolean;
      copyModeState?: string;
      pathLevelFormats?: unknown;
      updatedAt?: string | Date;
      updatedBy?: string;
      publishedAt?: Date | string;
    };
  } | null>(null);
  // ==========================================================================
  // Derived selectors (recomputed each render)
  // ==========================================================================

  /** Currently-loaded pages for the selected library (may be undefined until loaded). */
  const selectedLibraryPages = remixerData.selectedLibrary
    ? remixerData.library?.[remixerData.selectedLibrary]
    : undefined;

  /** The book node matching the current selection, if any. */
  const selectedBookNode = uiState.selectedBookNodeId
    ? remixerData.currentBook?.find(
        (node) => node["@id"] === uiState.selectedBookNodeId,
      )
    : undefined;

  /** True when a library node is a restricted shelf (cannot be imported). */
  const isRestrictedShelfNode = useCallback(
    (nodeId: string): boolean =>
      isRestrictedLibraryShelfNode(selectedLibraryPages ?? [], nodeId),
    [selectedLibraryPages],
  );

  /** True when a library node is a catalog-registered book (triggers the extract modal). */
  const isBookLevelLibraryNode = useCallback(
    (nodeId: string): boolean =>
      isBookLevelCatalogNode(
        remixerData.catalogBook,
        remixerData.selectedLibrary,
        nodeId,
      ),
    [remixerData.catalogBook, remixerData.selectedLibrary],
  );

  /**
   * True for the front/back matter root nodes themselves and any of their
   * descendants that were NOT explicitly added by the user (i.e. default/
   * original items).  Added items inside matter sections are NOT default.
   */
  const isDefaultMatterItem = (nodeId?: string): boolean => {
    if (!nodeId) return false;
    const book = remixerData.currentBook ?? [];
    const node = book.find((n) => n["@id"] === nodeId);
    if (!node) return false;
    return isDefaultMatterPage(node);
  };

  /**
   * Which kind of core matter node `nodeId` is, for the delete confirmation:
   * a Front/Back Matter container ("section"), one of its default pages
   * ("page"), or neither (null). User-added nodes are never core.
   */
  const getCoreMatterKind = (nodeId?: string): "page" | "section" | null => {
    if (!nodeId) return null;
    const node = (remixerData.currentBook ?? []).find(
      (n) => n["@id"] === nodeId,
    );
    if (!node || node.addedItem) return null;
    if (isMatterRootNode(node)) return "section";
    if (isDefaultMatterPage(node)) return "page";
    return null;
  };

  /** Deepest path level present in the current book (drives the path-format modal). */
  const highestPathLevel = useCallback(
    (): number => computeHighestPathLevel(remixerData.currentBook ?? []),
    [remixerData.currentBook],
  );

  /** True when every folder in the current book is already expanded. */
  const isExpandedAllCurrentBookNodes = useCallback(() => {
    const { currentBook } = remixerData;
    if (!currentBook) return false;
    const nodesToExpand = currentBook
      .filter((node) => node["@subpages"])
      .map((node) => node["@id"]);
    return nodesToExpand.every((nodeId) => expandedNodeIdsBook.has(nodeId));
  }, [remixerData.currentBook, expandedNodeIdsBook]);

  /** Depth of `nodeId` from the nearest root (book cover node counts as root). */
  const getContextNodeDepth = (nodeId: string): number =>
    computeNodeDepth(remixerData.currentBook ?? [], nodeId, {
      stopAtParentId: remixerData.liberCoverID,
    });

  const contextMenuTargetNode =
    contextMenu != null
      ? (remixerData.currentBook ?? []).find(
          (n) => n["@id"] === contextMenu.nodeId,
        )
      : undefined;
  const contextMenuParentNode = contextMenuTargetNode?.parentID
    ? (remixerData.currentBook ?? []).find(
        (n) => n["@id"] === contextMenuTargetNode.parentID,
      )
    : undefined;
  const contextMenuUnderMatterRoot =
    contextMenuParentNode != null && isMatterRootNode(contextMenuParentNode);

  // Sibling add is allowed under matter roots, including above/below default
  // pages. Other default matter pages stay blocked.
  const contextMenuCanAddSibling =
    contextMenu != null &&
    !isRootBookNode(remixerData.currentBook ?? [], contextMenu.nodeId) &&
    (contextMenuUnderMatterRoot || !isDefaultMatterItem(contextMenu.nodeId));

  const contextMenuIsDeleted = contextMenuTargetNode?.deletedItem === true;

  // Core matter pages are leaves (TitlePage, Index, …); don't nest under them.
  const contextMenuCanAddChild =
    contextMenu != null && !isDefaultMatterItem(contextMenu.nodeId);

  const contextMenuCanDuplicate =
    contextMenu != null &&
    !isDefaultMatterItem(contextMenu.nodeId) &&
    !(remixerData.currentBook ?? []).some(
      (n) => n.parentID === contextMenu.nodeId,
    );

  const contextMenuDuplicateUnavailableReason =
    contextMenu == null || contextMenuCanDuplicate
      ? undefined
      : isDefaultMatterItem(contextMenu.nodeId)
        ? "not available for core pages"
        : "not available for items with subpages";

  const contextMenuTargetTitle =
    contextMenuTargetNode?.["@title"] || contextMenuTargetNode?.title || "item";

  const contextMenuSiblingTypeLabel = contextMenu
    ? getNodeTypeLabelForDepth(getContextNodeDepth(contextMenu.nodeId) - 1)
    : "Item";
  const contextMenuChildTypeLabel = contextMenu
    ? getNodeTypeLabelForDepth(getContextNodeDepth(contextMenu.nodeId))
    : "Item";

  /** Auto-numbered default prefix/index pieces for the selected node (edit-panel placeholders). */
  const selectedBookDefaultFormattedPathParts = useCallback(
    (
      nodeId?: string,
    ): {
      prefix: string;
      index: string;
    } => {
      const empty = { prefix: "", index: "" };
      if (remixerData.autoNumbering === false) return empty;
      const selectedId = nodeId ?? uiState.selectedBookNodeId;
      const book = remixerData.currentBook ?? [];
      if (!selectedId || book.length === 0) return empty;
      const normalizedBook = buildBookPaths(
        book,
        uiState.pathLevelFormats ?? [],
        {
          ignoreOverrides: true,
        },
      );
      const node = normalizedBook.find((n) => n["@id"] === selectedId);
      if (!node) return empty;
      return splitFormattedPathParts(
        node.pathNumber ?? [],
        uiState.pathLevelFormats ?? [],
        1,
      );
    },
    [
      remixerData.autoNumbering,
      remixerData.currentBook,
      uiState.pathLevelFormats,
      uiState.selectedBookNodeId,
    ],
  );

  // ==========================================================================
  // Book state mutation
  // ==========================================================================

  /** Rebuild numeric/formatted paths and status flags for a book. Optionally seeds `originalPathNumber`. */
  const normalizeBookState = useCallback(
    (
      book: RemixerSubPage[],
      options: {
        initializeOriginalPathNumber?: boolean;
        /** Prefer when settings were just applied (setState has not re-rendered yet). */
        pathLevelFormats?: PathLevelFormat[];
        autoNumbering?: boolean;
      } = {},
    ): RemixerSubPage[] => {
      const { initializeOriginalPathNumber = false } = options;
      const pathLevelFormats =
        options.pathLevelFormats ?? uiState.pathLevelFormats ?? [];
      const autoNumbering =
        options.autoNumbering ?? remixerData.autoNumbering ?? true;
      const withPaths = buildBookPaths(book, pathLevelFormats).map((page) => {
        const seedPathOriginals = initializeOriginalPathNumber;
        const seedFormattedOriginals =
          !page.addedItem && page.originalFormattedPathOverride === undefined;
        const seedUriEndingOriginal =
          !page.addedItem && page.originalOverrideUriUiEnding === undefined;
        // Backfill the split edit-panel fields for overrides that only carry the
        // combined `formattedPath` (e.g. round-tripped through the backend on publish/reload).
        const seedSplitParts =
          page.formattedPathOverride === true &&
          typeof page.formattedPath === "string" &&
          page.formattedPath.trim().length > 0 &&
          (page.formattedPathPrefix === undefined ||
            page.formattedPathIndex === undefined);
        if (
          !seedPathOriginals &&
          !seedFormattedOriginals &&
          !seedUriEndingOriginal &&
          !seedSplitParts
        )
          return page;
        return {
          ...page,
          ...(seedPathOriginals && {
            originalPathNumber: page.pathNumber ? [...page.pathNumber] : [],
          }),
          ...(seedFormattedOriginals && {
            originalFormattedPathOverride: page.formattedPathOverride === true,
            originalFormattedPath:
              page.formattedPathOverride === true
                ? (page.formattedPath ?? "").trim()
                : undefined,
          }),
          ...(seedUriEndingOriginal && {
            // Normalized to a string, never `undefined` — an undefined value
            // leaves `seedUriEndingOriginal` true forever, which defeats the
            // early `return page` above and reallocates every node on every
            // normalize (breaking the identity <TreeDnd> memoizes on).
            // `hasOverrideUriEndingChanged` compares both sides with `?? ""`.
            originalOverrideUriUiEnding: page.overrideUriUiEnding ?? "",
          }),
          ...(seedSplitParts &&
            (() => {
              const { prefix, index } = splitStoredFormattedPath(
                page.formattedPath!.trim(),
                pathLevelFormats,
              );
              return { formattedPathPrefix: prefix, formattedPathIndex: index };
            })()),
        };
      });
      const withSiblingTitles = applySiblingDuplicateTitleSuffixes(withPaths);
      const withRenamed = syncRenamedItemFromAutonumberTitle(
        withSiblingTitles,
        autoNumbering,
        pathLevelFormats,
      );
      // URL-ending drift is independent of autoNumbering, so it's checked
      // unconditionally here rather than inside the gated sync above.
      const withUriEndingDrift = withRenamed.map((page) =>
        !page.renamedItem && hasOverrideUriEndingChanged(page)
          ? { ...page, renamedItem: true }
          : page,
      );
      const withArticleTypes = applyDefaultBookArticleTypes(
        withUriEndingDrift,
        remixerData.liberCoverID,
      );
      return withDerivedStatusFlags(withArticleTypes);
    },
    [
      uiState.pathLevelFormats,
      remixerData.autoNumbering,
      remixerData.liberCoverID,
    ],
  );

  /** Apply an updater to `currentBook`, re-normalize, and optionally push the previous snapshot to undo. */
  const updateCurrentBook = (
    updater: (prevBook: RemixerSubPage[]) => RemixerSubPage[],
    options: { trackHistory?: boolean } = {},
  ) => {
    const { trackHistory = false } = options;
    setRemixerData((prev) => {
      const prevBook = prev.currentBook ?? [];
      const nextBook = normalizeBookState(updater(prevBook));
      const changed = JSON.stringify(prevBook) !== JSON.stringify(nextBook);

      if (!changed) {
        return prev;
      }

      if (trackHistory) {
        setUndoStack((prevUndo) => [...prevUndo, cloneBook(prevBook)]);
        setRedoStack([]);
      }

      return {
        ...prev,
        currentBook: nextBook,
      };
    });
  };

  /** Merge persisted draft/project settings (auto-numbering, path formats, copy mode) into state. */
  const applyDraftSettings = (settings: {
    autoNumbering?: boolean;
    copyModeState?: string;
    pathLevelFormats?: unknown;
  }) => {
    if (settings.autoNumbering !== undefined) {
      setRemixerData((prev) => ({
        ...prev,
        autoNumbering: settings.autoNumbering,
      }));
    }
    if (
      settings.copyModeState !== undefined ||
      settings.pathLevelFormats !== undefined
    ) {
      setUiState((prev) => ({
        ...prev,
        ...(settings.copyModeState !== undefined && {
          copyModeState: settings.copyModeState,
        }),
        ...(settings.pathLevelFormats !== undefined && {
          pathLevelFormats: sanitizePathLevelFormats(
            settings.pathLevelFormats as PathLevelFormat[],
          ),
        }),
      }));
    }
  };

  /** Restore the previous book snapshot from the undo stack (pushing the current one to redo). */
  const handleUndo = () => {
    setUndoStack((prevUndo) => {
      if (prevUndo.length === 0) return prevUndo;
      const previousBook = prevUndo[prevUndo.length - 1];
      setRemixerData((prev) => {
        const currentBook = prev.currentBook ?? [];
        setRedoStack((prevRedo) => [...prevRedo, cloneBook(currentBook)]);
        return {
          ...prev,
          currentBook: normalizeBookState(cloneBook(previousBook)),
        };
      });
      return prevUndo.slice(0, -1);
    });
  };

  /** Re-apply the most recently undone book snapshot. */
  const handleRedo = () => {
    setRedoStack((prevRedo) => {
      if (prevRedo.length === 0) return prevRedo;
      const nextBook = prevRedo[prevRedo.length - 1];
      setRemixerData((prev) => {
        const currentBook = prev.currentBook ?? [];
        setUndoStack((prevUndo) => [...prevUndo, cloneBook(currentBook)]);
        return {
          ...prev,
          currentBook: normalizeBookState(cloneBook(nextBook)),
        };
      });
      return prevRedo.slice(0, -1);
    });
  };

  // ==========================================================================
  // API loaders & tree expansion
  // ==========================================================================

  /** Load the entire remote book (cover + every descendant) in one request. */
  const loadEntireBook = async (
    projectId: string,
    coverPageId: string,
    libreLibrary: string,
    preserveConfigs?: boolean,
  ): Promise<RemixerSubPage[]> => {
    const res = await api.getRemixerTreeFlattened(
      projectId,
      coverPageId,
      libreLibrary,
      { preserveConfigs: preserveConfigs ?? true, flatten: true },
    );
    const nodes: RemixerSubPage[] = res.response ?? [];
    // Only this project's book is loaded here, so this is the baseline the
    // user's edits are made against.
    liveBookFingerprintRef.current =
      typeof res.fingerprint === "string" ? res.fingerprint : null;
    return nodes.map((node) => ({
      ...node,
      addedItem: false,
    }));
  };

  /**
   * Re-bases a saved (server or browser) draft on the book's live TOC so its change flags describe
   * the difference from what is published (see `reconcileDraftWithToc`). Falls
   * back to the draft as saved when the TOC can't be loaded.
   */
  const rebaseDraftOnLiveToc = async (
    book: RemixerSubPage[],
    coverPageId: string | undefined,
    libreLibrary: string | undefined,
    pathLevelFormats: unknown,
  ): Promise<{
    book: RemixerSubPage[];
    report: DraftTocReconcileReport | null;
  }> => {
    // Known facts first: pages a failed run already created are live, even
    // if the draft still has them as `new-…` or imported pages.
    ({ book } = applyCreatedPageIds(book, failedRunCreatedPagesRef.current));
    if (!coverPageId || !libreLibrary) return { book, report: null };
    try {
      // Raw live tree: overlaying saved configs would copy the draft's own
      // baselines back onto the TOC we are comparing it against.
      const toc = await loadEntireBook(id, coverPageId, libreLibrary, false);
      return reconcileDraftWithToc(
        book,
        toc,
        sanitizePathLevelFormats(pathLevelFormats as PathLevelFormat[] | undefined),
      );
    } catch (error) {
      // Loading the draft unchecked is better than not loading it, but the
      // user must know: an out-of-date draft can undo library edits on publish.
      console.error("Failed to compare the draft with the live book", error);
      liveBookFingerprintRef.current = null;
      addNotification({
        message:
          "Couldn't compare your draft with the live book. Changes made in the library since the draft was saved may be missing — reload before publishing.",
        type: "error",
        duration: 10000,
      });
      return { book, report: null };
    }
  };

  /** One summary of what re-basing the draft on the live book changed. */
  const announceTocRebase = (report: DraftTocReconcileReport | null) => {
    if (!report) return;
    const plural = (n: number) => (n === 1 ? "page" : "pages");
    const parts: string[] = [];
    if (report.adopted.length > 0) {
      parts.push(
        `${report.adopted.length} new ${plural(report.adopted.length)} in your draft ${
          report.adopted.length === 1 ? "was" : "were"
        } already published and now point to the live ${plural(report.adopted.length)}`,
      );
    }
    if (report.insertedFromToc.length > 0) {
      parts.push(
        `${report.insertedFromToc.length} ${plural(report.insertedFromToc.length)} published since the draft was saved ${
          report.insertedFromToc.length === 1 ? "was" : "were"
        } added to it`,
      );
    }
    if (report.relocated.length > 0) {
      parts.push(
        `${report.relocated.length} ${plural(report.relocated.length)} moved in the library since the draft was saved now ${
          report.relocated.length === 1 ? "follows" : "follow"
        } the live placement`,
      );
    }
    if (report.untracked.length > 0) {
      parts.push(
        report.untracked.length === 1
          ? `"${report.untracked[0]["@title"] || report.untracked[0].title}" is no longer in the live book and was removed from your draft`
          : `${report.untracked.length} pages are no longer in the live book and were removed from your draft`,
      );
    }
    if (parts.length === 0) return;
    addNotification({
      message: `${parts.join(". ")}.`,
      type: report.untracked.length > 0 ? "error" : "info",
      duration: 8000,
    });
  };

  /** Load a library subtree rooted at `rootNode` (used for catalog-book extract imports). */
  const loadLibrarySubtree = useCallback(
    async (
      projectId: string,
      rootNode: RemixerSubPage,
      libreLibrary: string,
    ): Promise<RemixerSubPage[]> => {
      // Library browse only — do not overlay this project's saved remixer
      // configs onto the tree (same reasoning as loadSelectedBook below):
      // page IDs are per-subdomain and can collide with this project's own
      // book across different libraries.
      const res = await api.getRemixerTreeFlattened(
        projectId,
        rootNode["@id"],
        libreLibrary,
        { flatten: true, preserveConfigs: false },
      );
      const nodes: RemixerSubPage[] = (res.response ?? []).map(
        (node: RemixerSubPage) => ({
          ...node,
          addedItem: false,
        }),
      );
      if (!nodes.some((node) => node["@id"] === rootNode["@id"])) {
        nodes.unshift({ ...rootNode, addedItem: false });
      }
      return nodes;
    },
    [],
  );

  /**
   * Open a catalog book: fetch its ancestry so the library tree is expanded to the book,
   * then scroll to it and keep it highlighted until another catalog book is selected.
   */
  const loadSelectedBook = async (bookID: string, lib: string) => {
    if (!id) return;
    // Only the most recent catalog pick may apply its tree or clear the spinner.
    const loadSeq = ++catalogLoadSeqRef.current;
    setCatalogBookLoading(true);
    // Prevent the selected-library useQuery from fetching home again while we
    // build the ancestry tree — that race produced a duplicate library root.
    skipLibraryAutoLoadRef.current = true;
    try {
      setRemixerData((prev) => ({ ...prev, selectedLibrary: lib as Library }));

      const targetNodeId = bookID.split("-")[1];
      const pageOptions = {
        includeMatter: false,
        linkTitle: true,
        full: false,
      };
      const nodesById = new Map<string, RemixerSubPage>();
      const expandedNodeIds = new Set<string>([targetNodeId]);

      const upsert = (node: RemixerSubPage, idOverride?: string) => {
        const nodeId = idOverride ?? node["@id"];
        if (!nodeId) return;
        nodesById.set(nodeId, {
          ...(nodesById.get(nodeId) ?? {}),
          ...node,
          "@id": nodeId,
        });
      };

      // Selected book's descendants in one request. Library browse only —
      // do not overlay this project's saved remixer configs onto the tree.
      const treeRes = await api.getRemixerTreeFlattened(id, targetNodeId, lib, {
        flatten: true,
        preserveConfigs: false,
      });
      for (const node of (treeRes.response ?? []) as RemixerSubPage[]) {
        upsert(node);
      }

      // Walk the ancestry with page details so the library tree can expand to the book.
      let pageId: string | undefined = targetNodeId;
      const visited = new Set<string>();
      while (pageId && pageId !== "-1" && !visited.has(pageId)) {
        visited.add(pageId);
        expandedNodeIds.add(pageId);

        const details = await api.getRemixerPage(
          id,
          pageId,
          lib,
          true,
          false,
          pageOptions,
        );
        if (details.err || !details.response) break;

        const node = details.response as RemixerSubPage;
        upsert(node, node["@id"] || pageId);

        const parentId = node.parentID;
        if (!parentId || parentId === "-1") break;

        // Direct children of each ancestor (siblings of the path) — one level only.
        const siblings = await api.getRemixerPage(
          id,
          parentId,
          lib,
          false,
          false,
          pageOptions,
        );
        if (siblings.err === false) {
          for (const child of (siblings.response ?? []) as RemixerSubPage[]) {
            upsert(child);
          }
        }

        pageId = parentId;
      }

      // Library home + top-level shelves (same shape as the auto-load query):
      // resolve home via "0", then load children by the real home @id.
      const libdetails = await api.getRemixerPage(
        id,
        "0",
        lib,
        true,
        false,
        pageOptions,
      );
      if (libdetails.err === false && libdetails.response) {
        const home = libdetails.response as RemixerSubPage;
        const homeId = home["@id"];
        upsert(home);
        if (homeId) {
          expandedNodeIds.add(homeId);
          const libsubpages = await api.getRemixerPage(
            id,
            homeId,
            lib,
            false,
            false,
            pageOptions,
          );
          if (libsubpages.err === false) {
            for (const child of (libsubpages.response ??
              []) as RemixerSubPage[]) {
              upsert(child);
            }
          }
        }
      }

      if (loadSeq !== catalogLoadSeqRef.current) return;

      setRemixerData((prev) => ({
        ...prev,
        library: {
          ...(prev.library ?? {}),
          [lib]: Array.from(nodesById.values()),
        },
      }));

      setExpandedNodeIdsLibrary(
        new Set(
          Array.from(expandedNodeIds).sort((a, b) => parseInt(a) - parseInt(b)),
        ),
      );

      setHighlightedLibraryNodeId(targetNodeId);
      setTimeout(() => {
        const el = document.querySelector<HTMLElement>(
          `[data-node-id="${targetNodeId}"]`,
        );
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 200);
    } catch (error) {
      if (loadSeq === catalogLoadSeqRef.current) {
        addNotification({
          message:
            error instanceof Error
              ? error.message
              : "Failed to load the selected book.",
          type: "error",
          duration: 4000,
        });
      }
    } finally {
      if (loadSeq === catalogLoadSeqRef.current) {
        setCatalogBookLoading(false);
      }
      // Defer until after React commits library pages so auto-load sees
      // hasSelectedLibraryPages and stays disabled.
      setTimeout(() => {
        skipLibraryAutoLoadRef.current = false;
      }, 0);
    }
  };

  /** Lazy-fetch children for a book folder being expanded (skipped if server-backed children already exist). */
  const expandBookTree = async (nodeId: string) => {
    // If this folder has server-backed children, don't refetch.
    // If it only has locally added items, fetch from server.
    const currentChildren = (remixerData.currentBook ?? []).filter(
      (p) => p.parentID === nodeId,
    );
    const hasServerBackedChildren = currentChildren.some(
      (child) => !child.addedItem,
    );
    if (hasServerBackedChildren) {
      return;
    }
    const expandedNode = (remixerData.currentBook ?? []).find(
      (node) => node["@id"] === nodeId,
    );
    const inheritAddedItem = expandedNode?.addedItem === true;

    const resPage = await api.getRemixerPage(
      id,
      nodeId,
      remixerData.libreLibrary || "",
      false,
      true,
      { includeMatter: false, linkTitle: true, full: false },
    );

    updateCurrentBook((existingBook) => {
      const incomingPages: RemixerSubPage[] = (resPage.response ?? []).map(
        (page: RemixerSubPage) => ({
          ...page,
          addedItem: inheritAddedItem,
        }),
      );
      const incomingIds = new Set(incomingPages.map((page) => page["@id"]));
      const updatedExisting = existingBook.map((page) =>
        incomingIds.has(page["@id"])
          ? { ...page, addedItem: inheritAddedItem }
          : page,
      );
      const newPages = incomingPages.filter(
        (incomingPage) =>
          !existingBook.some(
            (existingPage) => existingPage["@id"] === incomingPage["@id"],
          ),
      );
      return [...updatedExisting, ...newPages];
    });
  };

  /** Lazy-fetch children for a library folder on expand (no-op if already loaded). */
  const expandLibraryTree = async (nodeId: string) => {
    if (!remixerData.selectedLibrary) return;
    // If this folder already has loaded children, don't refetch
    if (selectedLibraryPages?.some((p) => p.parentID === nodeId)) {
      return;
    }
    const node = selectedLibraryPages?.find((p) => p["@id"] === nodeId);
    const pagePath =
      node?.title === "Workbench" || node?.["@title"] === "Workbench"
        ? "Workbench"
        : nodeId;
    const resLibrary = await api.getRemixerPage(
      id,
      pagePath,
      remixerData.selectedLibrary,
      false,
      true,
      { includeMatter: false, linkTitle: true, full: false },
    );
    setRemixerData((prev) => ({
      ...prev,
      library: {
        ...(prev.library ?? {}),
        [remixerData.selectedLibrary as Library]: [
          ...(prev.library?.[remixerData.selectedLibrary as Library] ?? []),
          ...(resLibrary.response ?? []),
        ],
      },
    }));
  };

  /** Expand every node in the current book. */
  const expandAllCurrentBook = async () => {
    const { currentBook } = remixerData;
    if (!currentBook) return;
    const ids = currentBook.map((node) => {
      return node["@id"];
    });

    setExpandedNodeIdsBook(new Set(ids));
  };

  /** Collapse every node in the current book. */
  const collapseAllCurrentBook = async () => {
    setExpandedNodeIdsBook(new Set());
  };

  // ==========================================================================
  // Tree edit actions (add / delete / move / rename / duplicate)
  // ==========================================================================

  /** Add a new chapter/page/subpage as a child of the selected node (or the book root). */
  const handleAddBookItem = () => {
    const canNestInSelectedNode = !!uiState.selectedBookNodeId;
    const parentId = canNestInSelectedNode
      ? uiState.selectedBookNodeId
      : remixerData.liberCoverID;
    const newNodeId = `new-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    let title = "New Chapter";
    if (canNestInSelectedNode && parentId !== remixerData.liberCoverID) {
      const depth = computeNodeDepth(
        remixerData.currentBook ?? [],
        uiState.selectedBookNodeId!,
        { stopAtParentId: remixerData.liberCoverID },
      );
      title = getNewNodeTitleForDepth(depth);
    }
    const newNode: RemixerSubPage = {
      "@id": newNodeId,
      "@title": title,
      "@href": "#",
      "@subpages": false,
      article: "article",
      parentID: parentId,
      namespace: "main",
      title,
      "uri.ui": "#",
      addedItem: true,
    };
    const isRoot_item = newNode.parentID === remixerData.liberCoverID;
    if (isRoot_item) {
      updateCurrentBook(
        (existingBookNodes) => {
          const updated = existingBookNodes.map((node) =>
            node["@id"] === parentId ? { ...node, "@subpages": true } : node,
          );
          const backMatterIdx = updated.findIndex(
            (n) =>
              n.parentID === remixerData.liberCoverID && isBackMatterNode(n),
          );
          if (backMatterIdx === -1) {
            return [...updated, newNode];
          }
          const result = [...updated];
          result.splice(backMatterIdx, 0, newNode);
          return result;
        },
        { trackHistory: true },
      );
    } else {
      updateCurrentBook(
        (existingBookNodes) => [
          ...existingBookNodes.map((node) =>
            node["@id"] === parentId ? { ...node, "@subpages": true } : node,
          ),
          newNode,
        ],
        { trackHistory: true },
      );
    }
    // setUiState((prev) => ({ ...prev, selectedBookNodeId: newNodeId }));
    const folderToExpand = uiState.selectedBookNodeId;
    if (folderToExpand) {
      setExpandedNodeIdsBook((prev) => {
        const next = new Set(prev);
        next.add(folderToExpand);
        return next;
      });
    }
  };

  /**
   * Soft-delete a book node and its descendants. Default matter pages
   * (TitlePage, Index, …) and the Front/Back Matter containers first go
   * through a confirmation modal; `confirmed` is set when it is accepted.
   */
  const deleteBookNode = (nodeId: string, confirmed = false) => {
    if (!confirmed && getCoreMatterKind(nodeId) !== null) {
      setPendingCorePageDeleteId(nodeId);
      return;
    }
    updateCurrentBook(
      (existingBookNodes) => applyBookNodeDeletion(existingBookNodes, nodeId),
      { trackHistory: true },
    );
  };

  /** Soft-delete the currently selected book node and its descendants. */
  const handleDeleteSelectedBookNode = () => {
    const selectedNodeId = uiState.selectedBookNodeId;
    if (!selectedNodeId) return;
    deleteBookNode(selectedNodeId);
  };

  /** Restore a book node and its descendants; shared by the toolbar, context menu, and row trash icon. */
  const restoreBookNode = (nodeId: string) => {
    if (isNodeUnderDeletedAncestor(remixerData.currentBook ?? [], nodeId)) {
      addNotification({
        message:
          "Restore the deleted parent chapter first — a page under a deleted ancestor would be deleted again on publish.",
        type: "error",
        duration: 4000,
      });
      return;
    }
    updateCurrentBook(
      (existingBookNodes) => applyBookNodeRestore(existingBookNodes, nodeId),
      { trackHistory: true },
    );
  };

  /** Restore the currently selected book node and its descendants (mirrors handleDeleteSelectedBookNode). */
  const handleRestoreSelectedBookNode = () => {
    const selectedNodeId = uiState.selectedBookNodeId;
    if (!selectedNodeId) return;
    restoreBookNode(selectedNodeId);
  };

  /** Flag the given nodes as moved (used after a drag-and-drop reorder completes). */
  const handleMarkMovedNodes = (nodeIds: string[]) => {
    if (nodeIds.length === 0) return;
    setRemixerData((prev) => {
      const existingBook = prev.currentBook ?? [];
      const movedSet = new Set(nodeIds);
      return {
        ...prev,
        currentBook: normalizeBookState(
          existingBook.map((node) =>
            movedSet.has(node["@id"]) && !node.deletedItem
              ? { ...node, movedItem: true }
              : node,
          ),
        ),
      };
    });
  };

  /** Move a node before/after/inside another via the shared reorder helper. */
  const handleReorderBookNode = ({
    draggedNodeId,
    targetNodeId,
    position,
  }: {
    draggedNodeId: string;
    targetNodeId: string;
    position: DropPosition;
  }) => {
    updateCurrentBook(
      (existingBook) =>
        reorderBookNodes({
          existingBook,
          draggedNodeId,
          targetNodeId,
          position,
        }),
      { trackHistory: true },
    );
  };

  /** Persist edits from the edit panel onto the current book (also toggles `renamedItem`). */
  const handleSaveEdit = (page: RemixerSubPage) => {
    // The edit panel is an imperative modal in the new UI, so close it explicitly.
    // (`editPanelOpen` drives nothing here; it's a leftover from the old declarative UI.)
    closeAllModals();

    const nextOverride = page.formattedPathOverride === true;
    const nextSkipAutoNumber = page.skipAutoNumber === true;
    const nextFormattedPathPrefix = nextOverride
      ? (page.formattedPathPrefix ?? "")
      : undefined;
    // A skipped page carries its own user-typed index (blank = no number).
    const nextFormattedPathIndex = nextOverride
      ? (page.formattedPathIndex ?? "")
      : nextSkipAutoNumber
        ? (page.formattedPathIndex ?? "").trim()
        : undefined;
    const nextFormattedPath = nextOverride
      ? joinPrefixAndIndex(
          nextFormattedPathPrefix ?? "",
          nextFormattedPathIndex ?? "",
        ).trim()
      : undefined;

    const existingNode = (remixerData.currentBook ?? []).find(
      (node) => node["@id"] === page["@id"],
    );
    if (!existingNode) return;

    const isBookRoot = isRemixerBookRoot(
      existingNode,
      remixerData.liberCoverID,
    );

    // Both sides go through the same canonicalizer EditPanel seeds its field
    // with, so a save with no edits compares equal instead of registering as
    // a rename (which the job would replay as a real MindTouch move).
    const previousTitle = toEditableRemixerTitle(
      existingNode.title || existingNode["@title"] || "",
      isBookRoot,
    );
    const nextTitle = toEditableRemixerTitle(
      page.title || page["@title"] || "",
      isBookRoot,
    );
    const titleChanged = previousTitle !== nextTitle;
    const prevOverride = existingNode.formattedPathOverride === true;
    const prevSkipAutoNumber = existingNode.skipAutoNumber === true;
    // Directly reflects user intent (kept, changed, or explicitly cleared) —
    // EditPanel seeds its field from currentPage.overrideUriUiEnding on open,
    // so no fallback merge with the existing value is needed (and would
    // otherwise prevent ever clearing a previously-saved override).
    const nextOverrideUriUiEnding = page.overrideUriUiEnding;
    const prevOverrideUriUiEnding = existingNode.overrideUriUiEnding ?? "";
    const pathChanged =
      prevOverride !== nextOverride ||
      (nextOverride &&
        ((existingNode.formattedPathPrefix ?? "") !==
          (nextFormattedPathPrefix ?? "") ||
          (existingNode.formattedPathIndex ?? "") !==
            (nextFormattedPathIndex ?? "") ||
          (existingNode.formattedPath ?? "").trim() !==
            (nextFormattedPath ?? "").trim())) ||
      prevOverrideUriUiEnding !== (nextOverrideUriUiEnding ?? "") ||
      prevSkipAutoNumber !== nextSkipAutoNumber ||
      (nextSkipAutoNumber &&
        !nextOverride &&
        (existingNode.formattedPathIndex ?? "") !==
          (nextFormattedPathIndex ?? ""));

    // Save with no edits should not mark the node modified or push history.
    if (!titleChanged && !pathChanged) return;

    if (isDefaultMatterItem(page["@id"])) {
      // For default matter items only the path-prefix override can be changed.
      updateCurrentBook(
        (existingBook) =>
          existingBook.map((node) => {
            if (node["@id"] !== page["@id"]) return node;
            const saved = {
              ...node,
              formattedPathOverride: nextOverride,
              formattedPath: nextFormattedPath,
              formattedPathPrefix: nextFormattedPathPrefix,
              formattedPathIndex: nextFormattedPathIndex,
              overrideUriUiEnding: nextOverrideUriUiEnding,
              skipAutoNumber: nextSkipAutoNumber,
            };
            return {
              ...saved,
              renamedItem:
                node.renamedItem ||
                hasFormattedPathChanged(saved) ||
                hasOverrideUriEndingChanged(saved),
            };
          }),
        { trackHistory: true },
      );
      return;
    }

    updateCurrentBook(
      (existingBook) => {
        return existingBook.map((node) => {
          if (node["@id"] !== page["@id"]) return node;
          const saved = {
            ...node,
            ...page,
            title: nextTitle,
            "@title": nextTitle,
            formattedPathOverride: nextOverride,
            formattedPath: nextFormattedPath,
            formattedPathPrefix: nextFormattedPathPrefix,
            formattedPathIndex: nextFormattedPathIndex,
            overrideUriUiEnding: nextOverrideUriUiEnding,
            skipAutoNumber: nextSkipAutoNumber,
          };
          return {
            ...saved,
            renamedItem:
              node.renamedItem ||
              titleChanged ||
              hasFormattedPathChanged(saved) ||
              hasOverrideUriEndingChanged(saved),
          };
        });
      },
      { trackHistory: true },
    );
  };

  /**
   * Insert `newNode` under `parentId`. Above/below lands next to the target,
   * including between default matter pages (the slot numbering follows the
   * default above it). "Inside" a matter root appends to front matter and
   * goes before the defaults in back matter.
   */
  const insertNodeUnderParent = (
    existingBookNodes: RemixerSubPage[],
    newNode: RemixerSubPage,
    parentId: string,
    mode: "above" | "below" | "inside",
    targetNodeId: string,
  ): RemixerSubPage[] => {
    const parent = existingBookNodes.find((n) => n["@id"] === parentId);
    const siblings = existingBookNodes.filter(
      (n) => (n.parentID ?? "-1") === parentId,
    );

    let insertAfterId: string | undefined;
    let insertBeforeId: string | undefined;

    if (mode === "inside" && parent && isMatterRootNode(parent)) {
      if (isBackMatterNode(parent)) {
        insertBeforeId = siblings.find((n) => isDefaultMatterPage(n))?.["@id"];
      }
      if (!insertBeforeId) {
        insertAfterId = siblings[siblings.length - 1]?.["@id"];
      }
    } else {
      const targetIndex = siblings.findIndex((n) => n["@id"] === targetNodeId);
      const insertAfterIndex = mode === "above" ? targetIndex - 1 : targetIndex;
      insertAfterId = siblings[insertAfterIndex]?.["@id"];
      if (!insertAfterId && mode === "above") {
        insertBeforeId = siblings[0]?.["@id"];
      }
    }

    const result: RemixerSubPage[] = [];
    let inserted = false;
    for (const n of existingBookNodes) {
      if (insertBeforeId && n["@id"] === insertBeforeId) {
        result.push(newNode);
        inserted = true;
      }
      result.push(n);
      if (insertAfterId && n["@id"] === insertAfterId) {
        result.push(newNode);
        inserted = true;
      }
    }
    if (!inserted) {
      const firstSiblingIndex = result.findIndex(
        (n) => (n.parentID ?? "-1") === parentId,
      );
      if (firstSiblingIndex >= 0) {
        result.splice(firstSiblingIndex, 0, newNode);
      } else {
        result.push(newNode);
      }
    }
    return result;
  };

  /** Insert a new node above/below `targetNodeId` (as a sibling) or inside it (as a child). */
  const addNodeRelative = (
    targetNodeId: string,
    mode: "above" | "below" | "inside",
  ) => {
    const book = remixerData.currentBook ?? [];
    const nodesById = new Map(book.map((n) => [n["@id"], n]));
    const targetNode = nodesById.get(targetNodeId);
    if (!targetNode) return;

    const newNodeId = `new-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;

    if (mode === "inside") {
      const depth = getContextNodeDepth(targetNodeId);
      const title = getNewNodeTitleForDepth(depth);
      const newNode: RemixerSubPage = {
        "@id": newNodeId,
        "@title": title,
        "@href": "#",
        "@subpages": false,
        article: "article",
        parentID: targetNodeId,
        namespace: "main",
        title,
        "uri.ui": "#",
        addedItem: true,
      };
      updateCurrentBook(
        (existingBookNodes) =>
          insertNodeUnderParent(
            existingBookNodes.map((n) =>
              n["@id"] === targetNodeId ? { ...n, "@subpages": true } : n,
            ),
            newNode,
            targetNodeId,
            "inside",
            targetNodeId,
          ),
        { trackHistory: true },
      );
      setExpandedNodeIdsBook((prev) => {
        const next = new Set(prev);
        next.add(targetNodeId);
        return next;
      });
    } else {
      const parentId = targetNode.parentID ?? "-1";
      const depth = getContextNodeDepth(targetNodeId) - 1;
      const title = getNewNodeTitleForDepth(depth);
      const newNode: RemixerSubPage = {
        "@id": newNodeId,
        "@title": title,
        "@href": "#",
        "@subpages": false,
        article: "article",
        parentID: parentId,
        namespace: "main",
        title,
        "uri.ui": "#",
        addedItem: true,
      };
      updateCurrentBook(
        (existingBookNodes) =>
          insertNodeUnderParent(
            existingBookNodes,
            newNode,
            parentId,
            mode,
            targetNodeId,
          ),
        { trackHistory: true },
      );
    }
    setUiState((prev) => ({ ...prev, selectedBookNodeId: newNodeId }));
  };

  /** Dispatch a context-menu action (add above/to/below, delete, modify, duplicate). */
  const handleContextMenuAction = (
    action:
      | "add-above"
      | "add-to"
      | "add-below"
      | "delete"
      | "restore"
      | "modify"
      | "duplicate",
  ) => {
    if (!contextMenu) return;
    const { nodeId } = contextMenu;
    setContextMenu(null);

    if (action === "modify") {
      setUiState((prev) => ({ ...prev, selectedBookNodeId: nodeId }));
      openEditPanelForSelectedBookNode(nodeId);
    } else if (action === "delete") {
      deleteBookNode(nodeId);
    } else if (action === "restore") {
      restoreBookNode(nodeId);
    } else if (action === "add-above") {
      addNodeRelative(nodeId, "above");
    } else if (action === "add-below") {
      addNodeRelative(nodeId, "below");
    } else if (action === "add-to") {
      addNodeRelative(nodeId, "inside");
    } else if (action === "duplicate") {
      const book = remixerData.currentBook ?? [];
      const original = book.find((n) => n["@id"] === nodeId);
      if (!original) return;
      const newNodeId = `${nodeId}-dup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const resolvedSourceID = original.sourceID || original["@id"];
      const duplicate: RemixerSubPage = {
        ...original,
        "@id": newNodeId,
        ...(resolvedSourceID && !resolvedSourceID.startsWith("new-")
          ? { sourceID: resolvedSourceID }
          : {}),
        addedItem: true,
      };
      updateCurrentBook(
        (existingBookNodes) => {
          const result: RemixerSubPage[] = [];
          for (const n of existingBookNodes) {
            result.push(n);
            if (n["@id"] === nodeId) {
              result.push(duplicate);
            }
          }
          return result;
        },
        { trackHistory: true },
      );
      setUiState((prev) => ({ ...prev, selectedBookNodeId: newNodeId }));
    }
  };

  const openEditPanelForSelectedBookNode = (nodeId?: string) => {
    if (!remixerData.library) return;
    // Resolve the target node from the passed id (fresh) rather than relying on
    // `uiState.selectedBookNodeId`, which may not have committed yet when this is
    // called right after a `setUiState` (e.g. the double-click handler). Reading
    // state here would snapshot the previous selection into the modal element.
    const targetId = nodeId ?? uiState.selectedBookNodeId;
    const targetNode = targetId
      ? remixerData.currentBook?.find((node) => node["@id"] === targetId)
      : undefined;
    openModal(
      <EditPanel
        open={true}
        onClose={closeAllModals}
        formattedPathPartsDefault={selectedBookDefaultFormattedPathParts(
          targetId,
        )}
        currentPage={targetNode}
        handleSave={handleSaveEdit}
        library={remixerData.libreLibrary as Library}
        coverPageId={
          remixerData.liberCoverID ??
          remixerData.currentBook?.[0]?.["@id"] ??
          ""
        }
        isMatterPage={
          isDefaultMatterItem(targetId) ||
          (targetNode ? isMatterRootNode(targetNode) : false)
        }
      />,
    );
  };

  /**
   * Persisted-closure guard (see `handleLoadSourceRef`): the F2 key handler is
   * registered in an effect keyed only on the selection, so a directly-captured
   * opener could reference a stale `currentBook`. Route through this ref so the
   * handler always invokes the latest closure.
   */
  const openEditPanelRef = useRef(openEditPanelForSelectedBookNode);
  openEditPanelRef.current = openEditPanelForSelectedBookNode;

  // ==========================================================================
  // Library → Book import
  // ==========================================================================

  /**
   * Import a library node into the current book.
   *
   * Behavior:
   * - Blocks imports from restricted shelves.
   * - For catalog-registered books, opens the pick-pages modal (unless `bypassPrompt`).
   * - Otherwise loads the subtree (or uses a preloaded one) and delegates to
   *   the pure reducer `computeLibraryImportInsertion`.
   */
  const importLibraryNodeToBook = async (
    {
      sourceTreeId,
      targetTreeId,
      node,
      targetNodeId,
      position,
      targetParentId,
    }: {
      sourceTreeId: "library" | "book";
      targetTreeId: "library" | "book";
      node: RemixerSubPage;
      targetNodeId: string;
      position: DropPosition;
      targetParentId: string;
    },
    options: {
      extractContent?: boolean;
      bypassPrompt?: boolean;
      subtreeNodes?: RemixerSubPage[];
      selectedSourceIds?: Set<string>;
    } = {},
  ) => {
    if (sourceTreeId !== "library" || targetTreeId !== "book") return;
    if (!remixerData.selectedLibrary) return;
    if (isRestrictedShelfNode(node["@id"])) {
      addNotification({
        message:
          "Import blocked: Bookshelves and Campus Bookshelves (and their immediate children) cannot be moved to Current Book.",
        type: "info",
        duration: 3500,
      });
      return;
    }

    if (!options.bypassPrompt && isBookLevelLibraryNode(node["@id"])) {
      setPendingBookImport({
        node,
        targetNodeId,
        position,
        targetParentId,
      });
      return;
    }

    setIsImportingFromLibrary(true);
    let subtreeNodes: RemixerSubPage[] = [];
    try {
      if (options.subtreeNodes && options.subtreeNodes.length > 0) {
        subtreeNodes = options.subtreeNodes;
      } else {
        subtreeNodes = await loadLibrarySubtree(
          id,
          node,
          remixerData.selectedLibrary,
        );
      }
    } catch (error) {
      setIsImportingFromLibrary(false);
      addNotification({
        message:
          error instanceof Error
            ? error.message
            : "Failed to load library content.",
        type: "error",
        duration: 3000,
      });
      return;
    }

    const originalRootId = node["@id"];

    if (options.extractContent && options.selectedSourceIds) {
      const descendantIds = new Set(
        subtreeNodes
          .filter((sn) => sn["@id"] !== originalRootId)
          .map((sn) => sn["@id"]),
      );
      let picked = 0;
      options.selectedSourceIds.forEach((sid) => {
        if (sid !== originalRootId && descendantIds.has(sid)) picked += 1;
      });
      if (picked === 0) {
        setIsImportingFromLibrary(false);
        addNotification({
          message: "Select at least one page to import.",
          type: "info",
          duration: 3000,
        });
        return;
      }
    }

    updateCurrentBook(
      (existingBookNodes) =>
        computeLibraryImportInsertion({
          existingBookNodes,
          subtreeNodes,
          originalRootId,
          targetNodeId,
          position,
          targetParentId,
          extractContent: options.extractContent === true,
          selectedSourceIds: options.selectedSourceIds,
        }),
      { trackHistory: true },
    );
    setIsImportingFromLibrary(false);
  };

  /** Import by id — looks the node up in the selected library and forwards to `importLibraryNodeToBook`. */
  const importLibraryNodeToBookById = async ({
    nodeId,
    targetTreeId,
    targetNodeId,
    position,
    targetParentId,
  }: {
    nodeId: string;
    targetTreeId: "library" | "book";
    targetNodeId: string;
    position: DropPosition;
    targetParentId: string;
  }) => {
    if (targetTreeId !== "book") return;
    const node = (selectedLibraryPages ?? []).find(
      (item) => item["@id"] === nodeId,
    );
    if (!node) return;
    if (isRestrictedShelfNode(nodeId)) {
      addNotification({
        message:
          "Import blocked: Bookshelves and Campus Bookshelves (and their immediate children) cannot be moved to Current Book.",
        type: "info",
        duration: 3500,
      });
      return;
    }
    await importLibraryNodeToBook({
      sourceTreeId: "library",
      targetTreeId,
      node,
      targetNodeId,
      position,
      targetParentId,
    });
  };

  /** Confirm the pending book-import modal: extract only the user-selected pages. */
  const resolvePendingBookImport = async () => {
    if (!pendingBookImport) return;
    const pending = pendingBookImport;
    const subtree = bookImportSubtree;
    const selected = bookImportSelectedIds;
    if (!subtree || subtree.length === 0) {
      addNotification({
        message: "Still loading pages; try again in a moment.",
        type: "info",
        duration: 3000,
      });
      return;
    }
    if (selected.size === 0) {
      addNotification({
        message: "Select at least one page to import.",
        type: "info",
        duration: 3000,
      });
      return;
    }

    setPendingBookImport(null);
    await importLibraryNodeToBook(
      {
        sourceTreeId: "library",
        targetTreeId: "book",
        node: pending.node,
        targetNodeId: pending.targetNodeId,
        position: pending.position,
        targetParentId: pending.targetParentId,
      },
      {
        extractContent: true,
        bypassPrompt: true,
        subtreeNodes: subtree,
        selectedSourceIds: selected,
      },
    );
  };

  const handleOpenCatalogModal = () => {
    openModal(
      <CatalogList
        open={true}
        onClose={closeAllModals}
        dimmer="blurring"
        catalogBook={remixerData.catalogBook}
        loadSelectedBook={(bookID, library) => {
          loadSelectedBook(bookID, library);
          closeAllModals();
        }}
        loading={skipLibraryAutoLoadRef.current}
      />,
    );
  };

  // ==========================================================================
  // Persistence / recovery
  // ==========================================================================

  /** Load the book from a recovery source: local draft, server, server draft, or a fresh reload. */
  const handleLoadSource = async (
    source: "local" | "server" | "serverDraft" | "fresh",
    options?: { preserveConfigs?: boolean },
  ) => {
    setLoadingRecovery(true);
    try {
      if (source === "local") {
        const draft = getLocalDraft(id);
        if (!draft) return;
        const rebased = await rebaseDraftOnLiveToc(
          draft.currentBook,
          remixerData.liberCoverID,
          remixerData.libreLibrary,
          draft.pathLevelFormats,
        );
        applyDraftSettings(draft);
        setRemixerData((prev) => ({
          ...prev,
          currentBook: normalizeBookState(rebased.book),
        }));
        announceTocRebase(rebased.report);
      } else if (source === "serverDraft" || source === "server") {
        // Always fetch fresh: the saved state and the live book can both have
        // changed since the page opened (e.g. pages moved in the library while
        // this tab was open), so a snapshot from page load would be stale.
        try {
          const savedState = await api.getRemixerProjectState(id);
          const savedBook = (savedState.currentBook ?? []) as RemixerSubPage[];
          if (Array.isArray(savedBook) && savedBook.length > 0) {
            const rebased = await rebaseDraftOnLiveToc(
              savedBook,
              remixerData.liberCoverID,
              remixerData.libreLibrary,
              savedState.pathLevelFormats,
            );
            applyDraftSettings(savedState);
            serverStateRef.current = {
              book: rebased.book,
              settings: savedState,
            };
            setRemixerData((prev) => ({
              ...prev,
              currentBook: normalizeBookState(rebased.book),
            }));
            // Pages the server already dropped as gone live belong in the
            // same summary as the ones the client reconcile removed.
            const serverUntracked = Array.isArray(savedState.untracked)
              ? (savedState.untracked as RemixerSubPage[])
              : [];
            const report = rebased.report ?? {
              adopted: [],
              insertedFromToc: [],
              relocated: [],
              untracked: [],
            };
            announceTocRebase({
              ...report,
              untracked: [...serverUntracked, ...report.untracked],
            });
          }
        } catch {
          addNotification({
            message: "Failed to load server draft.",
            type: "error",
            duration: 3000,
          });
        }
      } else {
        // Capture draft settings before clear — page-load recovery has not applied
        // them to uiState yet, and preserveConfigs needs them.
        const localBeforeClear = getLocalDraft(id);
        clearLocalDraft(id);
        const preserveConfigs = options?.preserveConfigs !== false;
        const fullBook = await loadEntireBook(
          id,
          remixerData.liberCoverID!,
          remixerData.libreLibrary!,
          preserveConfigs,
        );

        // On first-load recovery, uiState still has init defaults — formats live on
        // the local/server draft until the user picks a source. Prefer those.
        let preservedSettings: {
          autoNumbering?: boolean;
          copyModeState?: string;
          pathLevelFormats?: unknown;
        } | null = null;
        if (preserveConfigs) {
          const uiHasFormats = (uiState.pathLevelFormats?.length ?? 0) > 0;
          if (uiHasFormats) {
            preservedSettings = {
              autoNumbering: remixerData.autoNumbering,
              copyModeState: uiState.copyModeState,
              pathLevelFormats: uiState.pathLevelFormats,
            };
          } else {
            preservedSettings =
              serverStateRef.current?.settings ??
              (localBeforeClear
                ? {
                    autoNumbering: localBeforeClear.autoNumbering,
                    copyModeState: localBeforeClear.copyModeState,
                    pathLevelFormats: localBeforeClear.pathLevelFormats,
                  }
                : null);
          }
        }

        if (preserveConfigs && preservedSettings) {
          applyDraftSettings(preservedSettings);
        } else if (!preserveConfigs) {
          setUiState((prev) => ({
            ...prev,
            pathLevelFormats: [],
            copyModeState: copyModeStates[0].value,
          }));
        }

        const pathLevelFormats = preserveConfigs
          ? sanitizePathLevelFormats(
              (preservedSettings?.pathLevelFormats ??
                uiState.pathLevelFormats) as PathLevelFormat[] | undefined,
            )
          : [];
        const autoNumbering = preserveConfigs
          ? (preservedSettings?.autoNumbering ??
            remixerData.autoNumbering ??
            true)
          : true;

        setRemixerData((prev) => ({
          ...prev,
          autoNumbering,
          currentBook: normalizeBookState(fullBook, {
            initializeOriginalPathNumber: true,
            pathLevelFormats,
            autoNumbering,
          }),
        }));
      }
      setUndoStack([]);
      setRedoStack([]);
    } finally {
      setLoadingRecovery(false);
    }
  };

  /**
   * Persisted modal elements (via `openModal`) freeze the closure captured when
   * they were created, so a stored `<RecoveryModal>` would call a stale
   * `handleLoadSource` (bound to `remixerDataInit`, before the project loads).
   * Route through this ref so the modal always invokes the latest closure.
   */
  /**
   * Re-bases the book currently in the editor on the live book, keeping every
   * edit up to now. Used when a publish can't go ahead as-is: the live book
   * changed since load (409), or a failed job already applied part of it.
   * Reloading a saved draft instead would lose edits — the server draft is
   * only written by a successful publish request, and the browser draft lags
   * the editor by the autosave debounce.
   *
   * Undo/redo are cleared: their snapshots carry the old structure, and
   * undoing into one would publish it past the refreshed fingerprint.
   *
   * @returns false when the live book couldn't be read (the user was told).
   */
  const rebaseCurrentBookOnLiveToc = async (): Promise<boolean> => {
    const book = remixerData.currentBook ?? [];
    if (book.length === 0) return false;
    const rebased = await rebaseDraftOnLiveToc(
      book,
      remixerData.liberCoverID,
      remixerData.libreLibrary,
      uiState.pathLevelFormats,
    );
    if (!rebased.report) return false;
    setRemixerData((prev) => ({
      ...prev,
      currentBook: normalizeBookState(rebased.book),
    }));
    setUndoStack([]);
    setRedoStack([]);
    announceTocRebase(rebased.report);
    return true;
  };
  const rebaseCurrentBookOnLiveTocRef = useRef(rebaseCurrentBookOnLiveToc);
  rebaseCurrentBookOnLiveTocRef.current = rebaseCurrentBookOnLiveToc;

  const handleLoadSourceRef = useRef(handleLoadSource);
  handleLoadSourceRef.current = handleLoadSource;
  const startOverFromRecoveryRef = useRef<() => void>(() => {});

  /** Gather the set of available recovery sources (local/server) and open the recovery modal. */
  const openRecoveryModal = async () => {
    const localDraft = getLocalDraft(id);

    if (!serverStateRef.current) {
      try {
        const savedState = await api.getRemixerProjectState(id);
        const savedBook = (savedState.currentBook ?? []) as RemixerSubPage[];
        if (Array.isArray(savedBook) && savedBook.length > 0) {
          serverStateRef.current = {
            book: savedBook,
            settings: {
              autoNumbering: savedState.autoNumbering,
              copyModeState: savedState.copyModeState,
              pathLevelFormats: savedState.pathLevelFormats,
              updatedAt: savedState.updatedAt,
              updatedBy: savedState.updatedBy,
              publishedAt: savedState.publishedAt,
            },
          };
        }
      } catch {
        // Server unreachable — leave serverStateRef as null
      }
    }

    openModal(
      <RecoveryModal
        open={true}
        loading={loadingRecovery || isStartOverPending}
        dismissible={true}
        availableSources={{
          hasLocal: !!localDraft,
          hasServer: !!serverStateRef.current,
          hasServerDraft: !!serverStateRef.current,
          localTimestamp: localDraft?.savedAt,
          serverUpdatedAt: serverStateRef.current?.settings.updatedAt,
          serverUpdatedBy: serverStateRef.current?.settings.updatedBy,
          publishedAt: serverStateRef.current?.settings.publishedAt,
        }}
        onLoadSource={(source, options) => {
          handleLoadSourceRef.current(source, options);
          closeAllModals();
        }}
        onStartOver={() => startOverFromRecoveryRef.current()}
        onClose={closeAllModals}
      />,
    );
  };

  /** Persist the current book + settings to the server and clear any local draft. */
  const saveDraftMutation = useMutation({
    mutationFn: async (data: {
      book: RemixerSubPage[];
      settings: {
        autoNumbering?: boolean;
        copyModeState?: string;
        pathLevelFormats?: PathLevelFormat[];
      };
    }) => {
      const response = await api.saveRemixerProjectState(
        id,
        data.book,
        data.settings,
      );
      if (response.err)
        throw new Error(response.errMsg ?? "Failed to save draft");
      return response;
    },
    onSuccess: (_, variables) => {
      clearLocalDraft(id);
      serverStateRef.current = {
        book: variables.book,
        settings: variables.settings,
      };
      addNotification({
        message: "Draft saved successfully.",
        type: "success",
        duration: 3000,
      });
    },
    onError: (error) => {
      addNotification({
        message:
          error instanceof Error ? error.message : "Failed to save draft",
        type: "error",
        duration: 3000,
      });
    },
  });

  const handleSaveDraft = () => {
    if (!id) return;
    saveDraftMutation.mutate({
      book: remixerData.currentBook ?? [],
      settings: {
        autoNumbering: remixerData.autoNumbering,
        copyModeState: uiState.copyModeState,
        pathLevelFormats: uiState.pathLevelFormats,
      },
    });
  };

  /** Discard local/server drafts and reload the book from source. Resets undo/redo and UI panels. */
  const { mutate: startOverMutation, isPending: isStartOverPending } =
    useMutation({
      mutationFn: async () => {
        clearLocalDraft(id);
        serverStateRef.current = null;
        await api.deleteRemixerProjectState(id);
        const res = await api.getRemixerProject(id);
        const fullBook = await loadEntireBook(
          id,
          res.project.libreCoverID,
          res.project.libreLibrary,
          false,
        );
        return { res, fullBook };
      },
      onSuccess: ({ res, fullBook }) => {
        setUndoStack([]);
        setRedoStack([]);
        setUiState((prev) => ({
          ...prev,
          selectedBookNodeId: undefined,
          editPanelOpen: false,
          pathLevelFormats: [],
          copyModeState: copyModeStates[0].value,
        }));
        setRemixerData((prev) => ({
          ...prev,
          projectID: res.project.projectID,
          title: res.project.title,
          liberCoverID: res.project.libreCoverID,
          libreLibrary: res.project.libreLibrary,
          selectedLibrary: isLibrary(res.project.libreLibrary)
            ? res.project.libreLibrary
            : undefined,
          autoNumbering: true,
          currentBook: normalizeBookState(fullBook, {
            initializeOriginalPathNumber: true,
            pathLevelFormats: [],
            autoNumbering: true,
          }),
        }));
      },
      onError: (error) => {
        addNotification({
          message:
            error instanceof Error ? error.message : "Failed to start over.",
          type: "error",
          duration: 4000,
        });
      },
    });

  startOverFromRecoveryRef.current = () => {
    startOverMutation();
    closeAllModals();
  };

  const handleStartOverWithConfirmation = () => {
    openModal(
      <StartOverModal
        open={true}
        loading={loadingRecovery || isStartOverPending}
        onReloadPreservingSettings={() => {
          handleLoadSourceRef.current("fresh", { preserveConfigs: true });
          closeAllModals();
        }}
        onStartOver={() => startOverFromRecoveryRef.current()}
        onClose={closeAllModals}
      />,
    );
  };

  const openAutoNumberingModal = () => {
    openModal(
      <PathNameFormat
        open={true}
        dimmer="blurring"
        onClose={closeAllModals}
        depth={highestPathLevel()}
        pathLevelFormats={uiState.pathLevelFormats ?? []}
        setPathLevelFormats={(pathLevelFormats) =>
          setUiState((prev) => ({ ...prev, pathLevelFormats }))
        }
        autoNumbering={remixerData.autoNumbering ?? true}
        onAutoNumberingChange={(checked) => {
          setRemixerData((prev) => ({
            ...prev,
            autoNumbering: checked,
          }));
        }}
      />,
    );
  };

  // ==========================================================================
  // Create Matter
  // ==========================================================================
  const openCreateMatterModal = async () => {
    if (!id) return;
    openModal(
      <CreateMatterModal
        open={true}
        onClose={closeAllModals}
        onSuccess={() => {
          startOverMutation(); // Reset all state and reload the book to reflect the new matter.
          closeAllModals();
        }}
        projectId={id}
      />,
    );
  };

  // ==========================================================================
  // Publish
  // ==========================================================================

  /** Kick off a publish job on the server and start polling for status. */
  const publishMutation = useMutation({
    mutationFn: async (data: {
      book: RemixerSubPage[];
      settings: {
        autoNumbering?: boolean;
        copyModeState?: string;
        pathLevelFormats?: PathLevelFormat[];
        importGlossaryTerms?: boolean;
        importReferences?: boolean;
        liveBookFingerprint?: string;
      };
    }) => {
      const response = await api.publishRemixerProject(
        id,
        data.book,
        data.settings,
      );
      if (response.err) throw new Error(response.errMsg ?? "Failed to publish");
      return response;
    },
    onSuccess: () => {
      setPublishPolling(true);
    },
    onError: (error) => {
      setPublishStatus("error");
      const status = (error as { response?: { status?: number } })?.response
        ?.status;
      if (status === 409) {
        // Nothing was saved or published. Bring the editor's book up to date
        // in place rather than sending the user to a saved draft, which
        // would be missing their latest edits.
        void rebaseCurrentBookOnLiveTocRef.current().then((rebased) => {
          addNotification({
            message: rebased
              ? "The book was changed in the library after you loaded it, so nothing was published. Your edits are kept and now include those library changes — review the book, then publish again."
              : "The book was changed in the library after you loaded it, so nothing was published. Reload the page and choose Browser Draft to pick up those changes without losing your edits, then publish again.",
            type: "error",
            duration: 12000,
          });
        });
        return;
      }
      addNotification({
        message: error instanceof Error ? error.message : "Failed to publish",
        type: "error",
        duration: 3000,
      });
    },
  });

  /**
   * True when the book contains at least one page copied in from a library
   * (as opposed to a brand-new blank page, whose local id still starts with
   * `new-`) — mirrors the server's own "imported" classification in
   * `getPageStatus` so the glossary prompt only fires when there is source
   * content to actually carry terms over from.
   */
  const hasImportedLibraryPages = (remixerData.currentBook ?? []).some(
    (page) =>
      page.addedItem === true &&
      !page.deletedItem &&
      !page["@id"].startsWith("new-"),
  );

  const startPublish = ({
    importGlossaryTerms,
    importReferences,
  }: PublishImportOptions) => {
    if (!id) return;
    setPublishStatus("pending");
    setPublishMessages(["Publish request accepted. Creating backend job..."]);
    setPublishSkippedPages(0);
    publishMutation.mutate({
      book: remixerData.currentBook ?? [],
      settings: {
        autoNumbering: remixerData.autoNumbering,
        copyModeState: uiState.copyModeState,
        pathLevelFormats: uiState.pathLevelFormats,
        importGlossaryTerms,
        importReferences,
        liveBookFingerprint: liveBookFingerprintRef.current ?? undefined,
      },
    });
  };

  const handlePublish = () => {
    if (!id) return;
    if (hasImportedLibraryPages) {
      openModal(
        <PublishImportOptionsModal
          onCancel={closeAllModals}
          onPublish={(options) => {
            closeAllModals();
            startPublish(options);
          }}
        />,
      );
      return;
    }
    startPublish({ importGlossaryTerms: false, importReferences: false });
  };

  // Rendered inline in the tree (see below) rather than pushed through
  // `openModal`, which snapshots a static element and would freeze the panel's
  // `publishStatus`/`publishMessages` at their open-time values — the polling
  // updates would never reach it. Inline rendering keeps its props live.
  const openPublishModal = () => {
    // Clear a previous run's terminal state so Save starts enabled again;
    // never clear mid-flight (pending/running), e.g. the on-load resume-polling call.
    if (publishStatus === "success" || publishStatus === "error") {
      setPublishStatus("idle");
      setPublishMessages([]);
      setPublishSkippedPages(0);
    }
    setPublishPanelOpen(true);
  };

  // ==========================================================================
  // Stable <TreeDnd> prop identities
  // ==========================================================================
  // TreeDnd is memoized; these give it referentially-stable callbacks so
  // unrelated re-renders (publish polling, context menu, media-query flips)
  // don't rebuild the tree. The drag/import/expand handlers close over
  // frequently-changing state, so we route them through refs (the same pattern
  // as openEditPanelRef / handleLoadSourceRef) rather than depend on that state.
  const expandBookTreeRef = useRef(expandBookTree);
  expandBookTreeRef.current = expandBookTree;
  const expandLibraryTreeRef = useRef(expandLibraryTree);
  expandLibraryTreeRef.current = expandLibraryTree;
  const importLibraryNodeToBookRef = useRef(importLibraryNodeToBook);
  importLibraryNodeToBookRef.current = importLibraryNodeToBook;
  const importLibraryNodeToBookByIdRef = useRef(importLibraryNodeToBookById);
  importLibraryNodeToBookByIdRef.current = importLibraryNodeToBookById;
  const handleReorderBookNodeRef = useRef(handleReorderBookNode);
  handleReorderBookNodeRef.current = handleReorderBookNode;
  const handleMarkMovedNodesRef = useRef(handleMarkMovedNodes);
  handleMarkMovedNodesRef.current = handleMarkMovedNodes;
  const restoreBookNodeRef = useRef(restoreBookNode);
  restoreBookNodeRef.current = restoreBookNode;

  const handleBookExpand = useCallback(
    (nodeId: string) => expandBookTreeRef.current(nodeId),
    [],
  );
  const handleLibraryExpand = useCallback(
    (nodeId: string) => expandLibraryTreeRef.current(nodeId),
    [],
  );
  const handleImportNode = useCallback(
    (params: Parameters<typeof importLibraryNodeToBook>[0]) =>
      importLibraryNodeToBookRef.current(params),
    [],
  );
  const handleImportNodeById = useCallback(
    (params: Parameters<typeof importLibraryNodeToBookById>[0]) =>
      importLibraryNodeToBookByIdRef.current(params),
    [],
  );
  const handleReorderNode = useCallback(
    (params: Parameters<typeof handleReorderBookNode>[0]) =>
      handleReorderBookNodeRef.current(params),
    [],
  );
  const handleMarkMoved = useCallback(
    (nodeIds: string[]) => handleMarkMovedNodesRef.current(nodeIds),
    [],
  );
  const handleSelectBookNode = useCallback(
    (nodeId?: string) =>
      setUiState((prev) => ({ ...prev, selectedBookNodeId: nodeId })),
    [],
  );
  const handleNodeDoubleClick = useCallback((nodeId: string) => {
    setUiState((prev) => ({ ...prev, selectedBookNodeId: nodeId }));
    openEditPanelRef.current(nodeId);
  }, []);
  const handleNodeContextMenu = useCallback(
    (nodeId: string, event: React.MouseEvent) => {
      setUiState((prev) => ({ ...prev, selectedBookNodeId: nodeId }));
      setContextMenu({ nodeId, x: event.clientX, y: event.clientY });
    },
    [],
  );
  /** Keyboard route to the context menu: a row's "Actions for …" button. */
  const handleNodeActions = useCallback(
    (nodeId: string, trigger: HTMLElement) => {
      const rect = trigger.getBoundingClientRect();
      setUiState((prev) => ({ ...prev, selectedBookNodeId: nodeId }));
      setContextMenu({
        nodeId,
        x: rect.left,
        y: rect.bottom + 4,
        returnFocusTo: trigger,
      });
    },
    [],
  );
  const handleRestoreNode = useCallback(
    (nodeId: string) => restoreBookNodeRef.current(nodeId),
    [],
  );

  // ==========================================================================
  // Effects
  // ==========================================================================

  // Load pages for the pending book-import modal whenever a new pending import appears.
  const bookImportSubtreeQuery = useQuery({
    queryKey: [
      "remixer-book-import-subtree",
      id,
      remixerData.selectedLibrary,
      pendingBookImport?.node["@id"],
      pendingBookImport?.targetNodeId,
    ],
    enabled: !!pendingBookImport && !!id && !!remixerData.selectedLibrary,
    queryFn: async () => {
      const subtree = await loadLibrarySubtree(
        id,
        pendingBookImport!.node,
        remixerData.selectedLibrary as Library,
      );
      return { rootId: pendingBookImport!.node["@id"], subtree };
    },
    onSuccess: ({ rootId, subtree }) => {
      setBookImportSubtree(subtree);
      const defaultSelectable = subtree
        .filter(
          (n) =>
            n["@id"] !== rootId && !isMatterBranchNodePure(n["@id"], subtree),
        )
        .map((n) => n["@id"]);
      setBookImportSelectedIds(new Set(defaultSelectable));
      const expanded = new Set<string>();
      subtree.forEach((n) => {
        if (n["@subpages"] && n["@id"] !== rootId) expanded.add(n["@id"]);
      });
      setBookImportExpandedIds(expanded);
    },
    onError: (error) => {
      addNotification({
        message:
          error instanceof Error ? error.message : "Failed to load book pages.",
        type: "error",
        duration: 4000,
      });
      setPendingBookImport(null);
    },
  });

  // Reset the modal state when the pending import is cleared.
  useEffect(() => {
    if (pendingBookImport) return;
    setBookImportSubtree(null);
    setBookImportSelectedIds(new Set());
    setBookImportExpandedIds(new Set());
  }, [pendingBookImport]);

  useEffect(() => {
    setBookImportSubtreeLoading(bookImportSubtreeQuery.isFetching);
  }, [bookImportSubtreeQuery.isFetching]);

  // Initial load: project metadata, catalog, and existing book state (with recovery prompt).
  useEffect(() => {
    const getRemixerProject = async () => {
      // get the authen browser details

      setRemixerData((prev) => ({
        ...prev,
        libraries: libraries,
      }));
      // get the project details
      const res = await api.getRemixerProject(id);
      setRemixerData((prev) => ({
        ...prev,
        projectID: res.project.projectID,
        title: res.project.title,
        liberCoverID: res.project.libreCoverID,
        libreLibrary: res.project.libreLibrary,
        selectedLibrary: isLibrary(res.project.libreLibrary)
          ? res.project.libreLibrary
          : undefined,
      }));

      // Resume polling if a job is already in progress
      try {
        const jobStatusRes = await api.getRemixerPublishJobStatus(id);
        const existingJob = jobStatusRes.job;
        failedRunCreatedPagesRef.current =
          existingJob?.status === "error" ? (existingJob.createdPages ?? []) : [];
        if (
          existingJob &&
          (existingJob.status === "pending" || existingJob.status === "running")
        ) {
          setPublishStatus(existingJob.status);
          setPublishMessages(existingJob.messages ?? []);
          setPublishSkippedPages(existingJob.skippedPages ?? 0);
          setPublishPolling(true);
          openPublishModal();
        }
      } catch {
        // Non-critical; ignore errors checking job status on load
      }

      const localDraft = getLocalDraft(id);

      let serverBook: RemixerSubPage[] | null = null;
      let serverSettings: {
        autoNumbering?: boolean;
        copyModeState?: string;
        pathLevelFormats?: unknown;
        updatedAt?: string | Date;
        updatedBy?: string;
        publishedAt?: Date | string;
      } | null = null;

      // Describes the server state, so it is only worth reporting once we know
      // the user is actually keeping the server state (see `announceUntracked`).
      let untrackedNotice: UntrackedNotice | null = null;
      let tocRebaseReport: DraftTocReconcileReport | null = null;

      try {
        const savedState = await api.getRemixerProjectState(id);
        const savedBook = (savedState.currentBook ?? []) as RemixerSubPage[];
        if (Array.isArray(savedBook) && savedBook.length > 0) {
          const rebased = await rebaseDraftOnLiveToc(
            savedBook,
            res.project.libreCoverID,
            res.project.libreLibrary,
            savedState.pathLevelFormats,
          );
          serverBook = rebased.book;
          tocRebaseReport = rebased.report;
          serverSettings = {
            autoNumbering: savedState.autoNumbering,
            copyModeState: savedState.copyModeState,
            pathLevelFormats: savedState.pathLevelFormats,
            updatedAt: savedState?.updatedAt,
            updatedBy: savedState?.updatedBy,
            publishedAt: savedState?.publishedAt,
          };
          serverStateRef.current = {
            book: serverBook,
            settings: serverSettings,
          };
        }
        const untracked = Array.isArray(savedState.untracked)
          ? (savedState.untracked as RemixerSubPage[])
          : [];
        const reparented = Array.isArray(savedState.reparented)
          ? (savedState.reparented as RemixerSubPage[])
          : [];
        if (untracked.length > 0) {
          untrackedNotice = { untracked, reparented };
        }
      } catch (error) {
        console.error("Failed to load remixer saved state", error);
      }

      /**
       * One summary rather than a toast per page: a deleted chapter can strip
       * dozens of pages at once, and the notifications provider stacks every
       * call. Uses `error` and a long duration because this reports content
       * silently disappearing from the user's book.
       */
      const announceUntracked = () => {
        if (!untrackedNotice) return;
        if (!shouldAnnounceUntracked(id, untrackedNotice)) return;
        const { untracked, reparented } = untrackedNotice;
        const subject =
          untracked.length === 1
            ? `"${untracked[0]["@title"]}" is no longer in this book and was removed from your draft`
            : `${untracked.length} pages are no longer in this book and were removed from your draft`;
        const orphans =
          reparented.length > 0
            ? ` ${reparented.length} imported page${
                reparented.length === 1 ? " was" : "s were"
              } moved to the top level as a result.`
            : "";
        addNotification({
          message: `${subject}.${orphans}`,
          type: "error",
          duration: 10000,
        });
      };

      /** Everything worth telling the user once they keep the server state. */
      const announceServerDraftNotes = () => {
        announceTocRebase(tocRebaseReport);
        announceUntracked();
      };

      if (localDraft && serverBook) {
        openModal(
          <RecoveryModal
            open={true}
            loading={loadingRecovery || isStartOverPending}
            dismissible={false}
            availableSources={{
              hasLocal: !!localDraft,
              hasServer: !!serverBook,
              hasServerDraft: !!serverBook,
              localTimestamp: localDraft?.savedAt,
              serverUpdatedAt: serverSettings?.updatedAt,
              serverUpdatedBy: serverSettings?.updatedBy,
              publishedAt: serverSettings?.publishedAt,
            }}
            onLoadSource={(source, options) => {
              // Server-draft loads refetch and announce their own reconcile
              // summary (including pages the server dropped as gone live).
              handleLoadSourceRef.current(source, options);
              closeAllModals();
            }}
            onStartOver={() => startOverFromRecoveryRef.current()}
            onClose={closeAllModals}
          />,
        );
        return;
      }

      if (localDraft) {
        const rebased = await rebaseDraftOnLiveToc(
          localDraft.currentBook,
          res.project.libreCoverID,
          res.project.libreLibrary,
          localDraft.pathLevelFormats,
        );
        applyDraftSettings(localDraft);
        setRemixerData((prev) => ({
          ...prev,
          currentBook: normalizeBookState(rebased.book),
        }));
        announceTocRebase(rebased.report);
        return;
      }

      if (serverBook && serverSettings) {
        applyDraftSettings(serverSettings);
        setRemixerData((prev) => ({
          ...prev,
          currentBook: normalizeBookState(serverBook!),
        }));
        announceServerDraftNotes();
        return;
      }

      // Nothing usable was saved. If that is because reconciliation emptied the
      // book, say so before silently reloading it from the library — otherwise
      // the whole draft disappearing looks like it was never saved.
      announceServerDraftNotes();

      const fullBook = await loadEntireBook(
        id,
        res.project.libreCoverID,
        res.project.libreLibrary,
      );
      setRemixerData((prev) => ({
        ...prev,
        currentBook: normalizeBookState(fullBook, {
          initializeOriginalPathNumber: true,
        }),
      }));
    };
    const loadCatalogBook = async () => {
      try {
        const [res, masterCatRes] = await Promise.all([
          api.getCommonsCatalog({ limit: 10000 }),
          api.getMasterCatalogV2(),
        ]);

        const masterBooks = flattenCatalogResponse(masterCatRes.data);
        const commonsBooks = res.data.books ?? [];
        const seen = new Set(commonsBooks.map((b) => b.bookID));
        const merged = [
          ...commonsBooks,
          ...masterBooks.filter((b) => !seen.has(b.bookID)),
        ];

        setRemixerData((prev) => ({
          ...prev,
          catalogBook: merged,
        }));
      } catch (error) {
        // `catalogBook` staying undefined keeps the catalog button disabled
        // forever; settle on an empty list so the UI isn't stuck loading.
        setRemixerData((prev) => ({ ...prev, catalogBook: [] }));
        addNotification({
          message:
            error instanceof Error
              ? `Failed to load the book catalog: ${error.message}`
              : "Failed to load the book catalog.",
          type: "error",
          duration: 5000,
        });
      }
    };

    getRemixerProject();
    loadCatalogBook();
  }, [id]);

  // Auto-load the library tree when the selected library changes (skipped when catalog-driven).
  // Only fetch when we have no pages yet — background refetches would overwrite lazily expanded
  // children and remount/re-render the tree (e.g. on window focus).
  const hasSelectedLibraryPages = !!(
    remixerData.selectedLibrary &&
    remixerData.library?.[remixerData.selectedLibrary]?.length
  );
  useQuery({
    queryKey: ["remixer-selected-library", id, remixerData.selectedLibrary],
    enabled:
      !!id &&
      !!remixerData.selectedLibrary &&
      !hasSelectedLibraryPages &&
      !skipLibraryAutoLoadRef.current,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    queryFn: async () => {
      const library = remixerData.selectedLibrary as Library;
      const resLibraryDetails = await api.getRemixerPage(
        id,
        "0",
        library,
        true,
        true,
        { includeMatter: false, linkTitle: true, full: false },
      );
      const resLibrary = await api.getRemixerPage(
        id,
        resLibraryDetails.response["@id"],
        library,
        false,
        true,
        { includeMatter: false, linkTitle: true, full: false },
      );
      return {
        library,
        nodes: [resLibraryDetails.response, ...(resLibrary.response ?? [])],
      };
    },
    onSuccess: (data) => {
      if (!data) return;
      setRemixerData((prev) => {
        // Preserve any pages already present (catalog ancestry / expandLibraryTree).
        if (prev.library?.[data.library]?.length) return prev;
        return {
          ...prev,
          library: {
            ...(prev.library ?? {}),
            [data.library]: data.nodes,
          },
        };
      });
    },
  });

  // Clear the selected-book-node id when the node no longer exists (e.g. after delete/undo).
  useEffect(() => {
    if (!uiState.selectedBookNodeId) return;
    const stillExists = (remixerData.currentBook ?? []).some(
      (node) => node["@id"] === uiState.selectedBookNodeId,
    );
    if (!stillExists) {
      setUiState((prev) => ({ ...prev, selectedBookNodeId: undefined }));
    }
  }, [remixerData.currentBook, uiState.selectedBookNodeId]);

  // Re-normalize path numbering whenever the user changes path-level formats.
  useEffect(() => {
    updateCurrentBook((existingBook) => existingBook);
  }, [uiState.pathLevelFormats]);

  // Debounced local-draft autosave to survive tab reloads.
  useEffect(() => {
    if (!id || !remixerData.currentBook || remixerData.currentBook.length === 0)
      return;
    const timer = setTimeout(() => {
      setLocalDraft(id, {
        currentBook: remixerData.currentBook!,
        autoNumbering: remixerData.autoNumbering,
        copyModeState: uiState.copyModeState,
        pathLevelFormats: uiState.pathLevelFormats,
        savedAt: Date.now(),
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [
    id,
    remixerData.currentBook,
    remixerData.autoNumbering,
    uiState.copyModeState,
    uiState.pathLevelFormats,
  ]);

  // Poll the publish job status; refreshes the page on success, surfaces errors.
  useQuery({
    queryKey: ["remixer-publish-job", id],
    enabled: !!id && publishPolling,
    refetchInterval: publishPolling ? 2000 : false,
    refetchIntervalInBackground: true,
    // A deploy keeps the job running up to ~110s while the old server refuses requests (502/503).
    // Keep asking through that instead of reporting a publish that never failed.
    retry: (failureCount, error) =>
      failureCount < 60 &&
      axios.isAxiosError(error) &&
      (!error.response || error.response.status >= 500),
    retryDelay: 2000,
    queryFn: async () => {
      const statusResponse = await api.getRemixerPublishJobStatus(id);
      return statusResponse.job as {
        status: PublishJobStatus;
        messages?: string[];
        errorMessage?: string;
        createdPages?: { draftID: string; pageID: string }[];
        skippedPages?: number;
      } | null;
    },
    onSuccess: (job) => {
      if (!job) {
        setPublishStatus("pending");
        return;
      }
      setPublishStatus(job.status);
      setPublishMessages(job.messages ?? []);
      setPublishSkippedPages(job.skippedPages ?? 0);
      if (job.status === "success") {
        setPublishPolling(false);
        setPublishSuccessOpen(true);
        // The new server draft carries every live id; nothing left to map.
        failedRunCreatedPagesRef.current = [];
        // A stale pre-publish local draft must not survive a successful
        // publish — otherwise the recovery modal on a later visit could
        // offer it as a real option and silently revert the just-published
        // book back to its pre-publish state.
        //
        // The undo/redo stacks are pre-publish snapshots for the same reason,
        // and this path replaced a full page reload that used to discard them:
        // an Undo here would restore the pre-publish tree, autosave it as a
        // local draft, and republish it on the next save. Reset them alongside
        // the drafts, matching `startOverMutation`.
        clearLocalDraft(id);
        serverStateRef.current = null;
        setUndoStack([]);
        setRedoStack([]);
        setUiState((prev) => ({
          ...prev,
          selectedBookNodeId: undefined,
          editPanelOpen: false,
        }));
        handleLoadSourceRef.current("serverDraft");
      } else if (job.status === "error") {
        setPublishPolling(false);
        failedRunCreatedPagesRef.current = job.createdPages ?? [];
        // A job that fails partway has already created, moved or deleted
        // pages, and no draft was saved for it. Re-base the editor's book so
        // the fingerprint and change flags reflect what did get applied;
        // otherwise a retry is refused as "changed in the library" (409)
        // by the user's own partial publish.
        void rebaseCurrentBookOnLiveTocRef.current().then((rebased) => {
          addNotification({
            message: `${job.errorMessage || "Publish failed."} Some changes may already be in the library.${
              rebased
                ? " Your edits were updated to match the live book — review them, then publish again."
                : " Reload the page and choose Browser Draft before publishing again."
            }`,
            type: "error",
            duration: 12000,
          });
        });
      }
    },
    onError: (error) => {
      setPublishPolling(false);
      setPublishStatus("error");
      addNotification({
        message:
          error instanceof Error
            ? error.message
            : "Failed to get publish status.",
        type: "error",
        duration: 5000,
      });
    },
  });

  // F2 opens the edit panel for the currently selected book node.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F2" && uiState.selectedBookNodeId) {
        e.preventDefault();
        openEditPanelRef.current(uiState.selectedBookNodeId);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [uiState.selectedBookNodeId]);

  // Dismiss the context menu on the next click or contextmenu event outside of it.
  useEffect(() => {
    if (!contextMenu) return;
    const dismiss = () => setContextMenu(null);
    const frameId = requestAnimationFrame(() => {
      window.addEventListener("click", dismiss);
      window.addEventListener("contextmenu", dismiss);
    });
    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener("click", dismiss);
      window.removeEventListener("contextmenu", dismiss);
    };
  }, [contextMenu]);

  const { currentBookTitle, currentBookLink } = useMemo(() => {
    const root = remixerData.currentBook?.[0];
    return {
      currentBookTitle: root?.["@title"] || root?.title || "",
      currentBookLink: root?.["uri.ui"] || root?.["@href"] || "",
    };
  }, [remixerData.currentBook]);

  // ==========================================================================
  // Render
  // ==========================================================================
  return (
    <div className="h-full! p-8!">
      <Stack direction="vertical" gap="md" className="mb-4 w-full! h-full!">
        <Stack
          direction={isMidSizedScreen ? "vertical" : "horizontal"}
          align={isMidSizedScreen ? "start" : "center"}
          justify="between"
          className="w-full"
        >
          <div className="flex flex-col">
            <Heading level={2}>Remixer</Heading>
            {!isLoadingProject && project?.title && (
              <Breadcrumb aria-label="Page navigation">
                <Breadcrumb.Item href="/projects">Projects</Breadcrumb.Item>
                <Breadcrumb.Item href={`/projects/${id}`}>
                  {project?.title}
                </Breadcrumb.Item>
                <Breadcrumb.Item isCurrent>Remixer</Breadcrumb.Item>
              </Breadcrumb>
            )}
          </div>
          <ControlPanelNewUITemp
            isNarrowScreen={isNarrowScreen}
            isAdmin={isSupportOrSuperAdmin}
            isCopyModeAdmin={!!user?.isSuperAdmin}
            copyModeState={uiState.copyModeState ?? "default"}
            onCopyModeChange={(newMode) => {
              setUiState((prev) => ({ ...prev, copyModeState: newMode }));
              addNotification({
                message: `Copy mode changed to ${newMode}`,
                type: "info",
                duration: 3000,
              });
            }}
            onCreateMatter={() => openCreateMatterModal()}
            onStartOver={() => handleStartOverWithConfirmation()}
            onLoadVersion={() => openRecoveryModal()}
            onAutoNumberingSettings={() => openAutoNumberingModal()}
            onSaveDraft={() => handleSaveDraft()}
            onSaveChanges={() => openPublishModal()}
            projectID={id}
            projectName={project?.title}
          />
        </Stack>
      </Stack>
      <Card className="h-[900px] w-full!">
        <Grid cols={2} className="h-full w-full" gap="lg">
          <Stack direction="horizontal" align="start">
            <Stack direction="vertical" gap="sm" className="h-full w-full">
              <Stack
                direction="horizontal"
                gap="md"
                className="w-full"
                align="center"
                justify="between"
              >
                <Text color="default" className="font-bold text-lg">
                  Library
                </Text>
                <LibraryActions
                  isNarrowScreen={isNarrowScreen}
                  remixerData={remixerData}
                  setRemixerData={setRemixerData}
                  onOpenCatalogModal={() => handleOpenCatalogModal()}
                  catalogLoading={remixerData.catalogBook === undefined}
                />
              </Stack>

              {catalogBookLoading ? (
                <div role="status" aria-live="polite" className="w-full">
                  <Spinner size="sm" text="Loading selected book…" />
                  <TreeSkeleton />
                </div>
              ) : selectedLibraryPages && remixerData.selectedLibrary ? (
                <TreeDnd
                  expandedNodeIds={expandedNodeIdsLibrary}
                  setExpandedNodeIds={setExpandedNodeIdsLibrary}
                  currentBook={selectedLibraryPages}
                  autoNumbering={remixerData.autoNumbering ?? true}
                  pathLevelFormats={
                    uiState.pathLevelFormats ?? EMPTY_PATH_LEVEL_FORMATS
                  }
                  onExpand={handleLibraryExpand}
                  treeId="library"
                  selectedNodeId={highlightedLibraryNodeId}
                />
              ) : (
                <TreeSkeleton />
              )}
            </Stack>
          </Stack>
          <Stack direction="horizontal" align="start">
            <Stack direction="vertical" gap="sm" className="h-full w-full">
              <Stack
                direction="horizontal"
                className="w-full"
                align="center"
                justify="between"
              >
                <Text
                  className="font-bold text-lg flex items-top"
                  color="default"
                >
                  Text{" "}
                  {currentBookLink && (
                    <a
                      href={currentBookLink}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(event) => event.stopPropagation()}
                      style={{ display: "inline-flex", marginLeft: 8 }}
                    >
                      <Icon
                        name="linkify"
                        style={{ color: "#1e70bf", margin: 0 }}
                      />
                    </a>
                  )}
                </Text>
                <BookActions
                  isNarrowScreen={isNarrowScreen}
                  onAddItem={handleAddBookItem}
                  onDeleteItem={handleDeleteSelectedBookNode}
                  onRestoreItem={handleRestoreSelectedBookNode}
                  isSelectedItemDeleted={
                    (remixerData.currentBook ?? []).find(
                      (n) => n["@id"] === uiState.selectedBookNodeId,
                    )?.deletedItem === true
                  }
                  onUndo={handleUndo}
                  onRedo={handleRedo}
                  isAllExpanded={isExpandedAllCurrentBookNodes()}
                  onToggleExpandCollapse={() => {
                    if (isExpandedAllCurrentBookNodes()) {
                      collapseAllCurrentBook();
                    } else {
                      expandAllCurrentBook();
                    }
                  }}
                  canUndo={undoStack.length > 0}
                  canRedo={redoStack.length > 0}
                />
              </Stack>
              {remixerData.currentBook && !isStartOverPending ? (
                <TreeDnd
                  expandedNodeIds={expandedNodeIdsBook}
                  setExpandedNodeIds={setExpandedNodeIdsBook}
                  currentBook={remixerData.currentBook}
                  autoNumbering={remixerData.autoNumbering ?? true}
                  pathLevelFormats={
                    uiState.pathLevelFormats ?? EMPTY_PATH_LEVEL_FORMATS
                  }
                  onExpand={handleBookExpand}
                  treeId="book"
                  onImportNode={handleImportNode}
                  onImportNodeById={handleImportNodeById}
                  onReorderNode={handleReorderNode}
                  onMarkMovedNodes={handleMarkMoved}
                  selectedNodeId={uiState.selectedBookNodeId}
                  onSelectNode={handleSelectBookNode}
                  onNodeDoubleClick={handleNodeDoubleClick}
                  onNodeContextMenu={handleNodeContextMenu}
                  onNodeActions={handleNodeActions}
                  onRestoreNode={handleRestoreNode}
                />
              ) : (
                <TreeSkeleton />
              )}
            </Stack>
          </Stack>
        </Grid>
      </Card>
      <PublishPanel
        open={publishPanelOpen}
        dimmer="blurring"
        handleClose={() => setPublishPanelOpen(false)}
        handlePublish={handlePublish}
        currentBook={remixerData.currentBook}
        publishInProgress={publishPolling}
        publishStatus={publishStatus}
        publishMessages={publishMessages}
        publishSkippedPages={publishSkippedPages}
      />
      <CorePageDeleteModal
        open={pendingCorePageDeleteId !== undefined}
        kind={getCoreMatterKind(pendingCorePageDeleteId) ?? "page"}
        pageTitle={(() => {
          const node = (remixerData.currentBook ?? []).find(
            (n) => n["@id"] === pendingCorePageDeleteId,
          );
          return node?.["@title"] || node?.title || "This page";
        })()}
        onCancel={() => setPendingCorePageDeleteId(undefined)}
        onConfirm={() => {
          if (pendingCorePageDeleteId) {
            deleteBookNode(pendingCorePageDeleteId, true);
          }
          setPendingCorePageDeleteId(undefined);
        }}
      />
      {/* Rendered after PublishPanel and opened later, so it stacks on top. */}
      <PublishSuccessDialog
        open={publishSuccessOpen}
        onClose={() => setPublishSuccessOpen(false)}
      />
      <BookImportModal
        open={pendingBookImport !== null}
        bookTitle={
          pendingBookImport?.node?.["@title"] ||
          pendingBookImport?.node?.title ||
          "this book"
        }
        rootId={pendingBookImport?.node?.["@id"] ?? null}
        subtree={bookImportSubtree}
        subtreeLoading={bookImportSubtreeLoading}
        selectedIds={bookImportSelectedIds}
        setSelectedIds={setBookImportSelectedIds}
        expandedIds={bookImportExpandedIds}
        setExpandedIds={setBookImportExpandedIds}
        isImporting={isImportingFromLibrary}
        onCancel={() => setPendingBookImport(null)}
        onConfirm={() => void resolvePendingBookImport()}
      />
      <ContextMenu
        contextMenu={contextMenu}
        canAddSibling={contextMenuCanAddSibling}
        canAddChild={contextMenuCanAddChild}
        canDuplicate={contextMenuCanDuplicate}
        duplicateUnavailableReason={contextMenuDuplicateUnavailableReason}
        isDeleted={contextMenuIsDeleted}
        addAboveLabel={`Add ${contextMenuSiblingTypeLabel} Above`}
        addToLabel={`Add ${contextMenuChildTypeLabel} To`}
        addBelowLabel={`Add ${contextMenuSiblingTypeLabel} Below`}
        label={`Actions for ${contextMenuTargetTitle}`}
        onAction={handleContextMenuAction}
        onClose={() => setContextMenu(null)}
      />
    </div>
  );
};

export default RemixerDashboard;
