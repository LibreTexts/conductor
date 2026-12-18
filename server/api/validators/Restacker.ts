import { z } from "zod";
import {
  LICENSE_KEYS,
  LICENSE_VERSIONS,
} from "../../util/license-versions.js";

/** A versioned license without a valid version is flagged non-compliant, so reject it up front. */
const hasRequiredLicenseVersion = (body: { license: string; version?: string }) => {
  const allowed = LICENSE_VERSIONS[body.license];
  return !allowed || (!!body.version && allowed.includes(body.version));
};

/**
 * Every license the picker offers, plus "" (the "Clear..." option, which
 * removes the page's license). The value becomes a `license:<key>` tag on a
 * live library page, so nothing outside this list is accepted.
 */
const licenseSchema = z
  .string()
  .refine((value) => value === "" || LICENSE_KEYS.includes(value), {
    message: "Unknown license.",
  });

/**
 * Drops a version sent with a license that isn't issued in versions (e.g. one
 * left over from an earlier selection), so it can't become a stray
 * `licenseversion:` tag.
 */
const dropUnusedVersion = <T extends { license: string; version?: string }>(
  body: T,
): T => (LICENSE_VERSIONS[body.license] ? body : { ...body, version: undefined });

const licenseVersionError = {
  message: "This license requires a valid version.",
  path: ["version"],
};


export const GetRestackerPageSchema = z.object({
  params: z.object({
    projectID: z.string().length(10),
  }),
});

export const UpdateRestackerLicenseSchema = z.object({
  params: z.object({
    projectID: z.string().length(10),
  }),
  body: z.object({
    pageID: z.string().min(1),
    /** "book" sets the book license, kept on the book's main page apart from its own. */
    field: z.enum(["page", "book"]).optional(),
    license: licenseSchema,
    version: z.string().optional(),
    force: z.boolean().optional(),
  })
    .refine(hasRequiredLicenseVersion, licenseVersionError)
    .transform(dropUnusedVersion),
});

export const BulkUpdateRestackerLicenseSchema = z.object({
  params: z.object({
    projectID: z.string().length(10),
  }),
  body: z.object({
    pageIDs: z.array(z.string().min(1)).min(1).max(5000),
    license: licenseSchema,
    version: z.string().optional(),
  })
    .refine(hasRequiredLicenseVersion, licenseVersionError)
    .transform(dropUnusedVersion),
});

/** One license to write; "" (clear) isn't accepted when applying a plan. */
const planLicenseFields = {
  license: z.string().refine((value) => LICENSE_KEYS.includes(value), {
    message: "Unknown license.",
  }),
  version: z.string().optional(),
};

const planLicenseSchema = z
  .object(planLicenseFields)
  .refine(hasRequiredLicenseVersion, licenseVersionError)
  .transform(dropUnusedVersion);

const planAssignmentSchema = z
  .object({ pageID: z.string().min(1), ...planLicenseFields })
  .refine(hasRequiredLicenseVersion, licenseVersionError)
  .transform(dropUnusedVersion);

export const ApplyRestackerLicensePlanSchema = z.object({
  params: z.object({
    projectID: z.string().length(10),
  }),
  body: z
    .object({
      /** New book (cover page) license, written after every page. */
      book: planLicenseSchema.optional(),
      assignments: z
        .array(planAssignmentSchema)
        .max(5000),
    })
    .refine((body) => !!body.book || body.assignments.length > 0, {
      message: "The plan changes nothing.",
      path: ["assignments"],
    }),
});

export const RestackerReloadSchema = z.object({
  params: z.object({
    projectID: z.string().length(10),
  }),
  body: z
    .object({
      mode: z.enum(["content", "page"]).optional(),
    })
    .optional(),
});
