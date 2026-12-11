import { useState, useSyncExternalStore, useRef, useLayoutEffect, useCallback, type ReactNode, type ChangeEvent } from "react";

type DraftValue = string | ((previous: string) => string);

/** A per-chat draft. Only the composer subscribes, so typing never renders
 * the transcript, Markdown, traces, or approval cards. It survives a hidden
 * composer and can still receive voice transcripts and failed-send restores. */
export function useChatDraft() {
  return useState(() => {
    let value = "";
    const listeners = new Set<() => void>();
    return {
      get: () => value,
      set: (next: DraftValue) => {
        const updated = typeof next === "function" ? next(value) : next;
        if (updated === value) return;
        value = updated;
        listeners.forEach(listener => listener());
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
  })[0];
}

type DraftField = HTMLInputElement | HTMLTextAreaElement;
interface DraftBinding {
  defaultValue: string;
  ref: (node: DraftField | null) => void;
  onChange: (event: ChangeEvent<DraftField>) => void;
}

export function ChatDraft({ draft, children }: {
  draft: ReturnType<typeof useChatDraft>;
  children: (binding: { field: DraftBinding; hasText: boolean }) => ReactNode;
}) {
  const input = useRef<DraftField | null>(null);
  const syncField = useCallback(() => {
    // Programmatic clears/restores/voice updates still update the field. During
    // normal typing its DOM value already matches; don't touch the caret.
    if (input.current && input.current.value !== draft.get()) input.current.value = draft.get();
  }, [draft]);
  const attachField = useCallback((node: DraftField | null) => {
    input.current = node;
    syncField();
  }, [syncField]);
  useLayoutEffect(() => draft.subscribe(syncField), [draft, syncField]);
  const hasText = useSyncExternalStore(draft.subscribe, () => !!draft.get().trim(), () => false);
  // The browser edits the text directly. React only updates the send button
  // when emptiness changes, rather than rendering Davis controls per character.
  return <>{children({ hasText, field: {
    ref: attachField, defaultValue: draft.get(),
    onChange: event => draft.set(event.target.value),
  } })}</>;
}
