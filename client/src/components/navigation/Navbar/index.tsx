import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import withUserStateDependency from "../../../enhancers/withUserStateDependency.jsx";
import { useTypedSelector } from "../../../state/hooks.js";
import NavbarShell from "./NavbarShell.js";
import EnvironmentBanner from "../EnvironmentBanner.js";
import useClientConfig from "../../../hooks/useClientConfig.js";
import useH5PAuthoringEnabled from "../../../hooks/useH5PAuthoringEnabled.js";
import { Button, Link as DavisLink } from "@libretexts/davis-react";
import { NavbarContext } from "../../../types/index.js";
import {
  IconLifebuoy,
  IconShoppingCart,
  IconTicket,
} from "@tabler/icons-react";
import UserDropdown from "../UserDropdown.js";
import AboutOrgLink from "../AboutOrgLink.js";
import DonateLink from "../DonateLink.js";
import AccountRequestLink from "../AccountRequestLink.js";
import StoreLink from "../StoreLink.js";
import CommonsList from "../CommonsList.js";
import SupportDropdown from "../SupportDropdown.js";
import UserAuthButton from "../UserAuthButton.js";
import SearchForm from "./SearchForm.js";
import { useCart } from "../../../context/CartContext.js";
import SwitchApp from "../SwitchApp.jsx";
import { COMMONS_PATHS } from "../../../Platform.js";

// ─── Conductor nav items ──────────────────────────────────────────────────────
const menuItemBase =
  "flex items-center shrink-0 whitespace-nowrap px-2.5 py-2 text-base font-medium transition-colors min-h-[44px] " +
  "hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const menuItemActive = "text-primary font-semibold border-b-2 border-primary";
const menuItemInactive = "text-text hover:text-primary";
const navLinkNowrapStyle: React.CSSProperties = {
  whiteSpace: "nowrap",
  flexShrink: 0,
};

interface ConductorNavItemsProps {
  activeItem: string;
  setActiveItem: React.Dispatch<React.SetStateAction<string>>;
}

/**
 * Groups a cluster of action buttons/dropdowns (Support, Commons, Conductor
 * System, etc.) onto one horizontal, wrapping row within the mobile drawer,
 * instead of each stacking on its own line like the primary nav links do.
 */
const MobileActionRow: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <li className="w-full">
    <div className="flex flex-row flex-wrap items-center gap-3">{children}</div>
  </li>
);

const ConductorNavItems: React.FC<ConductorNavItemsProps> = ({
  activeItem,
  setActiveItem,
}) => {
  // My H5P stays hidden until authoring opens on this deployment, so
  // production shows no empty list before the Studio import.
  const h5pAuthoringEnabled = useH5PAuthoringEnabled();
  const isSuperAdmin = useTypedSelector(
    (state) => state.user?.isSuperAdmin === true
  );
  return (
    <>
      <li className="shrink-0" style={navLinkNowrapStyle}>
        <Link
          to="/home"
          style={navLinkNowrapStyle}
          className={`${menuItemBase} ${activeItem === "home" ? menuItemActive : menuItemInactive}`}
          aria-current={activeItem === "home" ? "page" : undefined}
          onClick={() => setActiveItem("home")}
        >
          Home
        </Link>
      </li>
      <li className="shrink-0" style={navLinkNowrapStyle}>
        <Link
          to="/projects"
          style={navLinkNowrapStyle}
          className={`${menuItemBase} ${activeItem === "projects" ? menuItemActive : menuItemInactive}`}
          aria-current={activeItem === "projects" ? "page" : undefined}
          onClick={() => setActiveItem("projects")}
        >
          My Projects
        </Link>
      </li>
      {h5pAuthoringEnabled && (
        <li className="shrink-0" style={navLinkNowrapStyle}>
          <Link
            to="/h5p"
            style={navLinkNowrapStyle}
            className={`${menuItemBase} ${activeItem === "h5p" ? menuItemActive : menuItemInactive}`}
            aria-current={activeItem === "h5p" ? "page" : undefined}
            onClick={() => setActiveItem("h5p")}
          >
            My H5P
          </Link>
        </li>
      )}
      <li className="shrink-0" style={navLinkNowrapStyle}>
        <Link
          to="/tasks"
          style={navLinkNowrapStyle}
          className={`${menuItemBase} ${activeItem === "tasks" ? menuItemActive : menuItemInactive}`}
          aria-current={activeItem === "tasks" ? "page" : undefined}
          onClick={() => setActiveItem("tasks")}
        >
          My Tasks
        </Link>
      </li>
      <li className="shrink-0" style={navLinkNowrapStyle}>
        <Link
          to="/alerts"
          style={navLinkNowrapStyle}
          className={`${menuItemBase} ${activeItem === "alerts" ? menuItemActive : menuItemInactive}`}
          aria-current={activeItem === "alerts" ? "page" : undefined}
          onClick={() => setActiveItem("alerts")}
        >
          My Alerts
        </Link>
      </li>
      {isSuperAdmin && (
        <li className="shrink-0" style={navLinkNowrapStyle}>
          <Link
            to="/insights"
            style={navLinkNowrapStyle}
            className={`${menuItemBase} ${activeItem === "insights" ? menuItemActive : menuItemInactive}`}
            aria-current={activeItem === "insights" ? "page" : undefined}
            onClick={() => setActiveItem("insights")}
          >
            Insights
          </Link>
        </li>
      )}
    </>
  );
};

