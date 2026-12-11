import React, { useEffect, useRef, useState } from "react";
import { Library, RemixerSubPage } from "./model";
import {
  Button,
  Checkbox,
  Input,
  Stack,
  Modal,
  Link,
  Text,
} from "@libretexts/davis-react";
import { IconDeviceFloppy } from "@tabler/icons-react";
import {
  getRemixerPageUriUi,
  isRemixerBookRoot,
  joinPrefixAndIndex,
  sanitizeRemixerPageTitle,
  stripReservedPathChars,
  toEditableRemixerTitle,
} from "./services";
import api from "../../api";

type ReingestState = {
  status: "idle" | "running" | "done" | "error";
  message: string;
};

interface EditPanelProps {
  open: boolean;
  onClose: () => void;
  currentPage?: RemixerSubPage;
  handleSave: (page: RemixerSubPage) => void;
  /** Auto-numbered prefix/index pieces used as placeholders/defaults when override is first enabled. */
  formattedPathPartsDefault?: { prefix: string; index: string };
  library: Library;
  /** Project cover page id; the book root allows colons in its title. */
  coverPageId: string;
  /** True for default front/back-matter pages and matter-root containers — URL ending is not user-editable for these. */
  isMatterPage?: boolean;
}

/** Truncate to `maxLen` characters with "..." in the middle (e.g. 25 → "abcdefghij...opqrstuvwxy"). */
function truncateMiddle(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  const keep = maxLen - 3;
  const front = Math.ceil(keep / 2);
  const back = Math.floor(keep / 2);
  return `${value.slice(0, front)}...${value.slice(-back)}`;
}

/**
 * Path-segment-safe characters only — no `/`, spaces, `&`, `?`, `#`, `%`, etc.
 * Mirrors the server's `sanitizeRemixerUriEnding`, which re-applies this on
 * save.
 *
 * The override is stored as literal path text, matching what auto-numbering
 * produces (`01:_Introduction`, with a raw colon). `%` is excluded on purpose:
 * the publish job encodes the whole path on the way out, so a stored `%3A`
 * would reach the library as three literal characters and publish the page at
 * `01%253A_Introduction`. Values are decoded first so an ending seeded from an
 * encoded `uri.ui` leaf heals instead of being stripped to `013A_Introduction`.
 */
function sanitizeUriEnding(value: string | undefined): string | undefined {
  if (!value) return undefined;
  // Same alphabet as the server's `sanitizeRemixerUriEnding`; `&` and `?` are
  // left out (see RESERVED_PATH_SEGMENT_CHARS in services.ts).
  const cleaned = decodeUriEndingLeaf(value).replace(
    /[^A-Za-z0-9._~():-]/g,
    "",
  );
  // Nothing usable left, or a dots-only leaf ("." / "..") that would read as a
  // relative path segment rather than a page name.
  if (cleaned.length === 0 || /^\.+$/.test(cleaned)) return undefined;
  return cleaned;
}

