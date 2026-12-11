import { IconButton } from "@libretexts/davis-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { IconArrowDown } from "@tabler/icons-react";

// Keeps the jump control outside the scroll viewport so it stays reachable.
export function ConversationScroll({ children, resetKey, followOutput = false, className = "", contentClassName = "" }: {
  children: ReactNode; resetKey: string | null; followOutput?: boolean;
  className?: string; contentClassName?: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(followOutput);
  const [showJump, setShowJump] = useState(false);

  const updatePosition = () => {
    const node = viewport.current;
    if (!node) return;
    const away = node.scrollHeight - node.clientHeight - node.scrollTop > 80;
    following.current = !away;
    setShowJump(away);
  };

  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    following.current = followOutput;
    node.scrollTop = followOutput ? node.scrollHeight : 0;
    updatePosition();
  }, [resetKey, followOutput]);

  useLayoutEffect(() => {
    const node = viewport.current;
    const body = content.current;
    if (!node || !body) return;
    const resize = () => {
      if (followOutput && following.current) node.scrollTop = node.scrollHeight;
      updatePosition();
    };
    resize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    observer.observe(body);
    return () => observer.disconnect();
  }, [followOutput]);

  // Also covers content updates in browsers without ResizeObserver.
  useLayoutEffect(() => {
    if (followOutput && following.current && viewport.current) {
      viewport.current.scrollTop = viewport.current.scrollHeight;
    }
    updatePosition();
  }, [children, followOutput]);

  const jump = () => {
    const node = viewport.current;
    if (!node) return;
    following.current = true;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    node.scrollTo({ top: node.scrollHeight, behavior: reduceMotion ? "auto" : "smooth" });
  };

  return <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
    <div ref={viewport} onScroll={updatePosition} className={`min-h-0 flex-1 overflow-y-auto ${className}`}>
      <div ref={content} className={`flex min-h-full flex-col ${contentClassName}`}>{children}</div>
    </div>
    {showJump && <IconButton variant="ghost" size="sm" type="button" aria-label="Jump to latest message" title="Jump to latest message" onClick={jump}
      className="absolute bottom-3 left-1/2 z-10 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 shadow-md transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" icon={<IconArrowDown size={18} aria-hidden="true" />} />}
  </div>;
}