/**
 * Single navbar orchestrator for all app contexts (conductor, commons, store, support).
 * Resolves logo props, owns per-context state, composes named slot content, and
 * delegates layout to NavbarShell. All context branching lives here so NavbarShell
 * remains a stable, context-agnostic layout frame.
 */
const Navbar: React.FC<{}> = () => {
  const location = useLocation();

  const user = useTypedSelector((state) => state.user);
  const org = useTypedSelector((state) => state.org);
  const { productCount } = useCart();
  const { isProduction } = useClientConfig();

  const [context, setContext] = useState<NavbarContext>("conductor");
  const [activeItem, setActiveItem] = useState("");

  // Determine context
  useEffect(() => {
    const pathname = location.pathname;
    if (pathname.startsWith("/store")) {
      setContext("store");
    }
    else if (
      pathname.startsWith("/support") ||
      pathname === "/insight" ||
      pathname.startsWith("/insight/")
    ) {
      setContext("support");
    }
    else if (pathname === "/" || COMMONS_PATHS.some((path) => pathname.startsWith(path))) {
      setContext("commons");
    } else {
      setContext("conductor");
    }
  }, [location.pathname]);

  // Conductor: sync active nav item with route changes.
  useEffect(() => {
    if (context !== "conductor") return;
    const p = location.pathname;
    if (p.includes("/home")) setActiveItem("home");
    else if (p.includes("/projects")) setActiveItem("projects");
    else if (p.startsWith("/h5p")) setActiveItem("h5p");
    else if (p.includes("/tasks")) setActiveItem("tasks");
    else if (p.includes("/alerts")) setActiveItem("alerts");
    else if (p.startsWith("/insights")) setActiveItem("insights");
    else setActiveItem("");
  }, [location, context]);

  // Conductor only: suppress the navbar for unauthenticated users.
  if (context === "conductor") {
    if (location.pathname.endsWith("/analytics") && !user.isAuthenticated) {
      // TODO: Render as a limited CommonsNavbar instead of returning null
      return null;
    }
    if (!user.isAuthenticated) return null;
  }

  const getLogoSrc = () => {
    if (context === "conductor") {
      if (org.mediumLogo && org.orgID !== "libretexts") {
        return org.mediumLogo;
      }
      return "https://cdn.libretexts.net/Logos/conductor_full.png";
    }

    if (context === "commons") {
      if (org.mediumLogo && org.orgID !== "libretexts") {
        return org.mediumLogo;
      }
      return "https://cdn.libretexts.net/Logos/commons_full.png";
    }

    return "https://cdn.libretexts.net/Logos/libretexts_full.png"; // fallback to LibreTexts full logo
  }

  const getLogoLockupText = () => {
    if (context === "support") {
      return "Support Center";
    }
    if (context === "store") {
      return "Store";
    }
    return undefined;
  }

  const getLogoLinkTo = () => {
    if (context === "conductor") {
      return "/home";
    }
    if (context === "commons") {
      return "/";
    }
    if (context === "support") {
      return "/support";
    }
    if (context === "store") {
      return "/store";
    }
    return "/";
  }

  const getLogoLabel = () => {
    if (context === "conductor") {
      return `${org.shortName ?? org.name} Conductor Home`;
    }

    if (context === "commons") {
      return `${org.name} Commons — Catalog Home`;
    }
    if (context === "support") {
      return "LibreTexts Support Center Home";
    }
    if (context === "store") {
      return "LibreTexts Store Home";
    }
    return "LibreTexts Home";
  }

  // ── Slot composition ──────────────────────────────────────────────────────
  let desktopNavItems: React.ReactNode = null;
  let desktopActions: React.ReactNode = null;
  let mobileDrawerItems: React.ReactNode = null;
  let mobileDrawerId = "mobile-nav-drawer";

  switch (context) {
    case "conductor": {
      desktopNavItems = (
        <ConductorNavItems activeItem={activeItem} setActiveItem={setActiveItem} />
      );
      desktopActions = (
        <>
          <li><SearchForm context="conductor" /></li>
          <li><SupportDropdown /></li>
          <li><SwitchApp user={user} parent="conductor" /></li>
          <li><UserAuthButton user={user} /></li>
        </>
      );
      mobileDrawerItems = (
        <>
          <ConductorNavItems activeItem={activeItem} setActiveItem={setActiveItem} />
          <li><SearchForm context="conductor" /></li>
          <MobileActionRow>
            <SupportDropdown />
            <SwitchApp user={user} parent="conductor" />
            <UserAuthButton user={user} />
          </MobileActionRow>
        </>
      );
      break;
    }

    case "commons": {
      const libretextsOnly = org.orgID === "libretexts";
      desktopActions = (
        <>
          <li><AboutOrgLink org={org} /></li>
          {org.accessibilityStatement && (
            <li>
              <DavisLink href="/accessibility-statement" underline="hover">
                {org.name} Accessibility Statement
              </DavisLink>
            </li>
          )}
          {libretextsOnly && (
            <>
              <li><DonateLink /></li>
              <li><AccountRequestLink /></li>
              <li><StoreLink /></li>
            </>
          )}
          <li><SupportDropdown /></li>
          {libretextsOnly && <li><CommonsList /></li>}
          <li><SwitchApp user={user} parent="commons" /></li>
          <li><UserAuthButton user={user} /></li>
        </>
      );
      mobileDrawerItems = (
        <>
          <li><AboutOrgLink org={org} /></li>
          {org.accessibilityStatement && (
            <li>
              <DavisLink href="/accessibility-statement" underline="hover">
                {org.name} Accessibility Statement
              </DavisLink>
            </li>
          )}
          {libretextsOnly && (
              <>
                <DonateLink />
                <AccountRequestLink />
                <StoreLink />
              </>
          )}
          <MobileActionRow>
            <SupportDropdown />
            {libretextsOnly && <CommonsList />}
            <SwitchApp user={user} parent="commons" />
            <UserAuthButton user={user} />
          </MobileActionRow>
        </>
      );
      break;
    }

    case "support": {
      desktopActions = (
        <>
          <li><SearchForm context="support" /></li>
          <li><SwitchApp user={user} parent="support" /></li>
          {user.isSupport || user.isHarvester ? (
            <li>
              <Button
                onClick={() => window.location.href = "/support/dashboard"}
                variant="primary"
                icon={<IconTicket />}
              >
                Staff Dashboard
              </Button>
            </li>
          ) : (
            <>
              <li><UserAuthButton user={user} /></li>
              <li>
                <Button
                  as={Link}
                  to="/support/contact"
                  variant="outline"
                  icon={<IconLifebuoy />}
                >
                  Contact Support
                </Button>
              </li>
            </>
          )}
          {user.uuid && <li><UserDropdown /></li>}
        </>
      );
      mobileDrawerItems = (
        <>
          <li><SearchForm context="support" /></li>
          <MobileActionRow>
            <SwitchApp user={user} parent="support" />
            {user.isSupport || user.isHarvester ? (
              <Button
                onClick={() => window.location.href = "/support/dashboard"}
                variant="primary"
                icon={<IconTicket />}
              >
                Staff Dashboard
              </Button>
            ) : (
              <>
                <UserAuthButton user={user} />
                <Button
                  as={Link}
                  to="/support/contact"
                  variant="outline"
                  icon={<IconLifebuoy />}
                >
                  Contact Support
                </Button>
              </>
            )}
            {user.uuid && <UserDropdown />}
          </MobileActionRow>
        </>
      );
      break;
    }

    case "store": {
      desktopActions = (
        <>
          <li><SearchForm context="store" /></li>
          <li>
            <Link
              to="/store/cart"
              className="flex items-center gap-2 text-base font-medium text-text hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <IconShoppingCart size={20} />
              Cart ({productCount})
            </Link>
          </li>
          <li><SwitchApp user={user} parent="conductor" /></li>
          <li><UserAuthButton user={user} /></li>
        </>
      );
      mobileDrawerItems = (
        <>
          <li><SearchForm context="store" /></li>
          <MobileActionRow>
            <Link
              to="/store/cart"
              className="flex items-center gap-2 text-base font-medium text-text hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <IconShoppingCart size={20} />
              Cart ({productCount})
            </Link>
            <SwitchApp user={user} parent="conductor" />
            <UserAuthButton user={user} />
          </MobileActionRow>
        </>
      );
      break;
    }
  }

  return (
    <header
      className="w-full bg-white flex flex-col"
      style={{
        minHeight: isProduction ? "60px" : "100px",
        height: "auto",
        overflow: "visible",
        position: "relative",
        zIndex: 20,
      }}
    >
      <EnvironmentBanner />
      <nav
        aria-label="Main navigation"
        className="w-full flex-1 flex flex-col justify-center"
        style={{ overflow: "visible" }}
      >
        <NavbarShell
          logoSrc={getLogoSrc()}
          logoLinkTo={getLogoLinkTo()}
          logoLabel={getLogoLabel()}
          logoLockupText={getLogoLockupText()}
          desktopNavItems={desktopNavItems}
          desktopActions={desktopActions}
          mobileDrawerItems={mobileDrawerItems}
          mobileDrawerId={mobileDrawerId}
        />
      </nav>
    </header>
  );
};

export default withUserStateDependency(Navbar);
