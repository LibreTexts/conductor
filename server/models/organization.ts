import { model, Document, Schema } from "mongoose";

export const COMMONS_MODULES = [
  "books",
  "assets",
  "authors",
  "projects",
  "minirepos",
];

export type CommonsModuleConfig = {
  enabled: boolean;
  order: number;
}

export type CommonsModuleSettings = {
  books: CommonsModuleConfig;
  assets: CommonsModuleConfig;
  projects: CommonsModuleConfig;
  authors: CommonsModuleConfig;
  minirepos: CommonsModuleConfig;
}

export type CustomCoverConfig = {
  enabled: boolean;
  frontTemplateURL: string;
  backTemplateURL: string;
  spineHexColor: string;
  spineImageURL?: string;
  matchingPaths: string[];
}

export interface OrganizationInterface extends Document {
  orgID: string;
  active: boolean;
  name: string;
  subdomain: string;
  domain: string;
  shortName?: string;
  abbreviation?: string;
  aliases?: string[];
  coverPhoto?: string;
  largeLogo?: string;
  mediumLogo?: string;
  smallLogo?: string;
  aboutLink?: string;
  commonsHeader?: string;
  commonsMessage?: string;
  collectionsDisplayLabel?: string;
  collectionsMessage?: string;
  primaryColor?: string;
  footerColor?: string;
  videoLengthLimit: number; // in minutes
  defaultProjectLead?: string;
  addToLibreGridList?: boolean;
  supportTicketNotifiers?: string[];
  defaultAssetTagFrameworkUUID?: string;
  customOrgList?: string[];
  commonsModules?: CommonsModuleSettings;
  showCollections?: boolean;
  assetFilterExclusions?: string[];
  accessibilityStatement?: string;
  autoCatalogMatchingDisabled?: boolean;
  customCoverConfig?: CustomCoverConfig;
  listenerPriority: number;
  cpuUnitsOverride: number;
  memoryValueOverride: number;
  useCustomEnvironment?: boolean;
  FEAT_AssetTagsManager?: boolean;
  FEAT_PedagogyProjectTags?: boolean;
  FEAT_RecordSearchQueries?: boolean;
  centralIdentityOrgID?: number;
}

/**
 * Custom cover configuration is optional as a whole, but every field except
 * `spineImageURL` is required when the object is present. Declaring it as a
 * single nested subdocument (rather than a nested object literal) means these
 * validators only run when the subdocument actually exists.
 */
const CustomCoverConfigSchema = new Schema<CustomCoverConfig>(
  {
    enabled: { type: Boolean, required: true },
    frontTemplateURL: { type: String, required: true },
    backTemplateURL: { type: String, required: true },
    spineHexColor: { type: String, required: true },
    spineImageURL: String,
    matchingPaths: {
      type: [String],
      required: true,
      default: undefined,
    },
  },
  { _id: false }
);

