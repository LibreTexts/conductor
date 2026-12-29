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
  /** Code, name and link point to different licenses, so the type needs a check. */
  conflict?: boolean;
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
  ["ccpdm", "publicdomain"],
  ["publicdomainmark", "publicdomain"],
  ["gpl", "gnugpl"],
  ["gnu", "gnugpl"],
  ["fdl", "gnufdl"],
  ["gfdl", "gnufdl"],
  ["allrightsreserved", "arr"],
  ["ck12foundationcurriculummaterials", "ck12"],
]);

/** Spelled-out license names reduced to the short forms above, in order. */
const SHORT_FORMS: [RegExp, string][] = [
  [/general public licen[sc]e/g, "gpl"],
  [/free documentation licen[sc]e/g, "fdl"],
  [/creative commons/g, "cc"],
  [/public domain dedication|public licen[sc]e|or later/g, ""],
  [/\b(?:international|unported|generic|universal|licen[sc]e)\b/g, ""],
  [/attribution/g, "by"],
  [/non-?commercial/g, "nc"],
  [/share-?alike/g, "sa"],
  [/no-?deriv(?:ative)?s/g, "nd"],
];

/** Longest license text read or stored; matches the project's Additional Terms limit. */
const MAX_TEXT = 500;
/** "4.0", or "4-0" as WordPress slugs write it. */
const VERSION = /(?<!\d)(\d)[.-](\d)(?!\.?\d)/;
/** "v3", as in "GPLv3". */
const MAJOR_VERSION = /v(\d)(?![\d.-])/i;

const isCC = (key?: LicenseKey): boolean => !!key?.startsWith("ccby");

/** CC0 and public domain share a tag, so naming both is not a disagreement. */
const disagree = (a?: LicenseKey, b?: LicenseKey): boolean =>
  !!a && !!b && LICENSES[a].tag !== LICENSES[b].tag;

const cleanText = (value: unknown): string =>
  typeof value === "string" ? value.trim().slice(0, MAX_TEXT) : "";

function versionFromText(text: string): string | undefined {
  const full = text.match(VERSION);
  if (full) return `${full[1]}.${full[2]}`;
  const major = text.match(MAJOR_VERSION);
  return major ? `${major[1]}.0` : undefined;
}

/**
 * Match a code or display name, e.g. "cc-by", "CC BY 3.0",
 * "CC BY (Attribution)" or "Attribution 4.0 International (CC BY 4.0)".
 */
function keyFromText(text: string): LicenseKey | undefined {
  const open = text.endsWith(")") ? text.lastIndexOf("(") : -1;
  const candidates =
    open === -1 ? [text] : [text, text.slice(0, open), text.slice(open + 1, -1)];
  for (const candidate of candidates) {
    let slug = candidate
      .toLowerCase()
      .replace(/v?(?<!\d)\d[.-]\d(?!\.?\d)/g, "")
      .replace(/v\d(?!\d)/g, "");
    for (const [pattern, short] of SHORT_FORMS) slug = slug.replace(pattern, short);
    const key = ALIASES.get(slug.replace(/[^a-z0-9]/g, ""));
    if (key) return key;
  }
  return undefined;
}

/**
 * A scraped value as a web address, or undefined. Completes links written
 * without "https:". Anything else, such as "javascript:", is refused because
 * the result is shown as a link.
 */
