import type { License } from "../types/Misc.js";
import { licenseHasVersion } from "./license-versions.js";

/**
 * Shape of the `license` object as it appears on Pressbooks REST resources
 * (book metadata, parts, chapters, front/back matter). Every field is optional
 * because Pressbooks instances may configure the license incompletely.
 *
 * Example:
 *   { "code": "CC BY",
 *     "name": "CC BY (Attribution)",
 *     "url":  "https://creativecommons.org/licenses/by/4.0/" }
 */
export interface PressbooksLicense {
  code?: string;
  name?: string;
  url?: string;
}

type LicenseKey =
  | "ccby"
  | "ccbysa"
  | "ccbync"
  | "ccbyncsa"
  | "ccbynd"
  | "ccbyncnd"
  | "cc0"
  | "publicdomain"
  | "gnugpl"
  | "gnufdl"
  | "arr"
  | "ck12";

export interface ParsedPressbooksLicense {
  key?: LicenseKey;
  /** Name exactly as the project license picker (LibreOne) lists it. */
  name?: string;
  /** Dotted version, e.g. "4.0". */
  version?: string;
  url?: string;
}

/**
 * Picker name, page-content footer tag, and entry in the shared
 * license/version table for each license. The footer has no separate CC0 value
 * and calls the GPL `gnu`.
 */
const LICENSES: Record<LicenseKey, { name: string; tag: string; table: string }> = {
  ccby: { name: "CC BY", tag: "ccby", table: "ccby" },
  ccbysa: { name: "CC BY-SA", tag: "ccbysa", table: "ccbysa" },
  ccbync: { name: "CC BY-NC", tag: "ccbync", table: "ccbync" },
  ccbyncsa: { name: "CC BY-NC-SA", tag: "ccbyncsa", table: "ccbyncsa" },
  ccbynd: { name: "CC BY-ND", tag: "ccbynd", table: "ccbynd" },
  ccbyncnd: { name: "CC BY-NC-ND", tag: "ccbyncnd", table: "ccbyncnd" },
  cc0: { name: "CC0", tag: "publicdomain", table: "publicdomain" },
  publicdomain: { name: "Public Domain", tag: "publicdomain", table: "publicdomain" },
  gnugpl: { name: "GNU GPL", tag: "gnu", table: "gnugpl" },
  gnufdl: { name: "GNU FDL", tag: "gnufdl", table: "gnufdl" },
  arr: { name: "All Rights Reserved", tag: "arr", table: "arr" },
  ck12: {
    name: "CK-12 Foundation Curriculum Materials License",
    tag: "ck12",
    table: "ck12",
  },
};

/** Pressbooks codes and names, lowercased with punctuation removed. */
const ALIASES = new Map<string, LicenseKey>([
  ...(Object.keys(LICENSES) as LicenseKey[]).map(
    (key): [string, LicenseKey] => [key, key],
  ),
  ["ccbyndnc", "ccbyncnd"], // order used by CC 1.0 URLs
  ["cczero", "cc0"],
  ["gpl", "gnugpl"],
  ["gnu", "gnugpl"],
  ["fdl", "gnufdl"],
  ["gfdl", "gnufdl"],
  ["allrightsreserved", "arr"],
]);

const MAX_ADDITIONAL_TERMS = 500;
/** "4.0", or "4-0" as WordPress slugs write it. */
const VERSION = /(?:^|[^\d])(\d)[.-](\d)(?!\d)/;

const isCC = (key?: LicenseKey): boolean => !!key?.startsWith("ccby");

const cleanText = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

function versionFromText(text: string): string | undefined {
  const m = text.match(VERSION);
  return m ? `${m[1]}.${m[2]}` : undefined;
}

/**
 * Match a code or display name, e.g. "cc-by", "CC BY 3.0",
 * "CC BY (Attribution)" or "Attribution 4.0 International (CC BY 4.0)".
 */
function keyFromText(text: string): LicenseKey | undefined {
  const candidates = [
    text,
    text.replace(/\s*\([^)]*\)\s*$/, ""),
    text.match(/\(([^)]*)\)\s*$/)?.[1] ?? "",
  ];
  for (const candidate of candidates) {
    const slug = candidate
      .toLowerCase()
      .replace(/[\s-]*v?\d[.-]\d\s*$/, "")
      .replace(/[^a-z0-9]/g, "");
    const key = ALIASES.get(slug);
    if (key) return key;
  }
  return undefined;
}

