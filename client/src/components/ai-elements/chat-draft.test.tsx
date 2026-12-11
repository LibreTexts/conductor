import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ChatDraft, useChatDraft } from "./chat-draft";

afterEach(cleanup);

it("typing updates only the composer, and sends the latest draft without rendering history", () => {
  let parentRenders = 0, transcriptRenders = 0, composerRenders = 0, sent = "";
  function Transcript() { transcriptRenders++; return <div>Long conversation with Markdown and traces</div>; }
  function Chat() {
    parentRenders++;
    const draft = useChatDraft();
    return <><Transcript /><ChatDraft draft={draft}>{({ field, hasText }) => { composerRenders++; return <>
      <input aria-label="Draft" {...field} />
      <button disabled={!hasText} onClick={() => { sent = draft.get(); draft.set(""); }}>Send</button>
    </>; }}</ChatDraft></>;
  }
  render(<Chat />);
  for (let i = 1; i <= 100; i++) fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "x".repeat(i) } });
  expect(screen.getByLabelText("Draft")).toHaveValue("x".repeat(100));
  expect(parentRenders).toBe(1);
  expect(transcriptRenders).toBe(1);
  expect(composerRenders).toBe(2); // Initial empty state, then enabled send button.
  fireEvent.click(screen.getByText("Send"));
  expect(sent).toBe("x".repeat(100));
  expect(screen.getByLabelText("Draft")).toHaveValue("");
  expect(screen.getByText("Send")).toBeDisabled();
});

it("retains hidden drafts and supports voice append, error restore, and explicit clear", () => {
  let draft!: ReturnType<typeof useChatDraft>;
  function Chat({ visible }: { visible: boolean }) {
    draft = useChatDraft();
    return visible ? <ChatDraft draft={draft}>{({ field }) => <input aria-label="Draft" {...field} />}</ChatDraft> : null;
  }
  const view = render(<Chat visible />);
  act(() => draft.set("Typed"));
  view.rerender(<Chat visible={false} />);
  act(() => draft.set(previous => `${previous} and spoken`));
  view.rerender(<Chat visible />);
  expect(screen.getByLabelText("Draft")).toHaveValue("Typed and spoken");
  act(() => draft.set("Restored after error"));
  expect(screen.getByLabelText("Draft")).toHaveValue("Restored after error");
  act(() => draft.set(""));
  expect(screen.getByLabelText("Draft")).toHaveValue("");
});