function toWebURL(value: unknown): string | undefined {
  let text = typeof value === "string" ? value.trim() : "";
  if (text.startsWith("//")) text = `https:${text}`;
  else if (/^(?:www\.)?creativecommons\.org\//i.test(text)) text = `https://${text}`;
  return /^https?:\/\//i.test(text) && URL.canParse(text) ? text : undefined;
}

function parseLicenseURL(raw: string): { key?: LicenseKey; version?: string } {
  const { hostname, pathname, hash } = new URL(raw);
  const path = pathname.toLowerCase();

  switch (hostname.replace(/^www\./, "")) {
    case "creativecommons.org": {
      const cc = path.match(/^\/licenses\/([a-z-]+)(?:\/(\d\.\d))?(?=\/|$)/);
      if (cc) {
        return { key: ALIASES.get(`cc${cc[1].replace(/-/g, "")}`), version: cc[2] };
      }
      if (/^\/(?:publicdomain\/zero|public-domain\/cc0)(?:\/|$)/.test(path)) {
        return { key: "cc0" };
      }
      if (/^\/public-?domain(?:\/|$)/.test(path)) return { key: "publicdomain" };
      return {};
    }
    case "gnu.org": {
      const gnu = path.match(
        /^\/(?:licenses|copyleft)\/(?:old-licenses\/)?(gpl|fdl)(?:-(\d\.\d))?(?:-standalone)?(?=[./]|$)/,
      );
      if (!gnu) return {};
      return { key: gnu[1] === "gpl" ? "gnugpl" : "gnufdl", version: gnu[2] };
    }
    case "choosealicense.com":
      // Pressbooks gives custom licenses this same URL plus "#<slug>"; those
      // are not All Rights Reserved.
      return /^\/no-license\/?$/.test(path) && !hash ? { key: "arr" } : {};
    case "ck12.org":
    case "ck12info.org":
      return { key: "ck12" };
    default:
      return {};
  }
}

/** Wrap a license given as a bare string, which may be its URL or its code. */
function licenseFromString(value: string): PressbooksLicense | undefined {
  const text = value.trim();
  if (!text) return undefined;
  return toWebURL(text) ? { url: text } : { code: text };
}

/** The book's license terms, by WordPress term ID and by lowercase slug. */
export interface LicenseTerms {
  byId: Map<number, PressbooksLicense>;
  bySlug: Map<string, PressbooksLicense>;
}

/**
 * Normalize any shape Pressbooks uses to express a license.
 *
 *   - missing or empty  → undefined
 *   - number            → term with that ID
 *   - string            → term with that slug, else read as a URL or code
 *   - array             → first entry we recognize, else the first one present
 *                         (Pressbooks allows only one license per post)
 *   - object            → itself, with gaps filled from the matching term
 *
 * An ID with no known term still returns a license: the item declares one, so
 * it must not look the same as an item that declares none.
 */
export function resolveLicense(
  input: unknown,
  terms: LicenseTerms,
): PressbooksLicense | undefined {
  if (typeof input === "number") {
    return (
      terms.byId.get(input) ??
      (input > 0 ? { name: `Pressbooks license #${input}` } : undefined)
    );
  }
  if (typeof input === "string") {
    return terms.bySlug.get(input.trim().toLowerCase()) ?? licenseFromString(input);
  }
  if (Array.isArray(input)) {
    const found = input
      .map((entry) => resolveLicense(entry, terms))
      .filter((l): l is PressbooksLicense => l != null);
    return found.find((l) => parsePressbooksLicense(l).key) ?? found[0];
  }
  if (input && typeof input === "object") {
    const obj = input as PressbooksLicense;
    const term = [obj.code, obj.name]
      .map((v) => terms.bySlug.get(cleanText(v).toLowerCase()))
      .find((v) => v != null);
    if (!term) return obj;
    return {
      code: obj.code || term.code,
      name: obj.name || term.name,
      url: obj.url || term.url,
    };
  }
  return undefined;
}

/** Work out the license type and version from whatever Pressbooks supplied. */
export function parsePressbooksLicense(
  license?: PressbooksLicense | null,
): ParsedPressbooksLicense {
  const code = cleanText(license?.code);
  const name = cleanText(license?.name);
  const url = toWebURL(license?.url);

  const fromURL = url ? parseLicenseURL(url) : {};
  const codeKey = keyFromText(code);
  const nameKey = keyFromText(name);
  const key = codeKey ?? nameKey ?? fromURL.key;
  if (!key) return { url };

  const conflict = disagree(key, nameKey) || disagree(key, fromURL.key);

  let version: string | undefined;
  if (key === "cc0") {
    version = "1.0"; // the only version of CC0
  } else if (!conflict) {
    // With a conflict, a stated version may belong to the other license.
    version = fromURL.version ?? versionFromText(name) ?? versionFromText(code);
    if (!version) {
      // Pressbooks defines its built-in CC codes as the 4.0 licenses. A type
      // known only from a URL has no such guarantee, so it stays unversioned.
      if (isCC(key) && (codeKey || nameKey)) version = "4.0";
      else if (key === "gnugpl") version = "3.0";
      else if (key === "gnufdl") version = "1.3";
    } else if (!licenseHasVersion(LICENSES[key].table, version.replace(".", ""))) {
      version = undefined;
    }
  }

  return {
    key,
    name: LICENSES[key].name,
    version,
    url,
    ...(conflict && { conflict }),
  };
}

/** What could not be determined about a license Pressbooks did supply, if anything. */
export function describeLicenseProblem(
  license?: PressbooksLicense | null,
): string | undefined {
  const label =
    cleanText(license?.name) || cleanText(license?.code) || cleanText(license?.url);
  if (!label) return undefined;
  const { key, version, url, conflict } = parsePressbooksLicense(license);
  if (!key) return `Unrecognized license "${label}"`;
  if (conflict) {
    const sources = [cleanText(license?.code), cleanText(license?.name), url].filter(Boolean);
    return `Conflicting license information (${sources.join(", ")})`;
  }
  if (isCC(key) && !version) return `Could not determine the version of license "${label}"`;
  return undefined;
}

/**
 * MindTouch tags for the CXOne page-content footer, which expects no dashes in
 * the type and no dot in the version: ["license:ccby", "licenseversion:40"].
 * Conflicting information gets no tags, since picking a side could grant
 * permissions the author never gave.
 */
export function toLicenseTags(license?: PressbooksLicense | null): string[] {
  const { key, version, conflict } = parsePressbooksLicense(license);
  if (!key || conflict) return [];
  const tags = [`license:${LICENSES[key].tag}`];
  // The footer shows CC0 as public domain, which has no version.
  if (version && key !== "cc0") {
    tags.push(`licenseversion:${version.replace(".", "")}`);
  }
  return tags;
}

/**
 * License tags for a part, chapter or front/back matter page. As in
 * Pressbooks, a page with no license of its own inherits the book's. One whose
 * license we can't identify gets no license tag: inheriting could grant
 * permissions its author never gave.
 */
export function toPageLicenseTags(
  license: PressbooksLicense | null | undefined,
  bookLicenseTags: string[],
): string[] {
  const tags = toLicenseTags(license);
  if (tags.length > 0 || describeLicenseProblem(license)) return tags;
  return bookLicenseTags;
}

/** The project's source license; `bookURL` is the public address of the book. */
export function toProjectLicense(
  license: PressbooksLicense | null | undefined,
  bookURL: string,
): License | undefined {
  const { key, name, version, url, conflict } = parsePressbooksLicense(license);
  // The picker can't show a custom license, so keep its name where a person
  // reviewing the project will see it.
  const customName = key
    ? ""
    : cleanText(license?.name) || cleanText(license?.code);
  if (!key && !customName && !url) return undefined;

  return {
    // On conflict, a person must pick.
    ...(name && !conflict && { name }),
    ...(version && !conflict && { version }),
    ...(url && { url }),
    sourceURL: bookURL,
    ...(customName && { additionalTerms: customName }),
  };
}
