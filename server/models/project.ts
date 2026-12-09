import { model, Schema, Document } from "mongoose";
import { projectClassifications } from "../util/projectutils.js";
import { a11ySectionReviewSchema } from "../util/a11yreviewutils.js";
import { AuthorInterface } from "./author.js";
import { License } from "../types/Misc.js";

export type ProjectModuleConfig = {
  enabled: boolean;
  order: number;
};

export type ProjectModuleSettings = {
  discussion: ProjectModuleConfig;
  files: ProjectModuleConfig;
  tasks: ProjectModuleConfig;
};

export type ISBNFormat = {
  medium: string;
  format: string;
  isbn: string;
};

export type ProjectBookBatchUpdateJob = {
  jobID: string;
  type: ("summaries" | "tags" | "alttext")[];
  status: "pending" | "running" | "completed" | "failed";
  successfulMetaPages?: number; // number of pages whose summaries and/or tags were updated
  failedMetaPages?: number;
  successfulImagePages?: number; // number of pages whose image(s) alt text was updated
  failedImagePages?: number;
  dataSource: "user" | "generated";
  ranBy: string; // User UUID
  startTimestamp?: Date;
  endTimestamp?: Date;
  logs?: string[]; // log messages, including errors
  error?: string; // root-level error message, not for individual pages
  generateResources?: {
    summaries?: {
      generate: boolean;
      overwrite: boolean;
    };
    tags?: {
      generate: boolean;
      overwrite: boolean;
    };
    alttext?: {
      generate: boolean;
      overwrite: boolean;
    };
  };
  imageResults?: {
    [key: string]: any;
  };
  metaResults?: {
    [key: string]: any;
  };
};

export type PublishStepKey =
  | "preprocess"
  | "security"
  | "move"
  | "visibility"
  | "compile";

export type PublishStepStatus =
  | "not-started"
  | "running"
  | "succeeded"
  | "failed";

/**
 * The recorded outcome of one step of the publishing flow.
 *
 * Every step writes the same shape so the drawer can render them uniformly and
 * so "who moved this book, where, and when" is answerable from the Project
 * alone. `jobID` is only meaningful for the steps that hand work to another
 * system (editor-preprocess, Shapeshift); `detail` carries the step's own
 * result, which today is the destination path the move wrote.
 */
export type PublishStepState = {
  status: PublishStepStatus;
  startedAt?: Date;
  finishedAt?: Date;
  /** UUID of the user who ran the step. */
  actor?: string;
  jobID?: string;
  detail?: string;
  errorMessage?: string;
};

export type ProjectPublishingState = {
  [K in PublishStepKey]?: PublishStepState;
};

export interface ProjectInterfaceRaw {
  orgID: string;
  projectID: string;
  title: string;
  status: "available" | "open" | "completed" | "flagged";
  visibility: "public" | "private";
  currentProgress?: number;
  peerProgress?: number;
  a11yProgress?: number;
  classification?:
    | "harvesting"
    | "curation"
    | "construction"
    | "technology"
    | "librefest"
    | "coursereport"
    | "adoptionrequest"
    | "miscellaneous"
    | "minirepo"
  leads?: string[];
  liaisons?: string[];
  members?: string[];
  auditors?: string[];
  libreLibrary?: string;
  libreCoverID: string;
  libreShelf: string;
  libreCampus: string;
  didCreateWorkbench?: boolean;
  didMigrateWorkbench?: boolean; // migrated from sandbox
  didRequestPublish?: boolean;
  author: string;
  authorEmail: string;
  license: License;
  projectURL: string;
  adaptURL: string;
  adaptCourseID: string;
  tags: string[];
  systemTags?: string[];
  notes: string;
  rating: number;
  rdmpReqRemix: boolean;
  rdmpCurrentStep: string;
  a11yReview: (typeof a11ySectionReviewSchema)[];
  harvestReqID?: string;
  flag?: "libretexts" | "campusadmin" | "lead" | "liaison";
  flagDescrip?: string;
  defaultChatNotification?: string;
  allowAnonPR: boolean;
  allowAnonTrafficAnalytics?: boolean
  preferredPRRubric?: string;
  cidDescriptors?: string[];
  associatedOrgs?: string[];
  defaultFileLicense?: License;
  thumbnail?: string;
  // thumbnailVersion?: number;
  projectModules?: ProjectModuleSettings;
  defaultPrimaryAuthorID?: string;
  description?: string;
  contentArea: string;
  isbns?: ISBNFormat[];
  doi?: string;
  sourceOriginalPublicationDate?: Date;
  sourceHarvestDate?: Date;
  sourceLastModifiedDate?: Date;
  sourceLanguage?: string;
  batchUpdateJobs?: ProjectBookBatchUpdateJob[];
  publishing?: ProjectPublishingState;
  /** Compile state for a book Commons has not synced yet. See the schema field. */
  exportInfo?: {
    isCompiled?: boolean;
    lastCompiled?: number;
    compiledBy?: string;
    contentPageCount?: number;
    lastJobID?: string;
    lastJobSubmittedAt?: Date;
    lastJobSubmittedBy?: string;
  };
}