/** Percent-decodes a URL path leaf, leaving malformed encodings untouched. */
function decodeUriEndingLeaf(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The last path segment of a page URL, decoded for display and editing. */
function uriEndingFrom(uri: string | undefined): string {
  if (!uri) return "";
  return decodeUriEndingLeaf(uri.split("/").slice(-1)[0] ?? "");
}

const EditPanel: React.FC<EditPanelProps> = (props) => {
  const {
    open,
    onClose,
    currentPage,
    handleSave,
    formattedPathPartsDefault,
    library,
    coverPageId,
    isMatterPage,
  } = props;
  const [page, setPage] = useState<RemixerSubPage | undefined>(currentPage);
  const [reingest, setReingest] = useState<ReingestState>({
    status: "idle",
    message: "",
  });

  // Reset the re-ingest status whenever the panel opens on a different page.
  useEffect(() => {
    setReingest({ status: "idle", message: "" });
  }, [currentPage, open]);

  const handleReingest = () => {
    const pageID = currentPage?.["@id"];
    if (!pageID || !coverPageId || !library) return;

    setReingest({ status: "running", message: "Starting…" });
    const evtSource = api.reingestPage(`${library}-${coverPageId}`, pageID);

    evtSource.addEventListener("progress", (e: MessageEvent) => {
      try {
        const d = JSON.parse(e.data);
        const label: Record<string, string> = {
          fetched: "Fetched the latest content",
          chunked: `Split into ${d.chunks} sections`,
          embedded: `Updated ${d.units_novel} of ${d.units_total} changed sections`,
          indexed: "Indexing",
        };
        setReingest({ status: "running", message: label[d.stage] ?? d.stage });
      } catch {
        /* ignore an unparseable frame */
      }
    });

    evtSource.addEventListener("done", (e: MessageEvent) => {
      let message = "Benny is up to date with this page.";
      try {
        const d = JSON.parse(e.data);
        message = `Benny is up to date (${d.chunks} sections).`;
      } catch {
        /* keep the default */
      }
      setReingest({ status: "done", message });
      evtSource.close();
    });

    // NOTE: SSE dispatches our `event: error` frame AND native transport errors
    // to the same "error" listener. Our failure frame carries JSON data; a
    // transport error does not — disambiguate on that.
    evtSource.addEventListener("error", (e: MessageEvent) => {
      let message = "Couldn't reach Benny — try again in a moment.";
      try {
        if (e?.data) message = JSON.parse(e.data).message ?? message;
      } catch {
        /* keep the default */
      }
      setReingest({ status: "error", message });
      evtSource.close();
    });
  };

  const currentPageUri = getRemixerPageUriUi(currentPage);
  const currentPageParentPath = currentPageUri
    ? currentPageUri.split("/").slice(0, -1).join("/")
    : "";

  const titleInputRef = useRef<HTMLInputElement>(null);
  const isBookRoot = isRemixerBookRoot(currentPage, coverPageId);
  const [overrideUriUiEnding, setOverrideUriUiEnding] = useState<
    string | undefined
  >(
    sanitizeUriEnding(
      currentPage?.overrideUriUiEnding || uriEndingFrom(currentPageUri),
    ),
  );
  // Mirrors `formattedPathOverride`'s checkbox semantics exactly: checked
  // means the override is active and its value is persisted on save;
  // unchecked means it's cleared, and the page's URL is reconstructed back
  // to its auto-generated ending on the next publish.
  const [enableOverrideUriUiEnding, setEnableOverrideUriUiEnding] =
    useState(false);

  const handleSaveClick = () => {
    if (!page) return;
    const title = toEditableRemixerTitle(
      page.title ?? page["@title"] ?? "",
      isBookRoot,
    );
    const overridden = page.formattedPathOverride === true;
    const prefix = overridden ? (page.formattedPathPrefix ?? "") : undefined;
    const index = overridden ? (page.formattedPathIndex ?? "") : undefined;
    const normalizedPage: RemixerSubPage = {
      ...page,
      title,
      "@title": title,
      formattedPathOverride: overridden,
      formattedPathPrefix: prefix,
      formattedPathIndex: index,
      formattedPath: overridden
        ? joinPrefixAndIndex(prefix ?? "", index ?? "").trim()
        : undefined,
      skipAutoNumber: page.skipAutoNumber === true,
      // Checked → persist the override value; unchecked → clear it so the
      // page's URL is reconstructed to its auto-generated ending on publish.
      overrideUriUiEnding: enableOverrideUriUiEnding
        ? overrideUriUiEnding
        : undefined,
    };
    handleSave(normalizedPage);
  };

  useEffect(() => {
    if (!currentPage) {
      setPage(undefined);
      return;
    }
    const title = toEditableRemixerTitle(
      currentPage.title ?? currentPage["@title"] ?? "",
      isBookRoot,
    );
    setPage({ ...currentPage, title, "@title": title });
    const uri = getRemixerPageUriUi(currentPage);
    setOverrideUriUiEnding(
      sanitizeUriEnding(currentPage.overrideUriUiEnding || uriEndingFrom(uri)),
    );
    setEnableOverrideUriUiEnding(!!currentPage.overrideUriUiEnding);
  }, [currentPage, open]);

  useEffect(() => {
    if (!open) return;
    // After Modal finishes its own focus management
    const id = window.setTimeout(() => {
      titleInputRef.current?.focus();
    }, 0);
    return () => clearTimeout(id);
  }, [open]);

  return (
    <Modal open={open} size="md" onClose={onClose}>
      <Modal.Header>
        <Modal.Title>Edit Page</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Stack direction="vertical" gap="md" align="start" className="w-full">
          {!isBookRoot && (
            <Checkbox
              name="formattedPathOverride"
              label="Override Autonumberer"
              className="flex-row-reverse font-bold!"
              labelClassName="font-bold! text-md!"
              checked={page?.formattedPathOverride ?? false}
              onChange={(checked) =>
                setPage((prev) => {
                  if (!prev) return prev;
                  const enabled = checked === true;
                  return {
                    ...prev,
                    formattedPathOverride: enabled,
                    formattedPathPrefix: enabled
                      ? (prev.formattedPathPrefix ??
                        formattedPathPartsDefault?.prefix ??
                        "")
                      : undefined,
                    formattedPathIndex: enabled
                      ? (prev.formattedPathIndex ??
                        formattedPathPartsDefault?.index ??
                        "")
                      : undefined,
                  };
                })
              }
            />
          )}
          {!isBookRoot && (
            <Checkbox
              name="skipAutoNumber"
              label="Skip Auto Number"
              className="flex-row-reverse font-bold!"
              labelClassName="font-bold! text-md!"
              checked={page?.skipAutoNumber ?? false}
              onChange={(checked) =>
                setPage((prev) =>
                  prev ? { ...prev, skipAutoNumber: checked === true } : prev,
                )
              }
            />
          )}
          <Stack direction="horizontal" gap="md" className="w-full">
            {!isBookRoot && (
              <>
                <Input
                  name="formattedPathPrefix"
                  label="Prefix"
                  placeholder="Custom prefix (leave blank to hide prefix)"
                  value={
                    page?.formattedPathOverride
                      ? (page?.formattedPathPrefix ?? "")
                      : (formattedPathPartsDefault?.prefix ?? "")
                  }
                  disabled={page?.formattedPathOverride !== true}
                  onChange={(e) =>
                    setPage((prev) =>
                      prev
                        ? {
                            ...prev,
                            formattedPathPrefix: stripReservedPathChars(
                              e.target.value,
                            ),
                          }
                        : prev,
                    )
                  }
                  className="flex-1"
                />
                <Input
                  type="text"
                  name="formattedPathIndex"
                  label="Index"
                  placeholder="Custom index (e.g. 2.1)"
                  className="flex-1"
                  disabled={page?.formattedPathOverride !== true}
                  value={
                    page?.formattedPathOverride
                      ? (page?.formattedPathIndex ?? "")
                      : (formattedPathPartsDefault?.index ?? "")
                  }
                  onChange={(e) =>
                    setPage((prev) =>
                      prev
                        ? {
                            ...prev,
                            formattedPathIndex: stripReservedPathChars(
                              e.target.value,
                            ),
                          }
                        : prev,
                    )
                  }
                />
              </>
            )}
            <Input
              ref={titleInputRef}
              name="title"
              label="Title"
              placeholder="Loading title..."
              value={page?.title ?? page?.["@title"] ?? ""}
              onChange={(e) => {
                // Hyphenate colons as they are typed, but never strip a
                // numbering prefix mid-edit — that happens on load/save only.
                const next = isBookRoot
                  ? e.target.value
                  : sanitizeRemixerPageTitle(e.target.value, false);
                setPage((prev) =>
                  prev ? { ...prev, title: next, "@title": next } : prev,
                );
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                handleSaveClick();
              }}
              className="flex-7"
            />
          </Stack>
          {currentPageUri && !isBookRoot && !isMatterPage && (
            <>
              <Checkbox
                name="overrideUriUiEndingEnabled"
                label="Override URL"
                className="flex-row-reverse font-bold!"
                labelClassName="font-bold! text-md!"
                checked={enableOverrideUriUiEnding}
                onChange={(checked) => {
                  const enabled = checked === true;
                  setEnableOverrideUriUiEnding(enabled);
                  if (!enabled) {
                    // Disabling reconstructs the URL: clear the override so
                    // the page falls back to its auto-generated ending on
                    // the next publish.
                    setOverrideUriUiEnding(undefined);
                  } else if (!overrideUriUiEnding) {
                    setOverrideUriUiEnding(
                      sanitizeUriEnding(uriEndingFrom(currentPageUri)),
                    );
                  }
                }}
              />
              <Stack
                direction="horizontal"
                gap="sm"
                align="center"
                className="w-full"
              >
           
                <Input
                  name="overrideUriUiEnding"
                  label=""
                  aria-label="URL ending"
                  placeholder="Auto-generated"
                  disabled={!enableOverrideUriUiEnding}
                  value={
                    enableOverrideUriUiEnding
                      ? (overrideUriUiEnding ?? "")
                      : uriEndingFrom(currentPageUri)
                  }
                  onChange={(e) =>
                    setOverrideUriUiEnding(sanitizeUriEnding(e.target.value))
                  }
                  className="flex-1"
                />
              </Stack>
            </>
          )}
          {!currentPage?.["@id"].startsWith("new-") && (
            <Link
              href={
                currentPageUri && currentPageUri !== ""
                  ? currentPageUri
                  : `https://${library}.libretexts.org/@go/page/${currentPage?.["@id"]}`
              }
              target="_blank"
              rel="noopener noreferrer"
            >
              Link to this page in the library
            </Link>
          )}
          {!currentPage?.["@id"].startsWith("new-") && coverPageId && (
            <div className="!mt-2">
              <Button
                variant="outline"
                onClick={handleReingest}
                disabled={reingest.status === "running"}
              >
                {reingest.status === "running"
                  ? "Updating Benny…"
                  : "Update Benny for this page"}
              </Button>
              <Text className="!mt-1 !text-sm !text-gray-600">
                After editing this page in the library, refresh Benny's copy so
                students see your changes now — or leave it for the weekly sync.
              </Text>
              {reingest.message && (
                <Text
                  className={
                    reingest.status === "error"
                      ? "!mt-1 !text-sm !text-red-600"
                      : "!mt-1 !text-sm !text-gray-700"
                  }
                >
                  {reingest.message}
                </Text>
              )}
            </div>
          )}
        </Stack>
      </Modal.Body>
      <Modal.Footer>
        <Stack direction="horizontal" gap="md" justify="end">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSaveClick}
            disabled={!page}
            icon={<IconDeviceFloppy size={16} />}
          >
            Save
          </Button>
        </Stack>
      </Modal.Footer>
    </Modal>
  );
};

export default EditPanel;
