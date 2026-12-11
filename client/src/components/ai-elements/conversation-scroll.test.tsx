import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConversationScroll } from "./conversation-scroll";

afterEach(cleanup);

function measure(container: HTMLElement, top: number) {
  const viewport = container.firstElementChild!.firstElementChild as HTMLDivElement;
  Object.defineProperties(viewport, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 300 },
  });
  viewport.scrollTop = top;
  viewport.scrollTo = vi.fn();
  fireEvent.scroll(viewport);
  return viewport;
}

it("shows a jump button away from the bottom and scrolls only its own viewport", () => {
  const { container } = render(<ConversationScroll resetKey="session"><p>Messages</p></ConversationScroll>);
  const viewport = measure(container, 100);
  fireEvent.click(screen.getByRole("button", { name: "Jump to latest message" }));
  expect(viewport.scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "smooth" });
  viewport.scrollTop = 700;
  fireEvent.scroll(viewport);
  expect(screen.queryByRole("button", { name: "Jump to latest message" })).not.toBeInTheDocument();
});

it("does not pull a reader down when new content arrives, but follows once at the bottom", () => {
  const { container, rerender } = render(<ConversationScroll resetKey="session" followOutput><p>First</p></ConversationScroll>);
  const viewport = measure(container, 100);
  rerender(<ConversationScroll resetKey="session" followOutput><p>New message</p></ConversationScroll>);
  expect(viewport.scrollTop).toBe(100);
  viewport.scrollTop = 700;
  fireEvent.scroll(viewport);
  rerender(<ConversationScroll resetKey="session" followOutput><p>Another message</p></ConversationScroll>);
  expect(viewport.scrollTop).toBe(1000);
});

it("resets the Insights scroll position when switching sessions", () => {
  const { container, rerender } = render(<ConversationScroll resetKey="one"><p>First session</p></ConversationScroll>);
  const viewport = measure(container, 500);
  rerender(<ConversationScroll resetKey="two"><p>Second session</p></ConversationScroll>);
  expect(viewport.scrollTop).toBe(0);
});
