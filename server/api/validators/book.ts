import { z } from "zod";
import { checkBookIDFormat, isValidLicense } from "../../util/bookutils.js";
import conductorErrors from "../../conductor-errors.js";
import { isHttpUrl } from "../../util/sanitize-text.js";
import {
  isKnownLicense,
  isKnownLicenseVersionKey,
  licenseHasVersion,
} from "../../util/license-versions.js";

/**
 * A glossary link. It is rendered as an `href`, so only absolute http(s) URLs
 * are allowed — `z.string().url()` alone accepts `javascript:` URLs.
 */
const glossaryLinkSchema = z
  .string()
  .max(2000)
  .refine(isHttpUrl, { message: "Link must be an http:// or https:// URL." });

/**
 * A glossary term's source license. Mirrors the client's picker, which reads
 * the same shared table, so "mixed" is accepted where `isValidLicense` would
 * reject it. An empty value clears the license.
 */
const glossaryLicenseSchema = z
  .string()
  .max(300)
  .refine((value) => value === "" || isKnownLicense(value), {
    message: conductorErrors.err1,
  });

/**
 * Version key of a glossary term's source license, e.g. "40" for 4.0; empty
 * clears it. Which versions a given license allows is checked on the body,
 * since that needs the license too.
 */
const glossaryLicenseVersionSchema = z
  .string()
  .max(10)
  .refine((value) => value === "" || isKnownLicenseVersionKey(value), {
    message: "Unknown license version.",
  });

/**
 * A version is only ever stored alongside the license it belongs to: reject a
 * version the chosen license isn't issued in, and a version sent with no
 * license at all.
 */
const hasValidSourceVersion = (body: {
  source?: string;
  sourceVersion?: string;
}) => !body.sourceVersion || licenseHasVersion(body.source, body.sourceVersion);

const sourceVersionError = {
  message: "That version does not belong to the selected license.",
  path: ["sourceVersion"],
};

// Book ID format: library-pageid (e.g. "chem-123")
export const bookIDSchema = z.string().regex(/^[a-zA-Z]{2,12}-\d{1,12}$/, {
  message: "Book ID must be in the format 'library-pageid' (e.g. 'chem-123')",
});

export const createBookSchema = z.object({
  body: z.object({
    library: z.string().min(1).max(255), // library subdomain
    title: z.string().min(1).max(255),
    projectID: z.string().length(10),
  }),
});

export const getCommonsCatalogSchema = z.object({
  query: z.object({
    activePage: z.coerce.number().min(1).default(1),
    limit: z.coerce.number().min(1).default(10),
    seed: z.coerce.number().min(1).optional(),
    sort: z
      .union([z.literal("title"), z.literal("author"), z.literal("random")])
      .optional()
      .default("title"),
  }),
});

export const getCoverIdByUrlSchema = z.object({
  query: z.object({
    url: z
      .string()
      .url()
      .refine(
        (v) => {
          try {
            const u = new URL(v);
            return (
              (u.protocol === "https:" || u.protocol === "http:") &&
              /\.libretexts\.org$/i.test(u.hostname)
            );
          } catch {
            return false;
          }
        },
        { message: "URL must be an http(s) *.libretexts.org address." },
      ),
  }),
});

export const getMasterCatalogSchema = z.object({
  query: z.object({
    sort: z
      .union([z.literal("title"), z.literal("author"), z.literal("random")])
      .optional()
      .default("title"),
    search: z.string().min(1).optional(),
  }),
});

export const getWithBookIDParamSchema = z.object({
  params: z.object({
    bookID: z.string().refine(checkBookIDFormat, {
      message: conductorErrors.err1,
    }),
  }),
});

export const getWithBookIDBodySchema = z.object({
  body: z.object({
    bookID: z.string().refine(checkBookIDFormat, {
      message: conductorErrors.err1,
    }),
  }),
});

export const getBookFilesSchema = z.object({
  params: z.object({
    bookID: z.string().refine(checkBookIDFormat, {
      message: conductorErrors.err1,
    }),
    fileID: z.string().uuid().optional(),
  }),
});

export const downloadBookFileSchema = z.object({
  params: z.object({
    bookID: z.string().refine(checkBookIDFormat, {
      message: conductorErrors.err1,
    }),
    fileID: z.string().uuid(),
  }),
});

export const deleteBookSchema = z.intersection(
  z.object({
    query: z.object({
      deleteProject: z.coerce.boolean().optional(),
    }),
  }),
  getWithBookIDParamSchema,
);