function parseLicenseURL(raw: string): { key?: LicenseKey; version?: string } {
  const url = raw.toLowerCase();

  const cc = url.match(
    /creativecommons\.org\/licenses\/([a-z-]+)(?:\/(\d\.\d))?(?=[/?#]|$)/,
  );
  if (cc) {
    return { key: ALIASES.get(`cc${cc[1].replace(/-/g, "")}`), version: cc[2] };
  }
  if (/creativecommons\.org\/(?:publicdomain\/zero|public-domain\/cc0)/.test(url)) {
    return { key: "cc0" };
  }
  if (/creativecommons\.org\/public-?domain/.test(url)) {
    return { key: "publicdomain" };
  }

  const gnu = url.match(
    /gnu\.org\/(?:licenses|copyleft)\/(?:old-licenses\/)?(gpl|fdl)(?:-(\d\.\d))?/,
  );
  if (gnu) {
    return { key: gnu[1] === "gpl" ? "gnugpl" : "gnufdl", version: gnu[2] };
  }

  // Pressbooks gives custom licenses this same URL plus "#<slug>"; those are
  // not All Rights Reserved.
  if (/choosealicense\.com\/no-license\/?$/.test(url)) return { key: "arr" };
  if (/ck-?12/.test(url)) return { key: "ck12" };
  return {};
}

/** Wrap a license given as a bare string, which may be its URL or its code. */
export function licenseFromString(value: string): PressbooksLicense | undefined {
  const text = value.trim();
  if (!text) return undefined;
  return /^https?:\/\//i.test(text) ? { url: text } : { code: text };
}

/** Work out the license type and version from whatever Pressbooks supplied. */
export function parsePressbooksLicense(
  license?: PressbooksLicense | null,
): ParsedPressbooksLicense {
  const code = cleanText(license?.code);
  const name = cleanText(license?.name);
  const rawURL = cleanText(license?.url);
  // Scraped value that ends up in a link: accept web addresses only.
  const url = /^https?:\/\//i.test(rawURL) ? rawURL : undefined;

  const fromURL = url ? parseLicenseURL(url) : {};
  const textKey = keyFromText(code) ?? keyFromText(name);
  const key = textKey ?? fromURL.key;
  if (!key) return { url };

  let version: string | undefined;
  if (key === "cc0") {
    version = "1.0"; // the only version of CC0
  } else {
    version =
      (fromURL.key === key ? fromURL.version : undefined) ??
      versionFromText(name) ??
      versionFromText(code);
    if (!version) {
      // Pressbooks defines its built-in CC codes as the 4.0 licenses. A type
      // known only from a URL has no such guarantee, so it stays unversioned.
      if (textKey && isCC(key)) version = "4.0";
      else if (key === "gnugpl") version = "3.0";
      else if (key === "gnufdl") version = "1.3";
    } else if (!licenseHasVersion(LICENSES[key].table, version.replace(".", ""))) {
      version = undefined;
    }
  }

  return { key, name: LICENSES[key].name, version, url };
}

/** What could not be determined about a license Pressbooks did supply, if anything. */
export function describeLicenseProblem(
  license?: PressbooksLicense | null,
): string | undefined {
  const label =
    cleanText(license?.name) || cleanText(license?.code) || cleanText(license?.url);
  if (!label) return undefined;
  const { key, version } = parsePressbooksLicense(license);
  if (!key) return `Unrecognized license "${label}"`;
  if (isCC(key) && !version) return `Could not determine the version of license "${label}"`;
  return undefined;
}

/**
 * MindTouch tags for the CXOne page-content footer, which expects no dashes in
 * the type and no dot in the version: ["license:ccby", "licenseversion:40"].
 */
export function toLicenseTags(license?: PressbooksLicense | null): string[] {
  const { key, version } = parsePressbooksLicense(license);
  if (!key) return [];
  const tags = [`license:${LICENSES[key].tag}`];
  // The footer shows CC0 as public domain, which has no version.
  if (version && key !== "cc0") {
    tags.push(`licenseversion:${version.replace(".", "")}`);
  }
  return tags;
}

/** The project's source license; `bookURL` is the public address of the book. */
export function toProjectLicense(
  license: PressbooksLicense | null | undefined,
  bookURL: string,
): License | undefined {
  const { key, name, version, url } = parsePressbooksLicense(license);
  // The picker can't show a custom license, so keep its name where a person
  // reviewing the project will see it.
  const customName = key
    ? ""
    : cleanText(license?.name) || cleanText(license?.code);
  if (!key && !customName && !url) return undefined;

  return {
    ...(name && { name }),
    ...(version && { version }),
    ...(url && { url }),
    sourceURL: bookURL,
    ...(customName && {
      additionalTerms: customName.slice(0, MAX_ADDITIONAL_TERMS),
    }),
  };
}