export interface ProjectInterface extends ProjectInterfaceRaw, Document {};

/**
 * One publishing step's recorded state. Shared by every step so they stay
 * structurally identical; `_id: false` because these are keyed by step name,
 * not collected in an array.
 */
const PublishStepStateSchema = new Schema<PublishStepState>(
  {
    status: {
      type: String,
      enum: ["not-started", "running", "succeeded", "failed"],
      default: "not-started",
    },
    startedAt: Date,
    finishedAt: Date,
    actor: String,
    jobID: String,
    detail: String,
    errorMessage: String,
  },
  { _id: false }
);

const ProjectSchema = new Schema<ProjectInterface>(
  {
    /**
     * Organization identifier string.
     */
    orgID: {
      type: String,
      required: true,
    },
    /**
     * Base62 10-digit unique identifier.
     */
    projectID: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    /**
     * Project's title.
     */
    title: {
      type: String,
      required: true,
    },
    /**
     * The Project's "status" for team members and in the system.
     */
    status: {
      type: String,
      default: "available",
      enum: ["available", "open", "completed", "flagged"],
    },
    /**
     * Project's privacy setting.
     */
    visibility: {
      type: String,
      default: "private",
      enum: ["public", "private"],
      index: true,
    },
    /**
     * Estimated Project progress (%).
     */
    currentProgress: {
      type: Number,
      default: 0,
    },
    /**
     * Estimated Project Peer Review progress (%).
     */
    peerProgress: {
      type: Number,
      default: 0,
    },
    /**
     * Estimated Project Accessibility score (%).
     */
    a11yProgress: {
      type: Number,
      default: 0,
    },
    /**
     * Project's internal classification/type.
     */
    classification: {
      type: String,
      enum: ["", ...projectClassifications],
    },
    /**
     * Project Leads (privileged) (UUIDs).
     */
    leads: [String],
    /**
     * Project Liaisons (campus admins, privileged) (UUIDs).
     */
    liaisons: [String],
    /**
     * Project team members (semi-privileged) (UUIDs).
     */
    members: [String],
    /**
     * Users with access to view (low-privileged) (UUIDs).
     */
    auditors: [String],
    /**
     * Corresponding LibreTexts library, if the Project pertains to a Book
     * or other ancillary resource/tool.
     */
    libreLibrary: String,
    /**
     * Page ID of the associated Book's coverpage, parsed from projectURL.
     */
    libreCoverID: String,
    /**
     * The "Bookshelf" the associated Book is located in, if not a campus text.
     */
    libreShelf: String,
    /**
     * The "Campus" the associated Book belongs to.
     */
    libreCampus: String,
    /**
     * Whether the Project has a corresponding Workbench.
     */
    didCreateWorkbench: {
      type: Boolean,
      default: false,
    },
    /**
     * Whether the Project was migrated from a Sandbox.
     */
    didMigrateWorkbench: {
      type: Boolean,
      default: false,
    },
    /**
     * Whether a request to publish the Project has been made.
     */
    didRequestPublish: {
      type: Boolean,
      default: false,
    },
    /**
     * Name of the associated Book/resource's author.
     */
    author: String,
    /**
     * Email of the associated Book/resource's author.
     */
    authorEmail: String,
    /**
     * Content licensing of the associated Book/resource.
     */
    license: {
      name: String,
      url: String,
      version: String,
      sourceURL: String,
      modifiedFromSource: Boolean,
      additionalTerms: String,
    },
    /**
     * URL where the resource currently exists, typically a LibreTexts library link.
     * A LibreTexts link also populates libreLibrary, libreCoverID, libreShelf, and libreCampus.
     */
    projectURL: String,
    /**
     * ADAPT course link as entered by the user. Only read by the edit form.
     */
    adaptURL: String,
    /**
     * Numeric ADAPT course ID, derived server-side from adaptURL on update. Never set directly.
     * Used to build ADAPT links on the Project page and Commons Book page.
     */
    adaptCourseID: String,
    /**
     * Project tags as tagIDs.
     */
    tags: [String],
    /**
     * Internal metadata tags set by the system (e.g. "pb", "pb-puller"). Never user-writable.
     */
    systemTags: [String],
    /**
     * Free-form team notes, shown in the Notes card on the Project page. Distinct from description.
     */
    notes: String,
    /**
     * Overall quality rating (scale 0-5) of the Project's associated Book.
     * Updated via aggregation of Peer Reviews.
     */
    rating: {
      type: Number,
      min: 0,
      max: 5,
    },
    /**
     * Whether the Project's Construction Roadmap indicates remixing is required.
     */
    rdmpReqRemix: Boolean,
    /**
     * Project's current step in the Contruction Roadmap.
     */
    rdmpCurrentStep: String,
    /**
     * Text section accessibility reviews.
     */
    a11yReview: [a11ySectionReviewSchema],
    /**
     * The uuid of the Harvesting Request (SupportTicket) that generated this Project, if applicable.
     * Note: on some very old Projects, this may be the legacy Harvest Request Mongo _id (before Harvesting Requests were converted to SupportTickets).
     */
    harvestReqID: String,
    /**
     * User group identifier to flag.
     */
    flag: {
      type: String,
      enum: ["libretexts", "campusadmin", "lead", "liaison"],
    },
    /**
     * A description of the reason for flagging.
     */
    flagDescrip: String,
    /**
     * Recipient group preselected in the Discussion "Notify" menu when posting a message.
     */
    defaultChatNotification: String,
    /**
     * Allow 'anonymous' Peer Reviews (if Project is public and has associated Book).
     */
    allowAnonPR: {
      type: Boolean,
      default: true,
    },
    /**
     * Allow public access to traffic analytics (if Project is public and has associated Book).
     */
    allowAnonTrafficAnalytics: {
      type: Boolean,
      default: false,
    },
    /**
     * The rubricID of the team's preferred Peer Review rubric.
     */
    preferredPRRubric: String,
    /**
     * The C-ID Descriptor(s) applicable to this Project.
     */
    cidDescriptors: [String],
    /**
     * Associated Organization names.
     */
    associatedOrgs: [String],
    /**
     * Default license for Project Files.
     */
    defaultFileLicense: {
      name: String,
      url: String,
      version: String,
      sourceURL: String,
      modifiedFromSource: Boolean,
      additionalTerms: String,
    },
    /**
     * URL of the Project's thumbnail image.
     */
    thumbnail: String,
    /**
     * Version number of the Project's thumbnail.
     */
    // thumbnailVersion: Number
    /**
     * Project module settings.
     */
    projectModules: {
      type: {
        discussion: {
          type: {
            enabled: Boolean,
            order: Number,
          },
        },
        files: {
          type: {
            enabled: Boolean,
            order: Number,
          },
        },
        tasks: {
          type: {
            enabled: Boolean,
            order: Number,
          },
        },
      },
    },
    /**
     * Email the leads when a page the project's book reuses changes. Unset
     * means on; only `false` opts out.
     */
    notifySourceChanges: Boolean,
    /**
     * Author _id applied as primary author by default to new Project Files.
     */
    defaultPrimaryAuthorID: {
      type: {
        ref: "Author",
        type: Schema.Types.ObjectId,
      },
    },
    /**
     * Summary of the Project, edited in the General properties section. Distinct from notes.
     */
    description: String,
    /**
     * Subject/content area label. Commons catalog cards show it only for the calearninglab org.
     */
    contentArea: String,
    /**
     * ISBN of the associated Book/resource.
     */
    isbns: [
      {
        medium: { type: String },
        format: { type: String },
        isbn: { type: String },
      }
    ],
    /**
     * DOI of the associated Book/resource.
     */
    doi: String,
    /**
     * Original publication date of the source material.
     */
    sourceOriginalPublicationDate: Date,
    /**
     * Date the source material was harvested.
     */
    sourceHarvestDate: Date,
    /**
     * Date the source material was last modified.
     */
    sourceLastModifiedDate: Date,
    /**
     * Language of the source material.
     */
    sourceLanguage: String,
    /**
     * Batch Update Jobs (can be user-defined content or AI generated).
     */
    batchUpdateJobs: [
      {
        jobID: String,
        type: {
          type: [String],
          enum: ["summaries", "tags", "alttext"],
        },
        status: {
          type: String,
          enum: ["pending", "running", "completed", "failed"],
        },
        successfulMetaPages: Number,
        failedMetaPages: Number,
        successfulImagePages: Number,
        failedImagePages: Number,
        dataSource: {
          type: String,
          enum: ["user", "generated"],
        },
        ranBy: String,
        startTimestamp: Date,
        endTimestamp: Date,
        logs: [String],
        error: String,
        generateResources: {
          summaries: {
            generate: Boolean,
            overwrite: Boolean,
          },
          tags: {
            generate: Boolean,
            overwrite: Boolean,
          },
          alttext: {
            generate: Boolean,
            overwrite: Boolean,
          },
        },
        metaResults: {
          type: Schema.Types.Mixed,
        },
        imageResults: {
          type: Schema.Types.Mixed,
        },
      },
    ],
    /**
     * Per-step record of the book publishing flow. Absent until the first step
     * is run.
     */
    publishing: {
      type: new Schema<ProjectPublishingState>(
        {
          preprocess: PublishStepStateSchema,
          security: PublishStepStateSchema,
          move: PublishStepStateSchema,
          visibility: PublishStepStateSchema,
          compile: PublishStepStateSchema,
        },
        { _id: false }
      ),
      required: false,
    },
    /**
     * Shapeshift compile state for the project's book while it has no Commons
     * Book row (unpublished/work-in-progress). Same shape as `Book.exportInfo`,
     * which takes precedence once the book is synced.
     */
    exportInfo: {
      isCompiled: Boolean,
      lastCompiled: Number,
      compiledBy: String,
      contentPageCount: Number,
      lastJobID: String,
      lastJobSubmittedAt: Date,
      lastJobSubmittedBy: String,
    },
  },
  {
    timestamps: true,
  }
);

ProjectSchema.index({ title: "text" });
ProjectSchema.index({
  members: 1,
  updatedAt: -1,
  title: -1,
  status: 1,
  projectID: 1,
});
ProjectSchema.index({
  leads: 1,
  updatedAt: -1,
  title: -1,
  status: 1,
  projectID: 1,
});
ProjectSchema.index({
  liaisons: 1,
  updatedAt: -1,
  title: -1,
  status: 1,
  projectID: 1,
});
ProjectSchema.index({
  auditors: 1,
  updatedAt: -1,
  title: -1,
  status: 1,
  projectID: 1,
});
ProjectSchema.index({ libreCoverID: 1, libreLibrary: 1, visibility: 1 });

ProjectSchema.virtual("defaultPrimaryAuthor", {
  ref: "Author",
  localField: "defaultPrimaryAuthor",
  foreignField: "_id",
  justOne: true,
});

const Project = model<ProjectInterface>("Project", ProjectSchema);

export default Project;