// Uses the same ID format as getWithBookIDParamSchema
export const getWithPageIDParamSchema = z.object({
  params: z.object({
    pageID: z.string().refine(checkBookIDFormat, {
      message: conductorErrors.err1,
    }),
  }),
});

export const getWithPageIDParamAndCoverPageIDSchema = z.object({
  params: z.object({
    pageID: z.string().refine(checkBookIDFormat, {
      message: conductorErrors.err1,
    }),
  }),
  query: z.object({
    coverPageID: z.string().refine(checkBookIDFormat, {
      message: conductorErrors.err1,
    }),
  }),
});

export const updatePageDetailsSchema = z.object({
  params: z.object({
    pageID: z.string().refine(checkBookIDFormat, {
      message: conductorErrors.err1,
    }),
  }),
  body: z.object({
    summary: z.string().optional(),
    tags: z.array(z.string()).max(100).optional(),
  }),
  query: z.object({
    coverPageID: z.string().refine(checkBookIDFormat, {
      message: conductorErrors.err1,
    }),
  }),
});

// If a resource type is specified, the overwrite option must also be specified
const _resourceTypeSchema = z
  .object({
    generate: z.coerce.boolean(),
    overwrite: z.coerce.boolean(),
  })
  .optional();

// For AI-generated metadata
export const batchGenerateAIMetadataSchema = z.object({
  params: z.object({
    bookID: z.string().refine(checkBookIDFormat, {
      message: conductorErrors.err1,
    }),
  }),
  body: z
    .object({
      summaries: _resourceTypeSchema,
      tags: _resourceTypeSchema,
      alttext: _resourceTypeSchema,
    })
    .refine(
      (data) =>
        data.summaries?.generate ||
        data.tags?.generate ||
        data.alttext?.generate,
      {
        message:
          "At least one of 'summaries', 'tags', or 'alttext'  must be true",
      },
    ),
});

// Compare the same canonical ID against the TOC that CXOne will receive as a number.
const batchPageID = z.string()
  .regex(/^[1-9]\d*$/, "Expected a positive numeric page ID.")
  .refine((id) => Number.isSafeInteger(Number(id)), "Invalid page ID.");

function batchPages<T extends z.ZodType<{ id: string }>>(page: T) {
  return z.array(page).min(1).refine(
    (pages) => new Set(pages.map(({ id }) => id)).size === pages.length,
    "Duplicate page IDs are not allowed.",
  );
}

export const batchUpdateBookMetadataSchema = getWithBookIDParamSchema.extend({
  body: z.object({
    pages: batchPages(
      z.object({
        id: batchPageID,
        summary: z.string().max(550).optional(), // Technically anything past 500 is truncated by MindTouch, but allow for some buffer
        tags: z.array(z.string().max(255)).max(100).optional(),
      }),
    ),
  }),
});

export const bulkUpdatePageTagsSchema = getWithBookIDParamSchema.extend({
  body: z.object({
    pages: batchPages(z.object({
      id: batchPageID,
      tags: z.array(z.string()),
    })),
  }),
});

export const GeneratePageImagesAltTextSchema =
  getWithPageIDParamAndCoverPageIDSchema.merge(
    z.object({
      body: z.object({
        overwrite: z.coerce.boolean(),
      }),
    }),
  );


  export const importPressBooksBookSchema = z.object({
    body: z.object({
      library: z.string().min(1).max(255), // library subdomain
      // pressbooks book URL
      pbBookURL: z.string().trim().url({ message: "Invalid URL" }),
      title: z.string().min(1).max(255).optional(),
      projectID: z.string().length(10),
    }),
  });

  export const getPressbooksImportJobStatusSchema = z.object({
    params: z.object({
      jobID: z.string().min(1),
    }),
  });
  
  export const getActivePressbooksImportJobSchema = z.object({
    query: z.object({
      projectID: z.string().length(10),
    }),
  });

export const getGlossaryTermSearchSchema = z.object({
  query: z.object({
    term: z.string().min(1).max(20),
  }),
});

export const getWithCoverIDParamSchema = z.object({
  params: z.object({
    coverID: z.coerce.number().int().positive().max(999999999999),
    library: z.string().min(2).max(12),
  }),
});

export const deleteWithUsageIDParamSchema = z.object({
  params: z.object({
    usageID: z.string().min(10).max(10),
    pageID: z.coerce.number().int().positive().max(999999999999).optional(),
  }),
});


