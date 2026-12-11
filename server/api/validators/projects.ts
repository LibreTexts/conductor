import { z } from "zod";
import { PaginationSchema } from "./misc.js";
import { bookIDSchema } from "./book.js";

export const getPublicProjectsSchema = z.object({
  query: PaginationSchema,
});

export const GetAddableTeamMembersSchema = z.object({
  params: z.object({
    projectID: z.string().length(10),
  }),
  query: z.object({
    search: z.string().min(1).max(50).or(z.literal("")).optional(),
    includeOutsideOrg: z.coerce.boolean().optional(),
  }).merge(PaginationSchema)
});

export const findByBookSchema = z.object({
  params: z.object({
    bookID: bookIDSchema,
  }),
});

export const ReSyncProjectTeamBookAccessSchema = z.object({
  params: z.object({
    projectID: z.string().length(10),
  }),
  body: z
    .object({
      cascade: z.enum(["delta", "absolute"]).optional(),
    })
    .optional(),
});

export const TrafficAnalyticsAggregationPeriodEnum = z.enum(['day', 'week', 'month', 'year']);

export const getTrafficAnalyticsDataBaseSchema = z.object({
  params: z.object({
    projectID: z.string().length(10),
  }),
  query: z.object({
    fromDate: z.string().date(),
    period: TrafficAnalyticsAggregationPeriodEnum,
    toDate: z.string().date(),
  }),
});

export const getWithProjectIDParamSchema = z.object({
  params: z.object({
    projectID: z.string().length(10),
  }),
});

// Shared by the HTTP routes and MCP tools; no MCP-specific input extensions.
export const userProjectListSchema = z.object({ query: z.object({}) });

export const getProjectSchema = z.object({
  query: z.object({
    projectID: z.string().length(10),
    include: z.union([z.array(z.unknown()), z.literal("")]).optional(),
  }),
});

const optionalQueryBoolean = z.union([
  z.boolean(),
  z.enum(["true", "false", "1", "0", ""]),
]).optional().transform((value) => {
  if (value === undefined || value === "") return undefined;
  return value === true || value === "true" || value === "1";
});

export const getProjectTeamSchema = z.object({
  params: getWithProjectIDParamSchema.shape.params,
  query: z.object({
    combine: optionalQueryBoolean,
    excludeCurrent: optionalQueryBoolean,
  }),
});

export const CheckTeamLibraryAccessSchema = z.object({
  query: z.object({
    library: z.string().min(1).max(100).optional(),
  }),
}).extend(getWithProjectIDParamSchema.shape);