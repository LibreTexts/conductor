import licenseCompatibility from "../../shared/license-compatibility.json";

/**
 * The license compatibility matrix shared with the client (see
 * `client/src/components/projects/Restacker/util.ts`), taken from the licensing
 * team's Restacker-License-Compatibility sheet. Both sides read the same JSON.
 *
 * Indexed [adapting][original]: may a work under the row license include or
 * adapt material under the column license? A cell is true/false, or names the
 * only version keys (e.g. "30" for 3.0) for which it may. Licenses it doesn't
 * list are unknown.
 */
type CompatibilityCell = boolean | { adapting: string[]; original: string[] };

const LICENSE_COMPATIBILITY_MATRIX = licenseCompatibility.matrix as Record<
  string,
  Record<string, CompatibilityCell>
>;

/** "4.0" or "40" → "40", the version-key form the matrix uses. */
const toVersionKey = (version: string) => version.replace(".", "");

/**
 * Whether a work under `keyAdapting` may include material under `keyOriginal`.
 * Versions are in "4.0" form. Returns null when either license is unknown.
 * A missing version is reported separately, so it doesn't make a pair incompatible.
 *
 * This lookup is duplicated in the client's `areLicensesCompatible`
 * (client/src/components/projects/Restacker/util.ts), which the Restacker table and
 * "Suggest Fixes" use. Both read the same shared/license-compatibility.json; keep the two
 * lookups in step when changing either.
 */
export function areLicenseKeysCompatible(
  keyAdapting: string,
  versionAdapting: string | undefined,
  keyOriginal: string,
  versionOriginal: string | undefined,
): boolean | null {
  const cell = LICENSE_COMPATIBILITY_MATRIX[keyAdapting]?.[keyOriginal];
  if (cell === undefined) {
    // The CK-12 license only combines with itself, even with an unlisted license.
    if (keyAdapting === "ck12" || keyOriginal === "ck12") return false;
    return null;
  }
  if (cell === false) return false;
  if (!versionAdapting || !versionOriginal) return true;

  if (cell === true) {
    return parseFloat(versionAdapting) >= parseFloat(versionOriginal);
  }
  return (
    cell.adapting.includes(toVersionKey(versionAdapting)) &&
    cell.original.includes(toVersionKey(versionOriginal))
  );
}
