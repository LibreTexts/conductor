import { useEffect, useRef, useState } from "react";
import classNames from "classnames";
import { Select } from "@libretexts/davis-react";
import { IconAlertCircle } from "@tabler/icons-react";
interface SectionNavProps {
  sections: { id: string; label: string }[];
  invalidSections?: Set<string>;
  /** Accessible name of the desktop nav landmark. */
  ariaLabel: string;
}

const NO_INVALID = new Set<string>();

/** Scrolls to a section and moves focus to it, so keyboard users land there too. */
const goToSection = (id: string) => {
  const el = document.getElementById(id);
  if (!el) return;
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  el.focus({ preventScroll: true });
  window.history.replaceState(window.history.state, "", `#${id}`);
};

/**
 * In-page links to each section of a project page (Properties, Team). A sticky
 * list from `lg` up, and a "Jump to section" select below that.
 */
const SectionNav = ({
  sections,
  invalidSections = NO_INVALID,
  ariaLabel,
}: SectionNavProps) => {
  const [current, setCurrent] = useState<string>(sections[0]?.id ?? "");
  // While a nav click's smooth scroll runs, keep the clicked section current.
  const clickLock = useRef(false);
  const idleTimer = useRef<number>();
  const releaseWhenIdle = () => {
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => (clickLock.current = false), 150);
  };

  useEffect(() => {
    // Current = the last section whose top passed the upper fifth of the viewport.
    // At the page bottom the last section wins, since short trailing sections never reach that line.
    const update = () => {
      if (clickLock.current) return releaseWhenIdle();
      const line = window.innerHeight * 0.2;
      let next = sections[0]?.id ?? "";
      for (const s of sections) {
        const top = document.getElementById(s.id)?.getBoundingClientRect().top;
        if (top !== undefined && top <= line) next = s.id;
      }
      const atBottom =
        window.scrollY > 0 &&
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      if (atBottom && sections.length > 0) next = sections[sections.length - 1].id;
      setCurrent(next);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.clearTimeout(idleTimer.current);
    };
  }, [sections]);

  const select = (id: string) => {
    clickLock.current = true;
    releaseWhenIdle();
    setCurrent(id);
    goToSection(id);
  };

  // Sections render after the project loads, too late for the browser's own jump to a URL hash.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (sections.some((s) => s.id === id)) select(id);
  }, []);

  return (
    <>
      <div className="lg:hidden">
        <Select
          name="properties-jump"
          label="Jump to section"
          placeholder="Choose a section…"
          options={sections.map((s) => ({
            value: s.id,
            label: invalidSections.has(s.id) ? `${s.label} (has errors)` : s.label,
          }))}
          value=""
          onChange={(e) => e.target.value && select(e.target.value)}
        />
      </div>
      <nav aria-label={ariaLabel} className="max-lg:hidden">
        <ul className="sticky top-6 m-0 flex list-none flex-col gap-0.5 p-0">
          {sections.map((s) => {
            const isCurrent = current === s.id;
            const hasError = invalidSections.has(s.id);
            return (
              <li key={s.id}>
                <a
                  href={`#${s.id}`}
                  aria-current={isCurrent ? "location" : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    select(s.id);
                  }}
                  className={classNames(
                    "flex items-center justify-between gap-2 rounded-md border-l-2 px-3 py-2 text-sm no-underline!",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500",
                    isCurrent
                      ? "border-primary-500 bg-primary-50 font-medium text-primary-700"
                      : "border-transparent text-gray-700 hover:bg-surface-hover hover:text-gray-900"
                  )}
                >
                  <span>{s.label}</span>
                  {hasError && (
                    <>
                      <IconAlertCircle size={16} aria-hidden="true" className="shrink-0 text-danger-600" />
                      <span className="sr-only">(has errors)</span>
                    </>
                  )}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
};

export default SectionNav;
