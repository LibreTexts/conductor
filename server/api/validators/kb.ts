import { attachmentManifestSchema } from "../../util/agentAttachments.js";
import { z } from "zod";

const KBUUIDParams = z.object({
  params: z.object({
    uuid: z.string().uuid(),
  }),
});

// KB Pages
export const GetKBPageValidator = z
  .object({
    params: z.object({
      uuid: z.string().uuid().optional(),
      slug: z.string().optional(),
    }),
  })
  .refine((data) => {
    if (!data.params.uuid && !data.params.slug) {
      throw new Error("Either uuid or slug must be provided");
    }
    return true;
  });

export const DeleteKBPageValidator = KBUUIDParams.extend({
  query: z.object({
    // Must be "true" to delete a page that has subpages; they're deleted with it.
    cascade: z.enum(["true", "false"]).optional(),
  }),
});

export const GetKBPageSubpagesValidator = KBUUIDParams;

export const CreateKBPageValidator = z.object({
  body: z
    .object({
      title: z.string().max(100),
      description: z.string().max(200),
      body: z.string(),
      status: z.enum(["draft", "published"]),
      internalOnly: z.boolean().optional(),
      slug: z.string().optional(),
      parent: z.string().uuid().optional(),
      // Empty string or null clears the key.
      docKey: z
        .union([
          z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,63}$/, {
            message:
              "Doc key must be uppercase letters, numbers, and underscores (e.g. REFERENCE_MANAGER)",
          }),
          z.literal(""),
          z.null(),
        ])
        .optional(),
    })
    .refine((data) => {
      if (
        data.slug &&
        ["new", "edit", "create", "welcome"].includes(data.slug)
      ) {
        throw new Error(
          "Slug cannot be reserved word ('new', 'edit', 'create', 'welcome')"
        );
      }
      return true;
    }),
});

export const AddKbImageValidator = KBUUIDParams;

export const UpdateKBPageValidator = KBUUIDParams.merge(CreateKBPageValidator);

export const SearchKBValidator = z.object({
  query: z.object({
    query: z.string().min(3),
  }),
});

// KB Tree
export const GetKBTreeValidator = z.object({
  params: z.object({
    uuid: z.string().uuid().optional(), // Optional here, if not provided, return root
  }),
});

// KB Featured Pages
export const CreateKBFeaturedPageValidator = z.object({
  body: z.object({
    page: z.string().uuid(),
  }),
});

export const DeleteKBFeaturedPageValidator = KBUUIDParams;

// KB Featured Videos
export const CreateKBFeaturedVideoValidator = z.object({
  body: z.object({
    title: z.string().max(100),
    url: z.string().url(),
  }),
});

export const DeleteKBFeaturedVideoValidator = KBUUIDParams;

// Misc
export const GetOEmbedValidator = z.object({
  query: z.object({
    url: z.string().url(),
  }),
});

// Qdrant Migration
export const MigrateToQdrantValidator = z.object({
  query: z.object({
    start: z.coerce.number().int().min(0).optional().default(0),
    stop: z.union([
      z.literal("all"),
      z.coerce.number().int().min(0),
    ]).optional(),
  }),
});

// Agent Session
export const CreateAgentSessionValidator = z.object({
  body: z.object({
    userId: z.string().uuid().optional(),
  }).optional(),
});

// Agent Query
export const AgentQueryLangGraphValidator = z.object({
  body: z.object({
    query: z.string().min(1, "Query is required and must be a non-empty string").max(16000),
    attachments: attachmentManifestSchema.optional(),
    sessionId: z.string().min(1, "SessionId is required and must be a non-empty string"),
    screenContext: z
      .object({
        pathname: z.string().max(500),
        pageTitle: z.string().max(300),
        activeSection: z.string().max(200).optional(),
        routeParams: z.record(z.string(), z.string()).optional(),
        visibleText: z.string().max(4500),
      })
      .optional(),
  }),
});

// Agent Text-to-Speech
export const AgentSpeakValidator = z.object({
  body: z.object({
    text: z.string().min(1, "Text is required").max(4096),
    voice: z
      .enum([
        "alloy",
        "ash",
        "ballad",
        "coral",
        "echo",
        "fable",
        "onyx",
        "nova",
        "sage",
        "shimmer",
        "verse",
        "marin",
        "cedar",
      ])
      .optional()
      .default("marin"),
    styleInstructions: z.string().max(400).optional(),
  }),
});

export const AgentDeleteSessionValidator = z.object({
  params: z.object({
    sessionId: z.string().min(1),
  }),
});

export const AgentMessageFeedbackValidator = z.object({
  params: z.object({
    sessionId: z.string().min(1),
  }),
  body: z.object({
    messageIndex: z.number().int().min(0),
    feedback: z.enum(["up", "down"]).nullable(),
  }),
});

export const AgentToggleServerValidator = z.object({
  body: z.object({
    serverName: z.string().min(1).max(60),
    enabled: z.boolean(),
  }),
});

export const AgentToggleToolValidator = z.object({
  body: z.object({
    toolName: z.string().min(1),
    enabled: z.boolean(),
  }),
});


export const AgentApprovalValidator = z.object({
  params: z.object({ approvalId: z.string().uuid() }),
  query: z.object({ stream: z.enum(["true", "false"]).optional() }).default({}),
  body: z.object({ approved: z.boolean() }).strict(),
});
