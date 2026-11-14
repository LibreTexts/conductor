export interface ScreenContextSnapshot {
  pathname: string;
  pageTitle: string;
  activeSection?: string;
  routeParams?: Record<string, string>;
  visibleText: string;
}

const MAX_VISIBLE_TEXT_CHARS = 4000; // ~1,000 tokens ceiling

function isElementVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (
    el.closest(".benny-widget-anchor") ||
    el.closest("#support-widget-container") ||
    el.closest(".sr-only") ||
    el.getAttribute("aria-hidden") === "true" ||
    el.hasAttribute("hidden")
  ) {
    return false;
  }
  const style = window.getComputedStyle(el);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    style.opacity === "0" ||
    (style.width === "1px" && style.height === "1px")
  ) {
    return false;
  }
  return true;
}

function parseRouteParams(pathname: string): Record<string, string> {
  const params: Record<string, string> = {};
  const projectMatch = pathname.match(/^\/projects\/([A-Za-z0-9]{10})(?:\/|$)/);
  if (projectMatch) params.projectID = projectMatch[1];

  const commonsProjMatch = pathname.match(
    /^\/commons-project\/([A-Za-z0-9]{10})(?:\/|$)/
  );
  if (commonsProjMatch) params.projectID = commonsProjMatch[1];

  const bookMatch = pathname.match(/^\/book\/([^/]+)(?:\/|$)/);
  if (bookMatch) params.bookID = bookMatch[1];

  const ticketMatch = pathname.match(/^\/support\/ticket\/([^/]+)(?:\/|$)/);
  if (ticketMatch) params.ticketID = ticketMatch[1];

  return params;
}

/**
 * Zero-dependency native browser DOM extractor.
 * Walks only visible semantic elements inside `#main-content` (plus any open modal),
 * strips noise/hidden elements, masks sensitive inputs, and enforces a strict ~1,000-token cap.
 */
export function extractCurrentScreenContext(): ScreenContextSnapshot {
  const pathname = window.location.pathname + window.location.search;
  const pageTitle = document.title || "LibreTexts Conductor";
  const routeParams = parseRouteParams(window.location.pathname);

  // Detect active tab if present
  const activeTabEl = document.querySelector(
    'main [role="tab"][aria-selected="true"], main .ui.menu .active.item'
  );
  const activeSection = activeTabEl?.textContent?.trim().slice(0, 120);

  const roots: Element[] = [];
  // Prefer any open modal/dialog first so modal content isn't missed
  document.querySelectorAll('[role="dialog"]').forEach((dlg) => {
    if (isElementVisible(dlg)) {
      roots.push(dlg);
    }
  });
  const mainEl = document.getElementById("main-content") || document.querySelector("main");
  if (mainEl) {
    roots.push(mainEl);
  }

  const lines: string[] = [];
  let charCount = 0;

  const pushLine = (raw: string) => {
    const cleaned = raw.replace(/\s+/g, " ").trim();
    if (!cleaned || cleaned.length < 2) return;
    if (lines[lines.length - 1] === cleaned) return;
    if (charCount + cleaned.length > MAX_VISIBLE_TEXT_CHARS) return;
    lines.push(cleaned);
    charCount += cleaned.length + 1;
  };

  for (const root of roots) {
    if (charCount >= MAX_VISIBLE_TEXT_CHARS) break;

    // Walk semantic block/interactive elements in DOM order
    const candidates = root.querySelectorAll(
      "h1, h2, h3, h4, tr, li, p, [role='tab'][aria-selected='true'], .comment, .header, label, input, textarea, select"
    );

    for (const el of Array.from(candidates)) {
      if (charCount >= MAX_VISIBLE_TEXT_CHARS) break;
      if (!isElementVisible(el)) continue;

      const tag = el.tagName.toLowerCase();

      if (tag === "input" || tag === "textarea" || tag === "select") {
        const inp = el as HTMLInputElement;
        if (inp.type === "password" || inp.type === "hidden") continue;
        const val = inp.value?.trim();
        if (val) {
          const label =
            inp.getAttribute("aria-label") ||
            inp.getAttribute("placeholder") ||
            inp.name ||
            "Field";
          pushLine(`[${label}]: ${val.slice(0, 200)}`);
        }
        continue;
      }

      if (tag === "tr") {
        const cells = Array.from(el.querySelectorAll("th, td"))
          .map((c) => (c.textContent || "").replace(/\s+/g, " ").trim())
          .filter(Boolean);
        if (cells.length > 0) {
          pushLine(`| ${cells.join(" | ")} |`);
        }
        continue;
      }

      // Skip container elements whose text will already be captured by nested child p/li/tr
      if (
        (tag === "li" || el.classList.contains("comment")) &&
        el.querySelectorAll("p, tr, h1, h2, h3, h4").length > 1
      ) {
        continue;
      }

      const text = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (!text) continue;

      if (tag === "h1" || tag === "h2") {
        pushLine(`## ${text}`);
      } else if (tag === "h3" || tag === "h4") {
        pushLine(`### ${text}`);
      } else if (tag === "li") {
        pushLine(`• ${text.slice(0, 350)}`);
      } else {
        pushLine(text.slice(0, 500));
      }
    }

    // Fallback if page uses non-standard divs instead of semantic tags
    if (lines.length < 3 && root instanceof HTMLElement) {
      const clone = root.cloneNode(true) as HTMLElement;
      clone
        .querySelectorAll(
          ".benny-widget-anchor, script, style, svg, [aria-hidden='true'], .sr-only"
        )
        .forEach((n) => n.remove());
      const rawFallback = (clone.innerText || clone.textContent || "")
        .split("\n")
        .map((l) => l.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      for (const l of rawFallback) {
        if (charCount >= MAX_VISIBLE_TEXT_CHARS) break;
        pushLine(l);
      }
    }
  }

  return {
    pathname,
    pageTitle,
    ...(activeSection ? { activeSection } : {}),
    ...(Object.keys(routeParams).length > 0 ? { routeParams } : {}),
    visibleText: lines.join("\n").slice(0, MAX_VISIBLE_TEXT_CHARS),
  };
}
