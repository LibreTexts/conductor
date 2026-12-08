import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import SectionNav from "./SectionNav";

const SECTIONS = [
  { id: "a", label: "A" },
  { id: "b", label: "B" },
  { id: "c", label: "C" },
];
const tops: Record<string, number> = {};

function renderNav() {
  return render(
    <>
      <SectionNav sections={SECTIONS} ariaLabel="Test sections" />
      {SECTIONS.map((s) => (
        <section
          key={s.id}
          id={s.id}
          tabIndex={-1}
          ref={(el) => {
            if (el) el.getBoundingClientRect = () => ({ top: tops[s.id] }) as DOMRect;
          }}
        />
      ))}
    </>
  );
}

function scrollTo(y: number, pageHeight: number) {
  Object.defineProperty(window, "scrollY", { value: y, configurable: true });
  Object.defineProperty(document.documentElement, "scrollHeight", { value: pageHeight, configurable: true });
  act(() => {
    window.dispatchEvent(new Event("scroll"));
  });
}

const currentLink = () =>
  screen.getByRole("navigation", { name: "Test sections" }).querySelector('[aria-current="location"]');

beforeEach(() => {
  Object.assign(tops, { a: 500, b: 900, c: 1000 });
  Element.prototype.scrollIntoView = () => {};
  window.innerHeight = 1000;
});

describe("SectionNav", () => {
  it("marks the last section current at the page bottom, even if its top never reaches the line", () => {
    renderNav();
    Object.assign(tops, { a: 50, b: 400, c: 600 });
    scrollTo(100, 1100);
    expect(currentLink()).toHaveTextContent("C");
  });

  it("keeps a clicked section current while its scroll runs", () => {
    renderNav();
    fireEvent.click(screen.getByRole("link", { name: "B" }));
    Object.assign(tops, { a: 50, b: 400, c: 600 });
    scrollTo(100, 1100);
    expect(currentLink()).toHaveTextContent("B");
  });

  it("scrolls to the section named in the URL hash on load", () => {
    window.history.replaceState(null, "", "#c");
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    renderNav();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(currentLink()).toHaveTextContent("C");
    window.history.replaceState(null, "", "#");
  });
});