export const addWithCoverIDParamSchema = z.object({
  params: z.object({
    coverID: z.coerce.number().int().positive().max(999999999999),
    library: z.string().min(2).max(12),
  }),
  body: z.object({
    usageID: z.string().min(10).max(10).optional(),
    glossaryID: z.coerce.number().int().positive().optional(),
    bookId: z
      .string()
      .optional()
      .refine((bookId) => bookId === undefined || checkBookIDFormat(bookId), {
        message: conductorErrors.err1,
      }),
    pageId: z.coerce.number().int().positive().optional(),
    term: z.string().min(1).max(50),
    definition: z.string().min(1).max(1000),
    aliases: z.string().min(0).max(500).optional(),
    link: glossaryLinkSchema.optional(),
    source: glossaryLicenseSchema.optional(),
    sourceVersion: glossaryLicenseVersionSchema.optional(),
    author: z.string().max(500).optional(),
    imageSource: z.string().max(500).optional(),
    caption: z.string().max(500).optional(),
    altText: z.string().max(500).optional(),
    imageAuthor: z.string().max(500).optional(),
    removeImage: z.enum(["true", "false"]).transform((val) => val === "true").optional(),
    imageLicense: z.string().refine(isValidLicense, {
      message: conductorErrors.err1,
    }).optional(),
    italic: z.enum(["true", "false"]).transform((val) => val === "true").optional(),
  }).refine(hasValidSourceVersion, sourceVersionError),
});





export const importGlossaryFromCsvSchema = z.object({
  params: z.object({
    coverID: z.coerce.number().int().positive().max(999999999999),
    library: z.string().min(2).max(12),
  }),
  body: z.object({
    glossaryID: z.coerce.number().int().positive().optional(),
    duplicateAction: z.enum(["overwrite", "skip"]).optional(),
  }),
});

export const getGlossaryCsvImportJobStatusSchema = z.object({
  params: z.object({
    jobID: z.string().min(10).max(10),
  }),
});

export const addPageWithCoverIDParamSchema = z.object({
  params: z.object({
    coverID: z.coerce.number().int().positive().max(999999999999),
    library: z.string().min(2).max(12),
  }),
  body: z.object({
    pageIds: z.array(z.coerce.number().int().positive().max(999999999999)),
    usageIds: z.array(z.string().min(10).max(10)),
  }),
});

export const bulkDeleteGlossaryUsageSchema = z.object({
  params: z.object({
    coverID: z.coerce.number().int().positive().max(999999999999),
    library: z.string().min(2).max(12),
  }),
  body: z.object({
    usageIds: z.array(z.string().min(10).max(10)).min(1)
      // Keep in sync with MAX_BULK_DELETE_TERMS in client Glossary/services.ts.
      .max(200, { message: "You can delete up to 200 terms at once." }),
  }),
});

export const bulkUpdateGlossaryAttributionSchema = z.object({
  params: z.object({
    coverID: z.coerce.number().int().positive().max(999999999999),
    library: z.string().min(2).max(12),
  }),
  body: z.object({
    usageIds: z.array(z.string().min(10).max(10)).min(1).max(500),
    author: z.string().max(300).optional(),
    link: glossaryLinkSchema.optional(),
    // Written to up to 500 records at once, so the license is checked here
    // rather than trusted from the dialog.
    source: glossaryLicenseSchema.optional(),
    sourceVersion: glossaryLicenseVersionSchema.optional(),
  }).refine(hasValidSourceVersion, sourceVersionError),
});

export const readFromCxOneGlossaryAndAddToGlossaryUsageSchema = z.object({
  params: z.object({
    coverID: z.coerce.number().int().positive().max(999999999999),
    library: z.string().min(2).max(12),
  }),
  body: z.object({
    glossaryID: z.coerce.number().int().positive().max(999999999999),
    // Page to extract glossary from and add to glossary usage
    auxGlossaryID: z.coerce.number().int().positive().max(999999999999).optional(),
    // Page to add to glossary usage
    auxGlossaryParentID: z.coerce.number().int().positive().max(999999999999).optional(),
  }),
});

export const getWithPageIDParamAndLibraryParamSchema = z.object({
  params: z.object({
    pageID: z.coerce.number().int().positive().max(999999999999),
    library: z.string().min(2).max(12),
  }),
});

export const getWithUsageIDParamSchema = z.object({
  params: z.object({
    usageID: z.string().min(10).max(10),
  }),
});