const OrganizationSchema = new Schema<OrganizationInterface>(
  {
    /**
     * Internal identifier of the Organization.
     */
    orgID: {
      type: String,
      required: true,
    },
    /**
     * Indicates the Organization's Conductor instance is active.
     */
    active: {
      type: Boolean,
      default: false,
      required: true,
    },
    /**
     * Organization's full name.
     */
    name: {
      type: String,
      required: true,
    },
    /**
     * The subdomain that the Organization's Conductor instance is running at.
     */
    subdomain: {
      type: String,
      required: true,
    },
    /**
     * The absolute URL the Organization's Conductor instance is running at.
     */
    domain: {
      type: String,
      required: true,
    },
    /**
     * Organization's shortened name.
     */
    shortName: String,
    /**
     * Abbreviation of the Organization's name.
     */
    abbreviation: String,
    /**
     * Other names the Organization may be referred to by (internal use).
     */
    aliases: [String],
    /**
     * A large "cover photo" representing the Organization.
     */
    coverPhoto: String,
    /**
     * Organization's large/primary logo (URL).
     */
    largeLogo: String,
    /**
     * Organization's medium/secondary logo (URL).
     */
    mediumLogo: String,
    /**
     * Organization's smallest logo or icon (URL).
     */
    smallLogo: String,
    /**
     * An "About" page for the Organization (URL).
     */
    aboutLink: String,
    /**
     * Custom header text to display on the Campus Commons catalog, if desired.
     */
    commonsHeader: String,
    /**
     * Custom welcome text to display on the Campus Commons catalog, if desired.
     */
    commonsMessage: String,
    /**
     * Custom label for collections to display on Campus Commomns (ie Departments, Colleges, etc.)
     */
    collectionsDisplayLabel: String,
    /**
     * Custom welcome text to display on the Campus Collections catalog, if desired.
     */
    collectionsMessage: String,
    /**
     * The hex representation of the Organization's main branding color.
     */
    primaryColor: String,
    /**
     * The hex representation of the Organization's chosen background color for the Commons footer.
     */
    footerColor: String,
    /**
     * The maximum length of videos that can be uploaded to the Commons (in minutes).
     */
    videoLengthLimit: {
      type: Number,
      default: 30,
    },
    /**
     * The default Lead for autogenerated Projects in the Organization (LibreTexts only, UUID).
     */
    defaultProjectLead: String,
    /**
     * Indicates the Organization's Conductor instance should be listed in the
     * publicly-accessible list of Campus Commons.
     */
    addToLibreGridList: Boolean,
    /**
     * Emails to notify when a support ticket is created.
     */
    supportTicketNotifiers: [String],
    /**
     * The default Asset Tag Framework for the Organization.
     */
    defaultAssetTagFrameworkUUID: String,
    /**
     * A custom list of Orgs/Campuses to select from in certain contexts.
     */
    customOrgList: [String],
    /**
     * Configuration for the Commons modules.
     */
    commonsModules: {
      type: {
        books: {
          type: {
            enabled: Boolean,
            order: Number,
          },
        },
        assets: {
          type: {
            enabled: Boolean,
            order: Number,
          },
        },
        projects: {
          type: {
            enabled: Boolean,
            order: Number,
          },
        },
        authors: {
          type: {
            enabled: Boolean,
            order: Number,
          },
        },
        minirepos: {
          type: {
            enabled: Boolean,
            order: Number,
          },
        },
      },
    },
    /**
     * Whether to show collections tab on the Commons.
     */
    showCollections: Boolean,
    /**
     * Inherent asset filters that should not be displayed in the Commons.
     */
    assetFilterExclusions: [String],
    /**
     * Sanitized HTML accessibility statement shown on the Campus Commons. Empty means unset.
     */
    accessibilityStatement: String,
    /**
     * Whether automatically attributed books should be added to the organization's catalog.
     */
    autoCatalogMatchingDisabled: {
      type: Boolean,
      default: false,
    },
    /**
     * Configuration for custom cover templates and spine colors for the Organization.
     */
    customCoverConfig: {
      type: CustomCoverConfigSchema,
      required: false,
    },
    /**
     * Used for deterministic routing in a load-balanced Conductor deployment.
     */
    listenerPriority: {
      type: Number,
      required: true,
    },
    /**
     * Override the default CPU units for the Organization's Conductor instance.
     */
    cpuUnitsOverride: Number,
    /**
     * Override the default memory value for the Organization's Conductor instance.
     */
    memoryValueOverride: Number,
    /**
     * Allow a custom environment variables file to be deployed with the Organization's Conductor instance.
     */
    useCustomEnvironment: Boolean,
    /**
     * Whether the Asset Tags Manager feature is enabled.
     */
    FEAT_AssetTagsManager: Boolean,
    /**
     * Whether the Pedagogy Project Tags feature is enabled.
     */
    FEAT_PedagogyProjectTags: Boolean,
    /**
     * Whether the Record Search Queries feature is enabled.
     */
    FEAT_RecordSearchQueries: Boolean,
    /**
     * LibreOne organization id this org maps to. Campus admin roles sync to it.
     */
    centralIdentityOrgID: Number,
  },
  {
    timestamps: true,
  }
);

OrganizationSchema.virtual("defaultAssetTagFramework", {
  ref: "AssetTagFramework",
  localField: "defaultAssetTagFrameworkUUID",
  foreignField: "uuid",
  justOne: true,
});

const Organization = model<OrganizationInterface>(
  "Organization",
  OrganizationSchema
);

export default Organization;
