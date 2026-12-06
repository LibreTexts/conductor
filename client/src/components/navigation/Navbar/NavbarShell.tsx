import { useState, useRef, useEffect } from "react";
import { IconButton, VisuallyHidden } from "@libretexts/davis-react";
import { IconMenu2, IconX } from "@tabler/icons-react";
import { Link } from "react-router-dom";
import Launchpad from "../Launchpad";

interface NavbarShellProps {
  /** Resolved img src for the logo. */
  logoSrc: string;
  /** React Router path the logo links to (e.g. "/home", "/", "/store"). */
  logoLinkTo: string;
  /** VisuallyHidden accessible label for the logo link. */
  logoLabel: string;
  /** Optional text rendered beside the logo (e.g. "| Support Center"). */
  logoLockupText?: string;
  /** Rendered in the left cluster after the logo, hidden on mobile. */
  desktopNavItems?: React.ReactNode;
  /** Rendered in the right cluster, hidden on mobile. */
  desktopActions?: React.ReactNode;
  /** Content of the mobile drawer. Must be provided for each context — no fallback. */
  mobileDrawerItems?: React.ReactNode;
  /** id for the drawer element and the hamburger's aria-controls. */
  mobileDrawerId?: string;
}

/**
 * Pure layout frame for all app navbars. Owns only the hamburger open/close
 * state; all context-specific content is injected via slot props from
 * Navbar/index.tsx.
 */
const NavbarShell: React.FC<NavbarShellProps> = ({
  logoSrc,
  logoLinkTo,
  logoLabel,
  logoLockupText,
  desktopNavItems,
  desktopActions,
  mobileDrawerItems,
  mobileDrawerId = "mobile-nav-drawer",
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const hamburgerRef = useRef<HTMLButtonElement>(null);

  // Return focus to hamburger when the mobile drawer closes (WCAG SC 2.4.3)
  useEffect(() => {
    if (!menuOpen) hamburgerRef.current?.focus();
  }, [menuOpen]);

  // The drawer only unmounts on click — nothing closes it if the viewport is
  // resized past the desktop breakpoint (e.g. un-maximizing/dragging wider)
  // while it's open, so it can end up rendered alongside the desktop nav.
  // `nav:hidden` only hides it visually; explicitly closing it here also
  // drops it from the DOM and keeps the two in sync with the same "nav"
  // breakpoint (--breakpoint-nav, 1500px) the desktop nav itself uses.
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1500px)");
    const handleChange = (e: MediaQueryListEvent | MediaQueryList) => {
      if (e.matches) setMenuOpen(false);
    };
    handleChange(query);
    query.addEventListener("change", handleChange);
    return () => query.removeEventListener("change", handleChange);
  }, []);

  return (
    <div style={{ position: "relative" }}>
      {/* Top bar — always visible */}
      <div className="flex flex-row items-center justify-between px-2 sm:px-4 h-[60px] w-full bg-white border-b border-gray-300">
        {/* Left: Launchpad + Logo + Desktop nav links */}
        <div className="flex flex-row items-center gap-2 min-w-0 overflow-hidden">
          <Launchpad />
          <Link
            to={logoLinkTo}
            className="flex items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <img src={logoSrc} alt="" className="max-h-[44px] w-auto max-w-[min(150px,40vw)]" />
            {logoLockupText ? (
              <h1 className="text-xl! font-semibold text-nowrap hidden sm:inline mt-0.5! p-0! ml-0!">
                <span aria-hidden="true" className="mx-2 font-light text-gray-400">|</span>
                {logoLockupText}
              </h1>
            ) : (
              <VisuallyHidden>{logoLabel}</VisuallyHidden>
            )}
          </Link>
          {desktopNavItems && (
            // role="list" restores the list semantics Chromium drops from a
            // flex/grid <ul> in the accessibility tree (SC 1.3.1).
            <ul
              role="list"
              className="hidden nav:flex flex-row items-center ml-4 gap-2 list-none m-0 p-0"
            >
              {desktopNavItems}
            </ul>
          )}
        </div>

        {/* Right: Desktop actions + Hamburger (mobile only) */}
        <div className="flex flex-row items-center gap-4 flex-shrink-0">
          {desktopActions && (
            // role="list" restores the list semantics Chromium drops from a
            // flex/grid <ul> in the accessibility tree (SC 1.3.1).
            <ul
              role="list"
              className="hidden nav:flex flex-row items-center gap-4 list-none m-0 p-0"
            >
              {desktopActions}
            </ul>
          )}
          {mobileDrawerItems && (
            <IconButton
              data-testid="navigation-toggle"
              ref={hamburgerRef}
              icon={menuOpen ? <IconX /> : <IconMenu2 />}
              aria-label={
                menuOpen ? "Close navigation menu" : "Open navigation menu"
              }
              aria-expanded={menuOpen}
              aria-controls={mobileDrawerId}
              variant="ghost"
              size="md"
              className="nav:hidden min-w-[44px] max-h-[44px]"
              onClick={() => setMenuOpen((prev) => !prev)}
            />
          )}
        </div>
      </div>

      {/* Mobile drawer */}
      {menuOpen && mobileDrawerItems && (
        <ul
          id={mobileDrawerId}
          // role="list" restores the list semantics Chromium drops from a
          // flex/grid <ul> in the accessibility tree (SC 1.3.1).
          role="list"
          className="nav:hidden bg-white w-full px-4 py-4 shadow-xl flex flex-col gap-3 border-t border-neutral-100 overflow-y-auto max-h-[calc(100vh-60px)] list-none"
          style={{ position: "absolute", top: "100%", left: 0 }}
        >
          {mobileDrawerItems}
        </ul>
      )}
    </div>
  );
};

export default NavbarShell;
