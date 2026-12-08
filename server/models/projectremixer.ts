import base62 from "base62-random";
import { Document, model, Schema } from "mongoose";

export interface RemixerSubPageState {
  "@id": string;
  "@title": string;
  "@href": string;
  "@subpages": boolean;
  article: "article" | "topic-category" | "topic-guide";
  parentID?: string;
  namespace: string;
  title: string;
  "uri.ui": string;
  originalPathNumber?: string[];
  pathNumber?: string[];
  numberedPath?: string;
  formattedPath?: string;
  formattedPathOverride?: boolean;
  skipAutoNumber?: boolean;
  /**
   * User-typed index. Persisted for "Skip Auto Number" pages, whose number is
   * the level's default prefix plus this index (blank = no number).
   */
  formattedPathIndex?: string;
  isDeleted?: boolean;
  isImported?: boolean;
  isRenamed?: boolean;
  isPlacementChanged?: boolean;
  addedItem?: boolean;
  movedItem?: boolean;
  renamedItem?: boolean;
  deletedItem?: boolean;
  /**
   * True when `deletedItem` was set by an ancestor's cascade rather than a
   * direct delete on this node. The client's `applyBookNodeRestore` reads it to
   * decide which descendants come back with a restored ancestor, so it has to
   * survive a save/reload round trip like the other edit-state flags.
   */
  deletedViaAncestor?: boolean;
  sourceID?: string;
  siblingTitleIndex?: number;
  overrideUriUiEnding?: string;
  originalOverrideUriUiEnding?: string;
}

export interface PathLevelFormatState {
  level: number;
  excludeParent?: boolean;
  delimiter?: string;
  prefix: string;
  start: number;
  type: "numeric" | "alphabetic" | "roman" | "none";
  continue?: boolean;
}

export interface ProjectRemixerInterface extends Document {
  projectID: string;
  remixerID: string;
  createdBy: string;
  updatedBy: string;
  remixerCurrentBook: RemixerSubPageState[];
  autoNumbering?: boolean;
  copyModeState?: string;
  pathLevelFormats?: PathLevelFormatState[];
  createdAt: Date;
  updatedAt: Date;
  archived: boolean;
}

const RemixerSubPageStateSchema = new Schema<RemixerSubPageState>(
  {
    "@id": { type: String, required: true },
    "@title": { type: String, required: true },
    "@href": { type: String, required: true },
    "@subpages": { type: Boolean, required: true },
    article: { type: String, required: true },
    parentID: { type: String },
    namespace: { type: String, required: true },
    title: { type: String, required: true },
    "uri.ui": { type: String, required: true },
    originalPathNumber: [{ type: String }],
    pathNumber: [{ type: String }],
    numberedPath: { type: String },
    formattedPath: { type: String },
    formattedPathOverride: { type: Boolean },
    skipAutoNumber: { type: Boolean },
    formattedPathIndex: { type: String },
    isDeleted: { type: Boolean },
    isImported: { type: Boolean },
    isRenamed: { type: Boolean },
    isPlacementChanged: { type: Boolean },
    addedItem: { type: Boolean },
    movedItem: { type: Boolean },
    renamedItem: { type: Boolean },
    deletedItem: { type: Boolean },
    deletedViaAncestor: { type: Boolean },
    siblingTitleIndex: { type: Number },
    overrideUriUiEnding: { type: String },
    originalOverrideUriUiEnding: { type: String },
  },
  {
    _id: false,
    strict: false,
  },
);

const PathLevelFormatSchema = new Schema<PathLevelFormatState>(
  {
    level: { type: Number, required: true },
    excludeParent: { type: Boolean },
    delimiter: { type: String },
    prefix: { type: String, default: "" },
    start: { type: Number, required: true, default: 1 },
    type: { type: String, required: true, default: "numeric" },
    continue: { type: Boolean },
  },
  { _id: false },
);

const ProjectRemixerSchema = new Schema<ProjectRemixerInterface>(
  {
    projectID: {
      type: String,
      required: true,
      index: true,
    },
    createdBy: {
      type: String,
      required: true,
      default: "",
    },
    updatedBy: {
      type: String,
      required: true,
      default: "",
    },
    remixerCurrentBook: {
      type: [RemixerSubPageStateSchema],
      default: () => [],
    },
    autoNumbering: { type: Boolean },
    copyModeState: { type: String },
    pathLevelFormats: { type: [PathLevelFormatSchema], default: () => [] },
    archived:{type:Boolean, default:false},
    remixerID: {
      type: String,
      required: true,
      // A function, so each record gets its own id. A plain `base62(10)` is
      // evaluated once at import, giving every defaulted record the same id —
      // and publish jobs load their book by this id.
      default: () => base62(10),
      index: true,
    },
  },
  {
    timestamps: true,
  },
);

// Only one active (non-archived) remixer state is allowed per project;
// archived historical snapshots can accumulate freely.
ProjectRemixerSchema.index(
  { projectID: 1 },
  { unique: true, partialFilterExpression: { archived: false } },
);

// The collection keeps its historical (misspelled) name; renaming it would
// orphan every saved remixer state.
const ProjectRemixer = model<ProjectRemixerInterface>(
  "ProjectRemixer",
  ProjectRemixerSchema,
  "prejectremixer",
);

export default ProjectRemixer;
