import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type MouseEvent } from "react";

type Position = { right: number; bottom: number };

/** Drag only the launcher; open its panel at the same anchor, fitted to the viewport. */
export function useDraggableLauncher(collapsed: boolean) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const [fittedPosition, setFittedPosition] = useState<Position | null>(null);
  const [dragging, setDragging] = useState(false);
  const gesture = useRef<{ id: number; x: number; y: number; start: Position } | null>(null);
  const suppressClick = useRef(false);

  function clamp(next: Position): Position {
    const bounds = anchorRef.current?.getBoundingClientRect();
    const maxRight = Math.max(12, window.innerWidth - (bounds?.width || 64) - 12);
    const maxBottom = Math.max(12, window.innerHeight - (bounds?.height || 64) - 12);
    return { right: Math.min(maxRight, Math.max(12, next.right)), bottom: Math.min(maxBottom, Math.max(12, next.bottom)) };
  }

  useLayoutEffect(() => {
    if (!collapsed) {
      gesture.current = null;
      setDragging(false);
    }
    // Fit the rendered panel without overwriting the owl's preferred position.
    const keepVisible = () => setFittedPosition(previous => {
      if (!position) return null;
      const next = clamp(position);
      return next.right === previous?.right && next.bottom === previous?.bottom ? previous : next;
    });
    keepVisible();
    window.addEventListener("resize", keepVisible);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(keepVisible);
    if (anchorRef.current) observer?.observe(anchorRef.current);
    return () => { window.removeEventListener("resize", keepVisible); observer?.disconnect(); };
  }, [collapsed, position]);

  const endGesture = (event: PointerEvent<HTMLButtonElement>) => {
    if (gesture.current?.id !== event.pointerId) return;
    gesture.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return {
    anchorRef,
    style: (position ? fittedPosition || position : undefined) as CSSProperties | undefined,
    dragProps: {
      "data-dragging": dragging,
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (!collapsed || event.button !== 0 || event.isPrimary === false) return;
        const bounds = anchorRef.current?.getBoundingClientRect();
        if (!bounds) return;
        suppressClick.current = false;
        gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY,
          start: { right: window.innerWidth - bounds.right, bottom: window.innerHeight - bounds.bottom } };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        const current = gesture.current;
        if (!current || current.id !== event.pointerId) return;
        const dx = event.clientX - current.x, dy = event.clientY - current.y;
        if (!suppressClick.current && Math.hypot(dx, dy) < 6) return;
        suppressClick.current = true;
        setDragging(true);
        setPosition(clamp({ right: current.start.right - dx, bottom: current.start.bottom - dy }));
      },
      onPointerUp: endGesture,
      onPointerCancel: endGesture,
      onLostPointerCapture: endGesture,
      onClickCapture(event: MouseEvent<HTMLButtonElement>) {
        if (suppressClick.current && event.detail !== 0) {
          event.preventDefault();
          event.stopPropagation();
        }
        suppressClick.current = false;
      },
    },
  };
}
