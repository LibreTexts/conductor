import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import api from "../../../api";
import {
  Button,
  Card,
  Checkbox,
  Link,
  Spinner,
  Stack,
  Text,
  IconButton,
  Tooltip,
  Heading,
  Breadcrumb,
} from "@libretexts/davis-react";
import {
  IconAlertTriangle,
  IconArrowDown,
  IconBolt,
  IconExternalLink,
  IconInfoCircle,
  IconLicense,
  IconRefresh,
  IconTools,
  IconWand,
} from "@tabler/icons-react";
import { createColumnHelper } from "@libretexts/davis-react-table";
import { useDocumentTitle } from "usehooks-ts";
import type {
  RestackerEntry,
  RestackerTocEntry,
  RestackerTocLicense,
} from "../../../types";
import {
  areLicensesCompatible,
  isLicenseNonCompliant,
  getLicenseCompliance,
  getProposedLicenseCompliance,
  parseLicenseKey,
  PUBLIC_DOMAIN_PAGE_SUFFIXES,
  expandWithDescendants,
  getBulkLicenseSkip,
  type LicenseComplianceResult,
} from "./util";
import BulkLicenseModal from "./BulkLicenseModal";
import SubpageLicenseModal from "./SubpageLicenseModal";
import RefreshModeModal, { type RefreshMode } from "./RefreshModeModal";
import ComplianceDetails from "./ComplianceDetails";
import FixAllPreviewModal, { type FixAllEntry } from "./FixAllPreviewModal";
import LicensePlanModal from "./LicensePlanModal";
import {
  getRequiredLicenseFix,
  isSameLicenseChoice,
  proposeLicensePlans,
  toLicenseChoice,
  type LicensePlan,
} from "./licenseOptimizer";
import LicenseBadge, { EmptyLicense } from "./LicenseBadge";
import LicenseEditor from "./LicenseEditor";
import LicenseTable, { ROW_HEADER_COLUMN_ID } from "./LicenseTable";
import LicenseWarningModal from "./LicenseWarningModal";
import { useNotifications } from "../../../context/NotificationContext";
import useProject from "../../../hooks/useProject";
import {
  capitalizeFirstLetter,
  truncateString,
} from "../../util/HelperFunctions";
import { useModals } from "../../../context/ModalContext";

type FlatRestackerRow = RestackerTocEntry & { depth: number };

const columnHelper = createColumnHelper<FlatRestackerRow>();

function flattenToc(nodes: RestackerTocEntry[], depth = 0): FlatRestackerRow[] {
  return nodes.flatMap((node) => [
    { ...node, depth },
    ...flattenToc(node.children ?? [], depth + 1),
  ]);
}

/**
 * Recursively walks the TOC tree and overlays `license` → `pageLicense` and
 * `contentLicense` → `contentLicenses` from the flat restacker result map,
 * matched by page ID.
 */
function mergeLicenseData(
  nodes: RestackerTocEntry[],
  sourceMap: Map<string, RestackerEntry>,
): RestackerTocEntry[] {
  return nodes.map((node) => {
    const match = sourceMap.get(node.id);
    return {
      ...node,
      pageLicense: match?.license ?? node.pageLicense,
      sourceLicense: match?.sourceLicense ?? node.sourceLicense,
      contentLicenses: match?.contentLicense ?? node.contentLicenses,
      quotation: match?.quotation ?? node.quotation,
      children: mergeLicenseData(node.children ?? [], sourceMap),
    };
  });
}

function ComplianceRowCell({
  row,
  bookLicense,
  children,
}: {
  row: FlatRestackerRow;
  bookLicense?: RestackerTocLicense;
  children: React.ReactNode;
}) {
  const nonCompliant = isLicenseNonCompliant(
    bookLicense,
    row.pageLicense,
    row.sourceLicense,
    row.contentLicenses,
    { bookMainPage: row.isBookMainPage },
  );

  if (!nonCompliant) return <>{children}</>;

  return <div data-non-compliant="true">{children}</div>;
}

/**
 * Column header with a keyboard-reachable explanation: the info button takes
 * focus, so the tooltip opens for keyboard users too (a tooltip on plain
 * header text only ever opened on hover).
 * Pending Davis fix: Tooltip can't be dismissed with Escape.
 */
function ColumnHeader({
  label,
  description,
}: {
  label: string;
  description: string;
}) {
  return (
    <span className="inline-flex items-center gap-1">
      <span>{label}</span>
      <Tooltip content={description} placement="bottom">
        <IconButton
          aria-label={`About ${label}`}
          icon={<IconInfoCircle size={14} />}
          variant="ghost"
          size="sm"
        />
      </Tooltip>
    </span>
  );
}

