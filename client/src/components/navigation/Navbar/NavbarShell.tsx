import { useState, useRef, useEffect, useLayoutEffect } from "react";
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
 * Layout frame for all app navbars. Measures the desktop contents and owns
 * the hamburger open/close state; all context-specific content is injected via slot props from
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
  const [isDesktopFit, setIsDesktopFit] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const brandRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLUListElement>(null);
  const actionsRef = useRef<HTMLUListElement>(null);
  const hamburgerRef = useRef<HTMLButtonElement>(null);
  const wasMenuOpen = useRef(false);

  // Return focus only after closing the drawer, not on initial page load.
  useEffect(() => {
    if (wasMenuOpen.current && !menuOpen) hamburgerRef.current?.focus();
    wasMenuOpen.current = menuOpen;
  }, [menuOpen]);

  useLayoutEffect(() => {
    const bar = barRef.current;
    const brand = brandRef.current;
    if (!bar || !brand) return;
    const checkFit = () => {
      const style = getComputedStyle(bar);
      const available = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const widthWithMargins = (element: HTMLElement | null) => {
        if (!element) return 0;
        const css = getComputedStyle(element);
        return element.getBoundingClientRect().width + parseFloat(css.marginLeft) + parseFloat(css.marginRight);
      };
      // Hidden lists keep their intrinsic widths, so expanding does not change
      // the measurement and cause the navbar to oscillate at the threshold.
      const required = brand.getBoundingClientRect().width
        + (navRef.current ? widthWithMargins(navRef.current) + parseFloat(getComputedStyle(brand.parentElement!).columnGap) : 0)
        + (actionsRef.current ? widthWithMargins(actionsRef.current) + parseFloat(style.columnGap) : 0);
      const fits = required <= available;
      setIsDesktopFit(fits);
      if (fits) setMenuOpen(false);
    };
    checkFit();
    const observer = new ResizeObserver(checkFit);
    [bar, brand, navRef.current, actionsRef.current].forEach((element) => {
      if (element) observer.observe(element);
    });
    // Also catches responsive padding changes when a parent constrains width.
    window.addEventListener("resize", checkFit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", checkFit);
    };
  }, [desktopNavItems, desktopActions, logoSrc, logoLockupText]);

  useLayoutEffect(() => {
    [navRef.current, actionsRef.current].forEach((element) => {
      element?.toggleAttribute("inert", !isDesktopFit);
    });
  }, [isDesktopFit, desktopNavItems, desktopActions]);

  // Keep a single mounted copy of each desktop control for measurement. A
  // clipped, inert wrapper prevents hidden controls from scrolling the page,
  // receiving keyboard focus, or appearing in the accessibility tree.
  const measurementStyle: React.CSSProperties | undefined = isDesktopFit ? undefined : {
    position: "absolute", width: 0, height: 0, overflow: "hidden", visibility: "hidden",
  };

  return (
    <div style={{ position: "relative" }}>
      {/* Top bar — always visible */}
      <div ref={barRef} className="flex flex-row items-center justify-between gap-3 px-2 sm:px-4 h-[60px] w-full bg-white border-b border-gray-300">
        {/* Left: Launchpad + Logo + Desktop nav links */}
        <div className="flex flex-row items-center gap-2 min-w-0 shrink-0">
          <div ref={brandRef} className="flex items-center gap-2 shrink-0">
            <Launchpad />
            <Link
              to={logoLinkTo}
              className="flex items-center shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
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
          </div>
          {desktopNavItems && (
            <div style={measurementStyle} aria-hidden={!isDesktopFit || undefined}>
              <ul
                ref={navRef}
                role="list"
                className="flex flex-row flex-nowrap items-center ml-3 gap-1.5 list-none m-0 p-0 shrink-0"
                style={{ whiteSpace: "nowrap", width: "max-content" }}
              >
                {desktopNavItems}
              </ul>
            </div>
          )}
        </div>

        {/* Right: Desktop actions + Hamburger (mobile only) */}
        <div className="flex flex-row items-center gap-3 flex-shrink-0">
          {desktopActions && (
            <div style={measurementStyle} aria-hidden={!isDesktopFit || undefined}>
              <ul
                ref={actionsRef}
                role="list"
                className="flex flex-row flex-nowrap items-center gap-3 list-none m-0 p-0 shrink-0"
                style={{ whiteSpace: "nowrap", width: "max-content" }}
              >
                {desktopActions}
              </ul>
            </div>
          )}
          {mobileDrawerItems && !isDesktopFit && (
            <IconButton
              ref={hamburgerRef}
              icon={menuOpen ? <IconX /> : <IconMenu2 />}
              aria-label={
                menuOpen ? "Close navigation menu" : "Open navigation menu"
              }
              aria-expanded={menuOpen}
              aria-controls={mobileDrawerId}
              variant="ghost"
              size="md"
              className="min-w-[44px] max-h-[44px]"
              onClick={() => setMenuOpen((prev) => !prev)}
            />
          )}
        </div>
      </div>

      {/* Mobile drawer */}
      {menuOpen && mobileDrawerItems && !isDesktopFit && (
        <ul
          id={mobileDrawerId}
          // role="list" restores the list semantics Chromium drops from a
          // flex/grid <ul> in the accessibility tree (SC 1.3.1).
          role="list"
          className="bg-white w-full px-4 py-4 shadow-xl flex flex-col gap-3 border-t border-neutral-100 overflow-y-auto max-h-[calc(100vh-60px)] list-none"
          style={{ position: "absolute", top: "100%", left: 0 }}
        >
          {mobileDrawerItems}
        </ul>
      )}
    </div>
  );
};

export default NavbarShell;