type EditingLicenseCell = { rowId: string; field: "book" | "page" } | null;

type RowSelectionProps = {
  selectedIds: Set<string>;
  allSelected: boolean;
  someSelected: boolean;
  onToggle: (rowId: string, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
};

type PendingLicenseChange = {
  pageID: string;
  license: string;
  version?: string;
  field: "book" | "page";
  rowTitle?: string;
  compliance: LicenseComplianceResult;
};

function createColumns(
  bookLicense?: RestackerTocLicense,
  bookPageId?: string,
  onShowDetails?: (row: FlatRestackerRow, trigger: HTMLElement) => void,
  onLicenseSubmit?: (
    pageID: string,
    field: "book" | "page",
    row: FlatRestackerRow,
    license: string,
    version?: string,
  ) => void,
  editable?: boolean,
  editingLicense?: EditingLicenseCell,
  onStartLicenseEdit?: (rowId: string, field: "book" | "page") => void,
  onCancelLicenseEdit?: () => void,
  updatingPageId?: string,
  selection?: RowSelectionProps,
) {
  const wrap = (row: FlatRestackerRow, children: React.ReactNode) => (
    <ComplianceRowCell row={row} bookLicense={bookLicense}>
      {children}
    </ComplianceRowCell>
  );

  const selectColumn = selection
    ? [
        columnHelper.display({
          id: "select",
          enableSorting: false,
          size: 40,
          header: () => (
            <div className="flex items-center justify-center">
              <Checkbox
                name="restacker-select-all"
                label="Select all pages"
                labelClassName="sr-only"
                checked={selection.allSelected}
                indeterminate={selection.someSelected}
                onChange={selection.onToggleAll}
              />
            </div>
          ),
          cell: ({ row }) =>
            wrap(
              row.original,
              <div className="flex items-center justify-center">
                <Checkbox
                  name={`restacker-select-${row.original.id}`}
                  label={`Select ${row.original.title}`}
                  labelClassName="sr-only"
                  checked={selection.selectedIds.has(row.original.id)}
                  onChange={(checked) =>
                    selection.onToggle(row.original.id, checked)
                  }
                />
              </div>,
            ),
        }),
      ]
    : [];

  return [
    ...selectColumn,
    // Rendered as the row header (see LicenseTable), so screen readers announce
    // the page title as context for every other cell in the row.
    columnHelper.accessor("title", {
      id: ROW_HEADER_COLUMN_ID,
      header: "Page Title",
      size: 280,
      minSize: 120,
      cell: ({ getValue, row }) =>
        wrap(
          row.original,
          <a
            href={row.original.url}
            target="_blank"
            rel="noopener noreferrer"
            className="block max-w-full min-w-0 break-words [overflow-wrap:anywhere]"
            style={{
              paddingLeft: row.original.depth * 20,
            }}
          >
            {getValue()}
            <IconExternalLink
              size={12}
              aria-hidden="true"
              className="ml-1 inline align-middle opacity-60"
              style={{ flexShrink: 0 }}
            />
            <span className="sr-only"> (opens in new tab)</span>
          </a>,
        ),
    }),
    columnHelper.accessor("bookLicense", {
      header: () => (
        <ColumnHeader
          label="Book License"
          description="The overall license that applies to the whole book"
        />
      ),
      enableSorting: false,
      size: 160,
      cell: ({ row }) =>
        wrap(
          row.original,
          <LicenseEditor
            field="book"
            pageTitle={row.original.title}
            license={bookLicense}
            editable={editable && !!bookPageId}
            isEditing={
              editingLicense?.rowId === row.original.id &&
              editingLicense?.field === "book"
            }
            loading={updatingPageId === bookPageId}
            onStartEdit={() => onStartLicenseEdit?.(row.original.id, "book")}
            onCancel={onCancelLicenseEdit}
            onSubmit={(license, version) =>
              bookPageId &&
              onLicenseSubmit?.(
                bookPageId,
                "book",
                row.original,
                license,
                version,
              )
            }
          />,
        ),
    }),
    columnHelper.accessor("pageLicense", {
      header: () => (
        <ColumnHeader
          label="Page License"
          description="The license declared directly on this page"
        />
      ),
      enableSorting: false,
      size: 160,
      cell: ({ getValue, row }) => {
        const isStructural = PUBLIC_DOMAIN_PAGE_SUFFIXES.some((s) =>
          row.original.url?.includes(s),
        );
        const hasSource = !!parseLicenseKey(row.original.sourceLicense);
        const isLocked = isStructural || hasSource;

        const pageSourceMismatch =
          hasSource &&
          !isSameLicenseChoice(
            toLicenseChoice(getValue()),
            toLicenseChoice(row.original.sourceLicense),
          );

        return wrap(
          row.original,
          isLocked ? (
            <div className="flex items-center gap-1">
              <LicenseBadge license={getValue()} />
              {editable && pageSourceMismatch && (
                <Tooltip content="Apply source license to this page" placement="top">
                  <IconButton
                    aria-label={`Apply source license to ${row.original.title}`}
                    icon={<IconTools size={14} />}
                    loading={updatingPageId === row.original.id}
                    disabled={updatingPageId === row.original.id}
                    onClick={() => {
                      const source = toLicenseChoice(row.original.sourceLicense);
                      if (!source.license) return;
                      onLicenseSubmit?.(
                        row.original.id,
                        "page",
                        row.original,
                        source.license,
                        source.version,
                      );
                    }}
                  />
                </Tooltip>
              )}
            </div>
          ) : (
            <LicenseEditor
              field="page"
              pageTitle={row.original.title}
              license={getValue()}
              editable={editable}
              isEditing={
                editingLicense?.rowId === row.original.id &&
                editingLicense?.field === "page"
              }
              loading={updatingPageId === row.original.id}
              onStartEdit={() => onStartLicenseEdit?.(row.original.id, "page")}
              onCancel={onCancelLicenseEdit}
              onSubmit={(license, version) =>
                onLicenseSubmit?.(
                  row.original.id,
                  "page",
                  row.original,
                  license,
                  version,
                )
              }
            />
          ),
        );
      },
    }),
    columnHelper.accessor("sourceLicense", {
      header: () => (
        <ColumnHeader
          label="Source License"
          description="The license of the original source this page was transcluded from"
        />
      ),
      enableSorting: false,
      size: 160,
      cell: ({ getValue, row }) =>
        wrap(row.original, <LicenseBadge license={getValue()} />),
    }),
    columnHelper.accessor("contentLicenses", {
      header: () => (
        <ColumnHeader
          label="Content Licenses"
          description="Licenses found within the embedded content of this page"
        />
      ),
      enableSorting: false,
      size: 160,
      cell: ({ getValue, row }) => {
        const licenses = getValue();
        return wrap(
          row.original,
          !licenses?.length ? (
            <EmptyLicense />
          ) : (
            <Stack direction="vertical" gap="xs" align="start">
              {licenses.map((l, i) => (
                <LicenseBadge
                  key={`${l.label}::${l.version ?? ""}::${i}`}
                  license={l}
                />
              ))}
            </Stack>
          ),
        );
      },
    }),
    columnHelper.accessor("quotation", {
      header: "Remixing %",
      enableSorting: false,
      size: 90,
      cell: ({ getValue, row }) => {
        const quotation = getValue();
        return wrap(
          row.original,
          quotation === undefined || quotation === -1 ? (
            <EmptyLicense />
          ) : (
            <span>{(quotation * 100).toFixed(1)}%</span>
          ),
        );
      },
    }),
    columnHelper.display({
      id: "details",
      header: () => <div className="w-full text-right">Details</div>,
      enableSorting: false,
      size: 72,
      cell: ({ row }) =>
        wrap(
          row.original,
          <div className="flex w-full justify-end">
            <IconButton
              aria-label={`View compliance details for ${row.original.title}`}
              icon={<IconInfoCircle size={16} />}
              onClick={(event) =>
                onShowDetails?.(row.original, event.currentTarget)
              }
            />
          </div>,
        ),
    }),
  ];
}

const Restacker: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { addNotification } = useNotifications();
  const { openModal, closeAllModals } = useModals();
  const { project, isLoading: isLoadingProject } = useProject(id ?? "");
  const queryClient = useQueryClient();
  const savedScrollY = useRef(0);
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const conflictCursorRef = useRef(-1);

  // Compliance Details is rendered from state (not `openModal`) so the dialog
  // closes normally and focus can go back to the Details button that opened it.
  const [detailsRow, setDetailsRow] = useState<FlatRestackerRow | null>(null);
  const detailsTriggerRef = useRef<HTMLElement | null>(null);
  const detailsOpen = detailsRow !== null;
  const [editingLicense, setEditingLicense] =
    useState<EditingLicenseCell>(null);
  const [fixAllPreview, setFixAllPreview] = useState<FixAllEntry[] | null>(null);
  const [licensePlans, setLicensePlans] = useState<LicensePlan[] | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  // Background bulk license job the client is waiting on (see bulkUpdateLicense).
  const [bulkJobID, setBulkJobID] = useState<string | null>(null);
  // True when the running job also writes the book license (a "Suggest Fixes" plan).
  const [bulkJobIncludesBook, setBulkJobIncludesBook] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);

  const handleShowDetails = (row: FlatRestackerRow, trigger: HTMLElement) => {
    savedScrollY.current = window.scrollY;
    detailsTriggerRef.current = trigger;
    setDetailsRow(row);
  };

  const handleCloseDetails = () => {
    setDetailsRow(null);
    // Headless UI restores focus on close; also focus the trigger explicitly
    // in case the table re-rendered it while the dialog was open.
    const trigger = detailsTriggerRef.current;
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    });
  };

  useLayoutEffect(() => {
    const restoreScroll = () => {
      window.scrollTo({
        top: savedScrollY.current,
        left: 0,
        behavior: "instant",
      });
    };

    if (detailsOpen) {
      restoreScroll();
      const frame = requestAnimationFrame(restoreScroll);
      const timeout = window.setTimeout(restoreScroll, 0);
      return () => {
        cancelAnimationFrame(frame);
        window.clearTimeout(timeout);
      };
    }

    restoreScroll();
  }, [detailsOpen]);

  const {
    data: tocData,
    isLoading: tocLoading,
    isError: tocError,
  } = useQuery({
    queryKey: ["restacker-toc", id],
    queryFn: () => api.getRestackerToc(id),
    enabled: !!id,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchInterval: false,
    refetchOnReconnect: false,
    retry: 1,
  });

  // Poll the lightweight status endpoint while the server job is running. It reads persisted
  // progress counts only — it never re-triggers the job — so it is safe to poll.
  const { data: progressData } = useQuery({
    queryKey: ["restacker-status", id],
    queryFn: () => api.getRestackerStatus(id),
    enabled: !!id && !!tocData?.toc,
    refetchInterval: (data) =>
      data?.status === "pending" ||
      (bulkJobID !== null &&
        (data?.bulkJob?.jobID !== bulkJobID || data.bulkJob.status === "running"))
        ? 2000
        : false,
    refetchOnWindowFocus: false,
  });

  const finishedBulkJob =
    bulkJobID !== null &&
    progressData?.bulkJob?.jobID === bulkJobID &&
    progressData.bulkJob.status !== "running"
      ? progressData.bulkJob
      : null;
  useEffect(() => {
    if (!finishedBulkJob) return;
    setBulkJobID(null);
    queryClient.invalidateQueries({ queryKey: ["restacker", id] });
    const noun = bulkJobIncludesBook ? "license(s)" : "page license(s)";
    if (finishedBulkJob.status === "failed") {
      addNotification({
        type: "error",
        message: `License update stopped after ${finishedBulkJob.processed} of ${finishedBulkJob.total} ${noun}. Reload the license data to see which pages changed.`,
      });
      return;
    }
    const { updated, skipped, failed } = finishedBulkJob;
    addNotification({
      type: failed > 0 ? "error" : "success",
      message: `Updated ${updated} ${noun}${
        skipped > 0 ? `, skipped ${skipped} incompatible or unchanged page(s)` : ""
      }${failed > 0 ? `, ${failed} failed` : ""}.${
        // The server only writes the book license once every page has succeeded.
        failed > 0 && bulkJobIncludesBook
          ? " The book license was not changed. Use Suggest Fixes to try again."
          : ""
      }`,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishedBulkJob?.jobID]);

  const isProcessing = (progressData?.status ?? tocData?.status) === "pending";
  const isCompleted = progressData
    ? progressData.status === "completed" || progressData.status === "failed"
    : tocData?.status === "completed";

  const { data: restackerData, isFetching: restackerFetching } = useQuery({
    queryKey: ["restacker", id],
    queryFn: () => api.getRestacker(id),
    enabled: isCompleted,
  });

  const { mutate: handleReload, isPending: reloadPending } = useMutation({
    mutationFn: (mode: RefreshMode) => api.reloadRestacker(id!, mode),
    onSuccess: async () => {
      // The reload endpoint recreates an all-pending doc and starts the job itself, so we just
      // resume polling; status flips to "pending" and the table repopulates when it completes.
      await queryClient.invalidateQueries({
        queryKey: ["restacker-status", id],
      });
      await queryClient.invalidateQueries({ queryKey: ["restacker", id] });
    },
    onError: (err: unknown) => {
      const message =
        (err as { response?: { data?: { errMsg?: string } } })?.response?.data
          ?.errMsg || "Failed to reload restacker.";
      addNotification({ type: "error", message });
    },
  });

  const {
    mutate: handleLicenseChange,
    isPending: licenseUpdatePending,
    variables: licenseUpdateVariables,
  } = useMutation({
    mutationFn: (data: {
      pageID: string;
      field: "book" | "page";
      license: string;
      version?: string;
      force?: boolean;
    }) => api.updateRestackerLicense(id!, data),
    onSuccess: (data, variables) => {
      setEditingLicense(null);
      // Changing the main page's own license can also keep its old one as the book license
      // (when the book had none of its own yet), so reload that page's data from the server.
      if (variables.field === "page" && variables.pageID === bookPageId) {
        queryClient.invalidateQueries({ queryKey: ["restacker", id] });
        return;
      }
      const licenseField = variables.field === "book" ? "bookLicense" : "license";
      queryClient.setQueryData(
        ["restacker", id],
        (current: { restacker?: RestackerEntry[] } | undefined) => {
          if (!current?.restacker) return current;
          return {
            ...current,
            restacker: current.restacker.map((entry) =>
              entry.id === variables.pageID
                ? { ...entry, [licenseField]: data.license }
                : entry,
            ),
          };
        },
      );
    },
    onError: (err: unknown) => {
      const message =
        (err as { response?: { data?: { errMsg?: string } } })?.response?.data
          ?.errMsg || "Error updating license";
      addNotification({ type: "error", message });
      setEditingLicense(null);
    },
  });

  const { mutate: fixAll, isPending: fixAllPending } = useMutation({
    mutationFn: async (fixes: { pageID: string; license: string; version?: string }[]) => {
      for (const fix of fixes) {
        await api.updateRestackerLicense(id!, { ...fix, field: "page", force: true });
      }
      return fixes.length;
    },
    onSuccess: async (count) => {
      await queryClient.invalidateQueries({ queryKey: ["restacker", id] });
      addNotification({ type: "success", message: `Fixed ${count} license issue(s).` });
    },
    onError: () => {
      queryClient.invalidateQueries({ queryKey: ["restacker", id] });
      addNotification({ type: "error", message: "Failed to fix all license issues." });
    },
  });

  const { mutate: bulkUpdateLicense, isPending: bulkUpdatePending } =
    useMutation({
      mutationFn: (data: { pageIDs: string[]; license: string; version?: string }) =>
        api.bulkUpdateRestackerLicense(id!, data),
      onSuccess: async (data) => {
        if (data.jobID) {
          // Pages update in the background; the status poll reports the result.
          setBulkJobIncludesBook(false);
          setBulkJobID(data.jobID);
          await queryClient.invalidateQueries({
            queryKey: ["restacker-status", id],
          });
          return;
        }
        addNotification({
          type: "success",
          message: `No page licenses changed; skipped ${data.skipped.length} incompatible or unchanged page(s).`,
        });
      },
      onError: (err: unknown) => {
        queryClient.invalidateQueries({ queryKey: ["restacker", id] });
        const message =
          (err as { response?: { data?: { errMsg?: string } } })?.response?.data
            ?.errMsg || "Failed to update page licenses.";
        addNotification({ type: "error", message });
      },
    });

  const { mutate: applyLicensePlan, isPending: applyPlanPending } = useMutation({
    mutationFn: (plan: LicensePlan) =>
      api.applyRestackerLicensePlan(id!, {
        book: plan.book.changed ? plan.book.to : undefined,
        assignments: plan.changes.map((change) => ({
          pageID: change.id,
          license: change.to.license,
          version: change.to.version,
        })),
      }),
    onSuccess: async (data, plan) => {
      setLicensePlans(null);
      if (data.jobID) {
        // Same background job as a bulk change; the status poll reports the result.
        setBulkJobIncludesBook(plan.book.changed);
        setBulkJobID(data.jobID);
        await queryClient.invalidateQueries({
          queryKey: ["restacker-status", id],
        });
        return;
      }
      const stale = data.skipped.filter((s) => s.reason !== "unchanged").length;
      addNotification(
        stale === 0
          ? {
              type: "success",
              message: "No licenses changed: every page in the plan already has its proposed license.",
            }
          : {
              type: "error",
              message: `No licenses changed; skipped ${stale} page(s) whose licenses changed since the plan was made. Reload the license data and try again.`,
            },
      );
    },
    onError: (err: unknown) => {
      queryClient.invalidateQueries({ queryKey: ["restacker", id] });
      const message =
        (err as { response?: { data?: { errMsg?: string } } })?.response?.data
          ?.errMsg || "Failed to apply the license plan.";
      addNotification({ type: "error", message });
    },
  });

  const bulkRunning = bulkUpdatePending || applyPlanPending || bulkJobID !== null;

  const bookPageId = tocData?.toc?.id;
  // The book's main page keeps the book license (`booklicense:`) apart from its own license.
  // A book without one has no book license; the main page's own license never stands in.
  const bookMainPage = restackerData?.restacker?.find((r) => r.id === bookPageId);
  const bookLicense = bookMainPage?.bookLicense?.label ? bookMainPage.bookLicense : undefined;

  // The main page is listed first, so its own license is checked and edited like any page's.
  const tocChildren = tocData?.toc
    ? [{ ...tocData.toc, children: [], isBookMainPage: true }, ...(tocData.toc.children ?? [])]
    : [];
  const rows = flattenToc(
    isCompleted && restackerData?.restacker?.length
      ? mergeLicenseData(
          tocChildren,
          new Map(restackerData.restacker.map((e) => [e.id, e])),
        )
      : tocChildren,
  );

  /**
   * Applies a license to one page. When an editable page has subpages, first offers
   * to cascade the license down, skipping subpages with Source/Content conflicts.
   */
  const applyLicenseChange = (
    field: "book" | "page",
    row: FlatRestackerRow,
    pageID: string,
    license: string,
    version?: string,
    force?: boolean,
  ) => {
    const applyToPage = () =>
      handleLicenseChange({ pageID, field, license, version, force });

    const subpageIds =
      field === "page" && license && !parseLicenseKey(row.sourceLicense)
        ? expandWithDescendants(rows, new Set([row.id]))
        : new Set<string>();
    subpageIds.delete(row.id);
    if (subpageIds.size === 0) {
      applyToPage();
      return;
    }

    const plan = rows
      .filter((r) => subpageIds.has(r.id))
      .map((r) => ({ row: r, skip: getBulkLicenseSkip(r, license, version) }));

    openModal(
      <SubpageLicenseModal
        pageTitle={row.title}
        license={license}
        version={version}
        plan={plan}
        onCancel={closeAllModals}
        onThisPageOnly={() => {
          closeAllModals();
          applyToPage();
        }}
        onIncludeSubpages={(subpageIDs) => {
          closeAllModals();
          applyToPage();
          bulkUpdateLicense({ pageIDs: subpageIDs, license, version });
        }}
      />,
    );
  };

  const handleLicenseSubmit = (
    pageID: string,
    field: "book" | "page",
    row: FlatRestackerRow,
    license: string,
    version?: string,
  ) => {
    const compliance = getProposedLicenseCompliance(
      field,
      row,
      bookLicense,
      license,
      version,
      field === "book" ? rows : undefined,
    );

    if (compliance.incompatiblePairs.length > 0) {
      const pendingChange: PendingLicenseChange = {
        pageID,
        license,
        version,
        field,
        rowTitle: field === "book" ? undefined : row.title,
        compliance,
      };

      openModal(
        <LicenseWarningModal
          open={!!pendingChange}
          field={pendingChange?.field ?? "page"}
          pageTitle={pendingChange?.rowTitle}
          proposedLicense={pendingChange?.license ?? ""}
          proposedVersion={pendingChange?.version}
          compliance={pendingChange?.compliance ?? null}
          loading={licenseUpdatePending}
          onCancel={() => {
            closeAllModals();
          }}
          onConfirm={() => {
            if (!pendingChange) return;
            closeAllModals();
            applyLicenseChange(field, row, pageID, license, version, true);
          }}
        />,
      );
      return;
    }

    applyLicenseChange(field, row, pageID, license, version);
  };

  const allSelected = rows.length > 0 && rows.every((r) => selectedIds.has(r.id));
  const someSelected = selectedIds.size > 0 && !allSelected;

  const columns = useMemo(
    () =>
      createColumns(
        bookLicense,
        bookPageId,
        handleShowDetails,
        handleLicenseSubmit,
        isCompleted,
        editingLicense,
        (rowId, field) => setEditingLicense({ rowId, field }),
        () => setEditingLicense(null),
        licenseUpdatePending ? licenseUpdateVariables?.pageID : undefined,
        isCompleted
          ? {
              selectedIds,
              allSelected,
              someSelected,
              onToggle: (rowId, checked) =>
                setSelectedIds((prev) => {
                  const next = new Set(prev);
                  if (checked) next.add(rowId);
                  else next.delete(rowId);
                  return next;
                }),
              onToggleAll: (checked) =>
                setSelectedIds(
                  checked ? new Set(rows.map((r) => r.id)) : new Set(),
                ),
            }
          : undefined,
      ),
    [
      selectedIds,
      allSelected,
      someSelected,
      bookLicense,
      bookPageId,
      isCompleted,
      editingLicense,
      licenseUpdatePending,
      licenseUpdateVariables?.pageID,
      rows,
    ],
  );

  const nonCompliantCount = useMemo(
    () =>
      rows.filter((r) =>
        isLicenseNonCompliant(
          bookLicense,
          r.pageLicense,
          r.sourceLicense,
          r.contentLicenses,
          { bookMainPage: r.isBookMainPage },
        ),
      ).length,
    [rows, bookLicense],
  );

  const fixableRows = useMemo(
    () =>
      rows
        .map((r) => ({ row: r, fix: getRequiredLicenseFix(r) }))
        .filter(
          (x): x is { row: FlatRestackerRow; fix: NonNullable<ReturnType<typeof getRequiredLicenseFix>> } =>
            x.fix !== null,
        ),
    [rows],
  );

  const handleNextConflict = useCallback(() => {
    if (!tableContainerRef.current) return;
    const conflictRows = Array.from(
      tableContainerRef.current.querySelectorAll<HTMLTableRowElement>(
        "tr:has([data-non-compliant])",
      ),
    );
    if (!conflictRows.length) return;
    conflictCursorRef.current =
      (conflictCursorRef.current + 1) % conflictRows.length;
    conflictRows[conflictCursorRef.current].scrollIntoView({
      behavior: "smooth",
      block: "nearest",
    });
  }, []);

  const detailsCompliance = useMemo(
    () =>
      detailsRow
        ? getLicenseCompliance(
            bookLicense ?? { label: "", raw: "" },
            detailsRow.pageLicense ?? { label: "", raw: "" },
            detailsRow.sourceLicense ?? { label: "", raw: "" },
            detailsRow.contentLicenses ?? [],
            { bookMainPage: detailsRow.isBookMainPage },
          )
        : null,
    [detailsRow, bookLicense],
  );

  useDocumentTitle(
    `License Restacker | ${tocData?.toc?.title ?? project?.title ?? ""} | LibreTexts Conductor`,
  );

  // Announced whenever the selection changes, including when the Clear
  // Selected Rows button appears or disappears (rendered always, so the live
  // region exists before its text changes).
  const selectionStatus =
    selectedIds.size > 0
      ? `${selectedIds.size} page${selectedIds.size === 1 ? "" : "s"} selected. Clear Selected Rows button available.`
      : "No pages selected.";

  if (tocLoading) return <Spinner />;
  if (tocError) return <div>Error loading table of contents.</div>;

  return (
    <Stack direction="vertical" gap="md" className="py-8 px-4 md:px-16">
      <Stack direction="vertical" gap="xs" className="mb-2">
        <Heading level={1}>License Restacker</Heading>
        {!isLoadingProject && project?.title && (
          <Breadcrumb className="ml-1">
            <Breadcrumb.Item href="/projects">Projects</Breadcrumb.Item>
            <Breadcrumb.Item href={`/projects/${id}`}>
              {project?.title}
            </Breadcrumb.Item>
            <Breadcrumb.Item isCurrent>License Restacker</Breadcrumb.Item>
          </Breadcrumb>
        )}
      </Stack>
      <Card variant="elevated">
        <Card.Body>
          <Stack
            direction="horizontal"
            gap="sm"
            align="start"
            className="flex-wrap justify-between"
          >
            <Stack direction="vertical" gap="xs" className="min-w-0">
              <Heading level={2} className="text-base">
                {tocData?.toc?.title}
              </Heading>
              <Text size="sm">
                URL:{" "}
                <Link
                  href={tocData?.toc?.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="wrap-anywhere"
                >
                  {truncateString(tocData?.toc?.url, 130)}
                  <span className="sr-only"> (opens in new tab)</span>
                </Link>
              </Text>
              <Text size="sm">
                Status:{" "}
                {capitalizeFirstLetter(progressData?.status ?? tocData?.status)}
              </Text>
              <Text size="sm">
                Book License:{" "}
                {bookLicense ? (
                  <LicenseBadge license={bookLicense} />
                ) : (
                  <span className="inline-flex items-center gap-1 text-red-700">
                    <IconAlertTriangle size={14} aria-hidden="true" />
                    None (compliance issue: the book needs a license)
                  </span>
                )}
              </Text>
              {isProcessing && (
                <Stack
                  direction="horizontal"
                  gap="sm"
                  align="center"
                  role="status"
                  aria-live="polite"
                >
                  <Spinner size="sm" />
                  <Text size="sm">
                    {progressData && progressData.total > 0
                      ? `Loading license data. This can take a few minutes… processed ${progressData.completed + progressData.failed} of ${progressData.total} pages. This page updates automatically when it's ready.`
                      : "Loading license data… this can take a few minutes. This page updates automatically when it's ready."}
                  </Text>
                </Stack>
              )}
            </Stack>
            <Stack direction="vertical" gap="sm">
            <Button
              variant="primary"
              onClick={() =>
                openModal(
                  <RefreshModeModal
                    onCancel={closeAllModals}
                    onConfirm={(mode) => {
                      closeAllModals();
                      handleReload(mode);
                    }}
                  />,
                )
              }
              loading={reloadPending || isProcessing}
              disabled={!id}
              icon={<IconRefresh size={16} />}
            >
              Refresh License Data
            </Button>
            {nonCompliantCount > 0 && (
              <Button
                variant="secondary"
                onClick={handleNextConflict}
                icon={<IconArrowDown size={16} />}
              >
                <span className="flex items-center gap-1">
                  <IconAlertTriangle size={14} className="text-red-600" />
                  {`Next Conflict (${nonCompliantCount})`}
                </span>
              </Button>
            )}
            {fixableRows.length > 0 && (
              <Button
                variant="secondary"
                loading={fixAllPending}
                disabled={fixAllPending || !isCompleted}
                icon={<IconBolt size={16} />}
                onClick={() => {
                  const entries: FixAllEntry[] = fixableRows.map(({ row, fix }) => ({
                    pageID: row.id,
                    title: row.title,
                    currentLicense: row.pageLicense,
                    license: fix.choice.license,
                    version: fix.choice.version,
                    reason:
                      fix.reason === "structural"
                        ? "Core page must be Public Domain"
                        : "Page license must match source license",
                  }));
                  setFixAllPreview(entries);
                }}
              >
                {`Fix All Licenses (${fixableRows.length})`}
              </Button>
            )}
            {isCompleted && rows.length > 0 && (
              <Button
                variant="secondary"
                disabled={
                  bulkRunning || isProcessing || !bookPageId || !restackerData || restackerFetching
                }
                loading={applyPlanPending}
                icon={<IconWand size={16} />}
                onClick={() => setLicensePlans(proposeLicensePlans(rows, bookLicense))}
              >
                Suggest Fixes
              </Button>
            )}
            {isCompleted && (
              <Button
                variant="secondary"
                disabled={selectedIds.size === 0 || bulkRunning}
                loading={bulkRunning}
                icon={<IconLicense size={16} />}
                onClick={() => setBulkOpen(true)}
              >
                {selectedIds.size > 0
                  ? `Change License (${selectedIds.size} selected)`
                  : "Change License (select pages)"}
              </Button>
            )}
            {selectedIds.size > 0 && (
              // Pending Davis fix: outline Button border contrast is below 3:1.
              <Button variant="outline" onClick={() => setSelectedIds(new Set())}>
                {`Clear Selected Rows (${selectedIds.size})`}
              </Button>
            )}</Stack>
          </Stack>
          <div role="status" aria-live="polite" className="sr-only">
            {selectionStatus}
          </div>
        </Card.Body>
      </Card>

      <ComplianceDetails
        open={detailsOpen}
        onClose={handleCloseDetails}
        pageTitle={detailsRow?.title}
        pageUrl={detailsRow?.url}
        compliance={detailsCompliance}
        bookLicense={bookLicense}
        pageLicense={detailsRow?.pageLicense}
        sourceLicense={detailsRow?.sourceLicense}
        contentLicenses={detailsRow?.contentLicenses}
      />

      <FixAllPreviewModal
        open={fixAllPreview !== null}
        entries={fixAllPreview ?? []}
        loading={fixAllPending}
        onCancel={() => setFixAllPreview(null)}
        onConfirm={() => {
          if (!fixAllPreview) return;
          fixAll(
            fixAllPreview.map((e) => ({
              pageID: e.pageID,
              license: e.license,
              version: e.version,
            })),
          );
          setFixAllPreview(null);
        }}
      />

      <LicensePlanModal
        open={licensePlans !== null}
        plans={licensePlans ?? []}
        loading={applyPlanPending}
        onCancel={() => setLicensePlans(null)}
        onApply={(plan) => applyLicensePlan(plan)}
      />

      <BulkLicenseModal
        open={bulkOpen}
        rows={rows}
        selectedIds={selectedIds}
        loading={bulkUpdatePending}
        onCancel={() => setBulkOpen(false)}
        onConfirm={(pageIDs, license, version) =>
          bulkUpdateLicense(
            { pageIDs, license, version },
            {
              onSuccess: () => {
                setBulkOpen(false);
                setSelectedIds(new Set());
              },
            },
          )
        }
      />

      <div ref={tableContainerRef} className="[&_tbody_tr:has([data-non-compliant=true])]:!bg-[#fee2e2] [&_tbody_tr:has([data-non-compliant=true])_td]:!bg-[#fee2e2] [&_tbody_tr:has([data-non-compliant=true])_td]:!text-[#991b1b]">
        <LicenseTable<FlatRestackerRow>
          data={rows}
          columns={columns}
          caption="License compliance by page"
        />
      </div>
    </Stack>
  );
};

export default Restacker;
