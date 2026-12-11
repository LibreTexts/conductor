import { readAgentStream, type AgentStreamCallbacks } from "./utils/agentStream";
export interface AgentChecklist {
  id: string; title: string;
  items: Array<{ id: string; label: string; tool_name: string; server_name: string;
    status: "pending" | "waiting_approval" | "waiting_change" | "running" | "completed" | "failed" | "uncertain" | "cancelled"; detail?: string }>;
}
export type AgentRunResponse = {
      err: boolean;
      approvalUpdates?: AgentApprovalUpdate[];
      approval?: AgentApprovalCard;
      checklist?: AgentChecklist;
      attachmentAction?: AgentAttachmentAction;
      response: string;
      sources: Array<{
        number: number;
        title: string;
        description: string;
        slug?: string;
        url: string;
        relevanceScore?: number;
        source: "kb" | "web";
      }>;
      steps?: Array<{
        stepNumber: number;
        toolType: string;
        title: string;
        serverName?: string;
        toolName?: string;
        input?: Record<string, any>;
        outputPreview?: string;
        durationMs?: number;
        status: "completed" | "error";
      }>;
      durationMs?: number;
      query: string;
      timestamp: string;
    };
export interface AgentApprovalCard {
  id: string;
  status: "pending" | "approved" | "rejected" | "expired" | "failed" | "superseded" | "moved";
  expiresAt: string;
  actions: Array<{ toolName: string; serverName: string; intent: string; parameters: Record<string, any> }>;
}
export interface AgentApprovalUpdate { approval: AgentApprovalCard; checklist?: AgentChecklist }

import axios, { AxiosRequestConfig } from "axios";
import type {
  BookGraph,
  ContentSourcesChangeRevisions,
  ContentSourcesRevisionDetail,
  LibraryMap,
  LibraryReuseStats,
  ContentSourcesLineage,
  ContentSourcesOverview,
  ContentSourcesPagesResult,
  PageNodeKind,
} from "./types/ContentSources";
import {
  Announcement,
  ActivityMetadataInput,
  ActivityCollaboratorCandidate,
  ActivityEditorRole,
  ActivityPerson,
  CommonsActivity,
  CommonsActivitiesParams,
  CommonsActivitySummary,
  EditableActivity,
  EditorSavedContent,
  EditorToken,
  MyActivitiesParams,
  MyActivitiesResult,
  UserActivityAdminRow,
  AssetSearchParams,
  AssetTagFramework,
  AssetTagFrameworkWithCampusDefault,
  Author,
  AuthorSearchResult,
  AuthorshipBulkJob,
  BookCreditAddition,
  AuthorshipEntry,
  AuthorshipStatus,
  CreditRole,
  CreateAuthorGroupPayload,
  SimilarAuthorMatch,
  Book,
  BookSearchParams,
  CentralIdentityApp,
  CentralIdentityLicense,
  CentralIdentityOrg,
  CentralIdentitySystem,
  CentralIdentityUser,
  CentralIdentityUserSort,
  CentralIdentitySortOrder,
  CentralIdentityService,
  CentralIdentityVerificationRequest,
  CollectionResource,
  ConductorBaseResponse,
  ConductorSearchResponse,
  HarvestRequest,
  Homework,
  HomeworkSearchParams,
  Library,
  PageDetailsResponse,
  PeerReview,
  PeerReviewRubric,
  Project,
  ProjectFile,
  ProjectSearchParams,
  SupportTicket,
  TableOfContents,
  RestackerEntry,
  RestackerTocLicense,
  User,
  UXAcknowledgmentEntry,
  UXAcknowledgmentMap,
  WhatsNewEntry,
  WhatsNewEntryAdmin,
  WhatsNewEntryPayload,
  WhatsNewStatus,
  UXAcknowledgmentStatus,
  UserSearchParams,
  BaseInvitation,
  Sender,
  ProjectSummary,
  InvitationsResponse,
  TableOfContentsDetailed,
  Note,
  StoreProduct,
  StoreCheckoutSessionItem,
  StoreCartReconciliation,
  ClientConfig,
  StoreGetShippingOptionsRes,
  StoreCheckoutForm,
  StoreAddressFields,
  StoreValidateAddressRes,
  EditAcademyOnlineAccessFormValues,
  CentralIdentityUserLicenseResult,
  CentralIdentityAppLicense,
  StoreDigitalDeliveryOption,
  StoreOrderWithStripeSession,
  StoreOrderListItem,
  ManualPrintJobPayload,
  ManualPrintJobPayloadResponse,
  ResubmitPrintJobRefusal,
  OrderCharge,
  OrderSession,
  CentralIdentityOrgAdminResult,
  AssetTag,
  License,
  SupportQueue,
  SupportQueueAutoAssignConfig,
  SupportQueueMetrics,
  SupportTicketPriority,
  SupportTicketStatus,
  MasterCatalogV2Response,
  BookWithAutoMatched,
  Organization,
  GetCampusAdminResponse,
  UserTask,
  ProjectTask,
  TaskStatus,
  CreateMatterSelection,
} from "./types";
import {
  AddableProjectTeamMember,
  CIDDescriptor,
  CreateWorkbenchForm,
  ImportWorkbenchForm,
  ProjectBookBatchUpdateJob,
  ProjectFileAuthor,
  ProjectTag,
  TeamMemberLibraryAccess,
} from "./types/Project";
import {
  Collection,
  CollectionShelf,
  LibraryShelfNode,
} from "./types/Collection";
import {
  AuthorSearchParams,
  ConductorSearchResponseFile,
  CustomFilter,
  MiniRepoSearchParams,
} from "./types/Search";
import {
  CloudflareCaptionData,
  ConductorInfiniteScrollResponse,
  SortDirection,
} from "./types/Misc";
import {
  TrafficAnalyticsAggregatedMetricsByPageDataPoint,
  TrafficAnalyticsBaseRequestParams,
  TrafficAnalyticsPageViewsDataPoint,
  TrafficAnalyticsUniqueVisitorsDataPoint,
  TrafficAnalyticsVisitorCountriesDataPoint,
} from "./types/TrafficAnalytics";
import { EventSource } from "extended-eventsource";
import {
  BookCompileJob,
  BookExportManifest,
  ShapeshiftJob,
} from "./types/Shapeshift";
import { BookBotRun, BookBotType } from "./types/BookBot";
import { PublishDestination, PublishStatus } from "./types/Publish";
import {
  GlossaryEntry,
  GlossaryConfig,
  GlossaryConfigMode,
  GlossaryConfigGroup,
} from "./screens/commons/Glossary/model";
import { BookSearchProps, ReferenceDisplayLocation, ReferenceEntry, ReferenceFormatType, ReferenceFormData, ReferenceScopeGroup, ReferenceScopeMode } from "./components/projects/References/model";
import type { CitationScanData } from "./components/projects/References/model";
import type { DocLinkKey } from "./utils/docLinks";

/**
 * @fileoverview
 * We don't create an Axios instance here because not all api calls
 * have been converted to use this class yet, but we still want global config to apply
 */

class API {
  private readonly BASE_URL: string =
    import.meta.env.MODE === "development"
      ? `${import.meta.env.VITE_DEV_BASE_URL}/api/v1`
      : "/api/v1";

  /**
   * Sends a JSON payload via `fetch` with `JSON.stringify(data)` as the body.
   * Used for remixer save/publish routes that bypass Express's default
   * `bodyParser.json()` limit and instead use server `streamJsonBody`
   * middleware (capped at 5 MB). Auth uses the session cookie
   * (`credentials: "include"` mirrors `axios.defaults.withCredentials`).
   *
   * Returns the parsed JSON response, or throws with a shape compatible with
   * the Axios error format so callers can handle it uniformly.
   */
  private async streamJson<T>(
    method: "PUT" | "POST",
    path: string,
    data: unknown,
  ): Promise<T> {
    const response = await fetch(`${this.BASE_URL}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        // Mirror the header axios sets globally so the server treats this
        // identically to other authenticated AJAX requests.
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify(data),
      credentials: "include",
    });

    const text = await response.text().catch(() => "");
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text);
    } catch {
      /* non-JSON error body */
    }

    if (!response.ok) {
      throw Object.assign(
        new Error(
          String(parsed.errMsg ?? parsed.message ?? `HTTP ${response.status}`),
        ),
        { response: { status: response.status, data: parsed } },
      );
    }
    return parsed as T;
  }

  // ANNOUNCEMENTS
  async getSystemAnnouncement() {
    const res = await axios.get<
      {
        sysAnnouncement: Announcement | null;
      } & ConductorBaseResponse
    >("/announcements/system");

    return res;
  }

  async getUserTasks() {
    const res = await axios.get<
      {
        tasks: UserTask[];
      } & ConductorBaseResponse
    >("/user/tasks");

    return res;
  }

  async getSupportAnnouncement() {
    const res = await axios.get<
      {
        announcement: Announcement | null;
      } & ConductorBaseResponse
    >("/announcements/support");
    return res;
  }

  // ASSET TAGS FRAMEWORKS
  async getFrameworks({
    page,
    limit,
    sort,
    query,
  }: {
    page?: number;
    limit?: number;
    sort?: string;
    query?: string;
  }) {
    const res = await axios.get<
      {
        frameworks: AssetTagFrameworkWithCampusDefault[];
        totalCount: number;
      } & ConductorBaseResponse
    >("/assettagframeworks", {
      params: {
        page,
        limit,
        sort,
        query,
      },
    });
    return res;
  }

  async getFramework(id: string) {
    const res = await axios.get<
      {
        framework: AssetTagFramework;
      } & ConductorBaseResponse
    >(`/assettagframeworks/${id}`);
    return res;
  }

  async getCampusDefaultFramework(orgID: string) {
    const res = await axios.get<
      {
        framework: AssetTagFramework | null;
      } & ConductorBaseResponse
    >(`/assettagframeworks/campusdefault/${orgID}`);
    return res;
  }

  async createFramework(framework: AssetTagFramework) {
    const res = await axios.post<
      {
        framework: AssetTagFramework;
      } & ConductorBaseResponse
    >("/assettagframeworks", framework);
    return res;
  }

  async updateFramework(framework: AssetTagFramework) {
    const res = await axios.patch<
      {
        framework: AssetTagFramework;
      } & ConductorBaseResponse
    >(`/assettagframeworks/${framework.uuid}`, framework);
    return res;
  }

  async setAsCampusDefaultFramework(orgID: string, frameworkID: string) {
    const res = await axios.put<ConductorBaseResponse>(`/org/${orgID}`, {
      defaultAssetTagFrameworkUUID: frameworkID,
    });
    return res;
  }

  // ASSETS
  async uploadAgentAttachments(actionId: string, parameters: Record<string, string>, files: FormData) {
    return axios.post<ConductorBaseResponse>(`/agent/attachments/${encodeURIComponent(actionId)}`, files, { headers: { "Content-Type": "multipart/form-data" }, params: { parameters: JSON.stringify(parameters) } });
  }

  async addProjectFile(
    projectID: string,

    file: FormData,

    opts?: AxiosRequestConfig,
  ) {
    const res = await axios.post<ConductorBaseResponse>(
      `/project/${projectID}/files`,
      file,
      {
        headers: {
          "Content-Type": "multipart/form-data",
        },
        ...opts,
      },
    );
    return res;
  }

  async addProjectFileFolder(
    projectID: string,
    name: string,
    parentID?: string,
  ) {
    const res = await axios.post<ConductorBaseResponse>(
      `/project/${projectID}/files/folder`,
      {
        name,
        parentID,
      },
    );
    return res;
  }

  async replaceProjectFile_FormData(
    projectID: string,
    fileID: string,
    file: FormData,
    opts?: AxiosRequestConfig,
  ) {
    const res = await axios.put<ConductorBaseResponse>(
      `/project/${projectID}/files/${fileID}`,
      file,
      {
        headers: {
          "Content-Type": "multipart/form-data",
        },
        ...opts,
      },
    );
    return res;
  }

  async getProjectFileCaptions(projectID: string, fileID: string) {
    const res = await axios.get<
      {
        captions: CloudflareCaptionData[];
      } & ConductorBaseResponse
    >(`/project/${projectID}/files/${fileID}/captions`);
    return res;
  }

  async uploadProjectFileCaptions(
    projectID: string,
    fileID: string,
    captions: FormData,
  ) {
    const res = await axios.put<ConductorBaseResponse>(
      `/project/${projectID}/files/${fileID}/captions`,
      captions,
      {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      },
    );
    return res;
  }

  async getProjectFileEmbedHTML(projectID: string, fileID: string) {
    const res = await axios.get<
      {
        media_id: string;
        embed_url: string;
        embed_html: string;
      } & ConductorBaseResponse
    >(`/project/${projectID}/files/${fileID}/embed`);
    return res;
  }

  /**
   * Requests a pre-authorized Cloudflare Stream upload URL for a project. The
   * server enforces project membership and the organization's video length
   * limit before creating the slot; the returned URL is then uploaded to
   * directly via tus.
   */
  async createStreamUploadURL(
    projectID: string,
    body: { name: string; size: number; durationSeconds: number },
  ) {
    const res = await axios.post<
      {
        uploadURL: string;
        videoID: string;
      } & ConductorBaseResponse
    >(`/project/${projectID}/files/stream-upload-url`, body);
    return res;
  }

  async getPermanentLink(projectID: string, fileID: string) {
    const res = await axios.get<
      {
        url: string;
      } & ConductorBaseResponse
    >(`/project/${projectID}/files/${fileID}/permanent`);
    return res;
  }

  // Authors
  async getAuthors({
    page,
    limit,
    query,
    sort,
  }: {
    page?: number;
    limit?: number;
    query?: string;
    sort?: string;
  }) {
    const res = await axios.get<ConductorInfiniteScrollResponse<Author>>(
      "/authors",
      {
        params: {
          page,
          limit,
          query,
          sort,
        },
      },
    );
    return res;
  }

  /**
   * Activities listed in the public catalog, for the Interactives page.
   */
  async getCommonsActivities(params: CommonsActivitiesParams) {
    const res = await axios.get<
      { activities: CommonsActivitySummary[]; total_items: number } & ConductorBaseResponse
    >("/commons/activities", { params });
    return res;
  }

  /**
   * The public page data for one H5P activity. A 404 means missing, removed
   * or not visible to the caller, which the page deliberately treats alike.
   */
  async getCommonsActivity(activityID: string) {
    const res = await axios.get<
      { activity: CommonsActivity } & ConductorBaseResponse
    >(`/commons/activities/${activityID}`);
    return res;
  }

  /**
   * The signed-in user's activities for My H5P: owned and collaborating.
   */
  async getMyActivities(params: MyActivitiesParams) {
    const res = await axios.get<MyActivitiesResult & ConductorBaseResponse>(
      "/activities/mine",
      { params }
    );
    return res;
  }

  /**
   * Another user's activities, owned or collaborating, by Conductor-local
   * UUID. LibreTexts staff only.
   */
  async getUserActivitiesAdmin(params: { uuid: string; page: number; limit: number }) {
    const res = await axios.get<
      { activities: UserActivityAdminRow[]; total_items: number; has_more: boolean } & ConductorBaseResponse
    >("/user/activities", { params });
    return res;
  }

  /** An activity with everything its edit screen needs. Owners, collaborators and staff only. */
  async getActivityForEditing(activityID: string) {
    const res = await axios.get<
      { activity: EditableActivity; role: ActivityEditorRole; people: ActivityPerson[] } & ConductorBaseResponse
    >(`/activities/${activityID}/authoring`);
    return res;
  }

  async getActivitySubjects() {
    const res = await axios.get<{ subjects: string[] } & ConductorBaseResponse>("/activities/subjects");
    return res;
  }

  /** A token for the H5P editor: `create` without an id, `edit` with one. */
  async getActivityEditorToken(activityID?: string) {
    const res = await axios.post<EditorToken & ConductorBaseResponse>(
      activityID ? `/activities/${activityID}/editor-token` : "/activities/editor-token"
    );
    return res;
  }

  /** A `view` token for a private activity's player; `token` is null for any other. */
  async getActivityViewToken(activityID: string) {
    const res = await axios.post<{ token: string | null; expiresAt?: string } & ConductorBaseResponse>(
      `/activities/${activityID}/view-token`
    );
    return res;
  }

  /** Allocates the H5P content id and creates the activity; returns an edit token for it. */
  async createActivity(metadata: ActivityMetadataInput) {
    const res = await axios.post<
      { activity: { activityID: string; h5pContentID: number } } & EditorToken & ConductorBaseResponse
    >("/activities", metadata);
    return res;
  }

  /** Copies an activity into a new private one the caller owns. */
  async cloneActivity(activityID: string) {
    const res = await axios.post<
      { activity: { activityID: string; h5pContentID: number } } & ConductorBaseResponse
    >(`/activities/${activityID}/clone`);
    return res;
  }

  async updateActivity(activityID: string, update: ActivityMetadataInput & { contentSaved?: EditorSavedContent }) {
    const res = await axios.patch<ConductorBaseResponse>(`/activities/${activityID}`, update);
    return res;
  }

  async deleteActivity(activityID: string) {
    const res = await axios.delete<ConductorBaseResponse>(`/activities/${activityID}`);
    return res;
  }

  /** Users who could be added as collaborators, by name. Owners and staff only. */
  async searchActivityCollaborators(activityID: string, search: string) {
    const res = await axios.get<{ users: ActivityCollaboratorCandidate[] } & ConductorBaseResponse>(
      `/activities/${activityID}/collaborators/search`,
      { params: { search } }
    );
    return res;
  }

  async addActivityCollaborator(activityID: string, uuid: string) {
    const res = await axios.put<{ people: ActivityPerson[] } & ConductorBaseResponse>(
      `/activities/${activityID}/collaborators/${uuid}`
    );
    return res;
  }

  /** `left` is set when the caller removed themselves. */
  async removeActivityCollaborator(activityID: string, uuid: string) {
    const res = await axios.delete<{ people: ActivityPerson[]; left?: boolean } & ConductorBaseResponse>(
      `/activities/${activityID}/collaborators/${uuid}`
    );
    return res;
  }

  async getAuthor(id: string) {
    const res = await axios.get<
      {
        author: Author & { projects: Pick<Project, "projectID" | "title">[] };
      } & ConductorBaseResponse
    >(`/authors/${id}`);
    return res;
  }

  async getAuthorAssets(
    id: string,
    paramsObj?: { page?: number; limit?: number },
  ) {
    const res = await axios.get<
      {
        assets: ConductorSearchResponseFile[];
        total: number;
      } & ConductorBaseResponse
    >(`/authors/${id}/assets`, {
      params: paramsObj,
    });
    return res;
  }

  async createAuthor(author: Omit<Author, "_id" | "orgID" | "nameKey">) {
    const res = await axios.post<
      {
        author: Author;
      } & ConductorBaseResponse
    >("/authors", author);
    return res;
  }

  /** Public search by name or key (no login needed). */
  async searchAuthors(q: string, limit = 10) {
    const res = await axios.get<
      { authors: AuthorSearchResult[] } & ConductorBaseResponse
    >("/authors/search", { params: { q, limit } });
    return res.data;
  }

  async findSimilarAuthors(names: string[], excludeKeys?: string[], excludeIDs?: string[]) {
    const res = await axios.post<
      {
        matches: SimilarAuthorMatch[];
      } & ConductorBaseResponse
    >("/authors/similar", { names, excludeKeys, excludeIDs });
    return res;
  }

  async createAuthorGroup(payload: CreateAuthorGroupPayload) {
    const res = await axios.post<
      {
        author: Author;
      } & ConductorBaseResponse
    >("/authors/groups", payload);
    return res;
  }

  /**
   * `members` (a group's people, existing by key or new) replaces the member list in one call:
   * the server creates the new people and removes them again if the update fails.
   */
  async updateAuthor(
    id: string,
    data: Partial<Omit<Author, "members">> & {
      members?: CreateAuthorGroupPayload["members"];
    },
  ) {
    const res = await axios.patch<
      {
        author: Author;
      } & ConductorBaseResponse
    >(`/authors/${id}`, data);

    return res;
  }

  async deleteAuthor(id: string) {
    const res = await axios.delete<
      {
        deleted: boolean;
      } & ConductorBaseResponse
    >(`/authors/${id}`);
    return res;
  }

  async uploadAuthorImage(id: string, formData: FormData) {
    const res = await axios.post<
      {
        url: string;
        author: Author;
      } & ConductorBaseResponse
    >(`/authors/${id}/picture`, formData, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    });
    return res;
  }

  // Books
  async getBookDetail(bookID: string) {
    const res = await axios.get<
      {
        book: {
          license?: string;
          exportInfo?: {
            customCoverOrg?: string;
            [key: string]: unknown;
          };
          [key: string]: unknown;
        };
      } & ConductorBaseResponse
    >(`/commons/book/${bookID}`);
    return res;
  }

  async getBookPeerReviews(bookID: string) {
    const res = await axios.get<
      {
        reviews: PeerReview[];
      } & ConductorBaseResponse
    >(`/commons/book/${bookID}/peerreviews`);
    return res;
  }

  async getProjectPeerReviewRubric(projectID: string) {
    const res = await axios.get<
      { rubric: PeerReviewRubric } & ConductorBaseResponse
    >("/peerreview/projectrubric", { params: { projectID } });
    return res;
  }

  async getPeerReviewRubric(rubricID: string) {
    const res = await axios.get<
      { rubric: PeerReviewRubric } & ConductorBaseResponse
    >("/peerreview/rubric", { params: { rubricID } });
    return res;
  }

  async getPeerReview(peerReviewID: string) {
    const res = await axios.get<
      { review: PeerReview } & ConductorBaseResponse
    >("/peerreview", { params: { peerReviewID } });
    return res;
  }

  async submitPeerReview(data: Record<string, unknown>) {
    const res = await axios.post<ConductorBaseResponse>("/peerreview", data);
    return res;
  }

  async getBookTOC(bookID: string) {
    const res = await axios.get<
      {
        toc: TableOfContents;
      } & ConductorBaseResponse
    >(`/commons/book/${bookID}/toc`);
    return res;
  }

  async getProjectTOC(projectID: string) {
    const res = await axios.get<
      {
        toc: TableOfContents;
      } & ConductorBaseResponse
    >(`/commons/project/${projectID}/toc`);
    return res;
  }

  async getBookPagesDetails(bookID: string) {
    const nonce = Math.random().toString(36).substring(7);
    const res = await axios.get<
      {
        toc: TableOfContentsDetailed;
      } & ConductorBaseResponse
    >(`/commons/book/${bookID}/pages-details?nonce=${nonce}`);
    return res;
  }

  async getPageDetails(pageID: string, coverPageID: string) {
    const nonce = Math.random().toString(36).substring(7);
    const res = await axios.get<PageDetailsResponse & ConductorBaseResponse>(
      `/commons/pages/${pageID}?coverPageID=${coverPageID}?nonce=${nonce}`,
    );
    return res;
  }

  async getPageAISummary(pageID: string, coverPageID: string) {
    const res = await axios.get<
      {
        summary: string;
      } & ConductorBaseResponse
    >(`/co-author/pages/${pageID}/ai-summary?coverPageID=${coverPageID}`);
    return res;
  }

  async getPageAITags(pageID: string, coverPageID: string) {
    const res = await axios.get<
      {
        tags: string[];
      } & ConductorBaseResponse
    >(`/co-author/pages/${pageID}/ai-tags?coverPageID=${coverPageID}`);
    return res;
  }

  async generatePageImagesAltText(
    pageID: string,
    coverPageID: string,
    overwrite: boolean,
  ) {
    const res = await axios.post<
      {
        success: boolean;
        modified_count: number;
      } & ConductorBaseResponse
    >(`/co-author/pages/${pageID}/ai-alt-text?coverPageID=${coverPageID}`, {
      overwrite,
    });
    return res;
  }

  /**
   * Generates and applies AI-generated summaries, tags, or both, to all pages in a book
   * @param {string} bookID - the cover page of the book to apply the summaries to
   */
  batchGenerateAIMetadata(
    bookID: string,
    config: {
      summaries: { generate: boolean; overwrite: boolean };
      tags: { generate: boolean; overwrite: boolean };
      alttext: { generate: boolean; overwrite: boolean };
    },
  ) {
    return new EventSource(
      `${this.BASE_URL}/co-author/books/${bookID}/ai-metadata-batch`,
      {
        headers: {
          "Content-Type": "application/json",
        },
        withCredentials: true,
        method: "POST",
        body: JSON.stringify(config),
      },
    );
  }

  /**
   * Applies user-supplied summaries and tags to the respective pages in a book
   * @param {string} bookID - the cover page of the book to apply the metadata to
   * @param {Array<{ id: string; summary: string; tags: string[] }>} pages - the pages & data to update
   */
  batchUpdateBookMetadata(
    bookID: string,
    pages: { id: string; summary: string; tags: string[] }[],
  ) {
    return new EventSource(
      `${this.BASE_URL}/co-author/books/${bookID}/update-metadata-batch`,
      {
        headers: {
          "Content-Type": "application/json",
        },
        withCredentials: true,
        method: "POST",
        body: JSON.stringify({ pages }),
      },
    );
  }

  async updatePageDetails(
    pageID: string,
    coverPageID: string,
    data: { summary: string; tags: string[] },
  ) {
    const res = await axios.patch<ConductorBaseResponse>(
      `/commons/pages/${pageID}?coverPageID=${coverPageID}`,
      data,
    );
    return res;
  }

  async bulkUpdatePageTags(
    bookID: string,
    pages: { id: string; tags: string[] }[],
  ) {
    const res = await axios.put<
      {
        failed: number;
        processed: number;
      } & ConductorBaseResponse
    >(`/commons/books/${bookID}/page-tags`, {
      pages,
    });
    return res;
  }

  // Store
  async getStoreProducts({
    limit = 100,
    starting_after,
    category,
    query,
  }: {
    limit?: number;
    starting_after?: string;
    category?: string;
    query?: string;
  } = {}) {
    const res = await axios.get<
      {
        products: StoreProduct[];
        meta: {
          has_more: boolean;
          total_count: number;
          cursor?: string;
        };
      } & ConductorBaseResponse
    >("/store/products", {
      params: {
        limit,
        starting_after,
        category,
        query,
      },
    });
    return res;
  }

  async getStoreProduct(product_id: string) {
    const res = await axios.get<
      { product: StoreProduct } & ConductorBaseResponse
    >(`/store/products/${product_id}`);
    return res;
  }

  async getMostPopularStoreProducts({
    limit = 10,
  }: {
    limit?: number;
  } = {}) {
    const res = await axios.get<
      { products: StoreProduct[] } & ConductorBaseResponse
    >("/store/products/most-popular", {
      params: {
        limit,
      },
    });
    return res;
  }

  async createCheckoutSession({
    items,
    shipping_option_id,
    shipping_address,
    digital_delivery_option,
    digital_delivery_account,
  }: {
    items: StoreCheckoutSessionItem[];
    shipping_option_id: number | "digital_delivery_only";
    shipping_address: StoreCheckoutForm;
    digital_delivery_option?: StoreDigitalDeliveryOption | null;
    digital_delivery_account?: string | null;
  }) {
    const res = await axios.post<
      {
        session_id: string;
        checkout_url: string;
      } & ConductorBaseResponse
    >("/store/checkout/session", {
      items,
      shipping_option_id,
      shipping_address,
      ...(digital_delivery_option && { digital_delivery_option }),
      ...(digital_delivery_account && { digital_delivery_account }),
    });
    return res;
  }

  async getShippingOptions({
    items,
    shipping_address,
  }: {
    items: StoreCheckoutSessionItem[];
    shipping_address: Pick<
      StoreCheckoutForm,
      "address_line_1" | "state" | "postal_code" | "country" | "city"
    >;
  }) {
    const res = await axios.post<
      {
        options: StoreGetShippingOptionsRes;
        cart_reconciliation?: StoreCartReconciliation;
      } & ConductorBaseResponse
    >("/store/checkout/shipping-options", {
      items,
      shipping_address,
    });
    return res;
  }

  async validateAddress({
    shipping_address,
  }: {
    shipping_address: StoreAddressFields;
  }) {
    const res = await axios.post<
      StoreValidateAddressRes & ConductorBaseResponse
    >("/store/checkout/validate-address", {
      shipping_address,
    });
    return res;
  }

  async adminGetStoreOrders(params: {
    starting_after?: string;
    limit?: number;
    status?: string;
    lulu_status?: string;
    query?: string;
  }) {
    const res = await axios.get<
      ConductorInfiniteScrollResponse<StoreOrderListItem>
    >("/store/admin/orders", {
      params,
    });
    return res;
  }

  async adminGetStoreOrder(order_id: string) {
    const res = await axios.get<
      { data: StoreOrderWithStripeSession } & ConductorBaseResponse
    >(`/store/admin/orders/${order_id}`);
    return res;
  }

  async adminResubmitPrintJob(order_id: string) {
    // Success returns the created Lulu print job, not the order. The failure branch may carry a
    // `code`/`warnings` pair when the server refused an incomplete payload -- see
    // `ResubmitPrintJobRefusal`.
    const res = await axios.post<
      { err: false; data: unknown } | ResubmitPrintJobRefusal
    >(`/store/admin/orders/${order_id}/resubmit`);
    return res;
  }

  async adminGetPrintJobPayload(order_id: string) {
    const res = await axios.get<
      { data: ManualPrintJobPayloadResponse } & ConductorBaseResponse
    >(`/store/admin/orders/${order_id}/print-job-payload`);
    return res;
  }

  async adminSubmitManualPrintJob(
    order_id: string,
    payload: ManualPrintJobPayload,
  ) {
    const res = await axios.post<{ data: unknown } & ConductorBaseResponse>(
      `/store/admin/orders/${order_id}/print-job`,
      payload,
    );
    return res;
  }

  // Central Identity
  async getCentralIdentityOrgs({
    activePage,
    limit,
    query,
  }: {
    activePage?: number;
    limit?: number;
    query?: string;
  } = {}) {
    const res = await axios.get<
      {
        orgs: CentralIdentityOrg[];
        totalCount: number;
      } & ConductorBaseResponse
    >("/central-identity/orgs", {
      params: {
        activePage,
        limit,
        query,
      },
    });
    return res;
  }

  async getCentralIdentityOrg({ orgId }: { orgId: string }) {
    const res = await axios.get<
      {
        org: CentralIdentityOrg;
      } & ConductorBaseResponse
    >(`/central-identity/orgs/${orgId}`);
    return res;
  }

  async postCentralIdentityOrg({
    name,
    logo,
    systemId,
  }: {
    name: string;
    logo?: string;
    systemId?: number;
  }) {
    const res = await axios.post<
      {
        org: CentralIdentityOrg;
      } & ConductorBaseResponse
    >("/central-identity/orgs", {
      name,
      logo,
      systemId,
    });
    return res;
  }

  async patchCentralIdentityOrg({
    orgId,
    name,
  }: {
    orgId: number;
    name?: string;
  }) {
    const res = await axios.patch<
      {
        org: CentralIdentityOrg;
      } & ConductorBaseResponse
    >(`/central-identity/orgs/${orgId}`, {
      name,
    });
    return res;
  }

  async getCentralIdentityOrgAdmins(orgId: number | string) {
    const res = await axios.get<
      {
        admins: CentralIdentityOrgAdminResult[];
      } & ConductorBaseResponse
    >(`/central-identity/orgs/${orgId}/admins`);
    return res;
  }

  async getCentralIdentitySystems({
    activePage,
    limit,
  }: {
    activePage?: number;
    limit?: number;
  } = {}) {
    const res = await axios.get<
      {
        systems: CentralIdentitySystem[];
        totalCount: number;
      } & ConductorBaseResponse
    >("/central-identity/systems", {
      params: {
        activePage,
        limit,
      },
    });
    return res;
  }

  async postCentralIdentitySystem({
    name,
    logo,
  }: {
    name: string;
    logo?: string;
  }) {
    const res = await axios.post<
      {
        system: CentralIdentitySystem;
      } & ConductorBaseResponse
    >("/central-identity/systems", {
      name,
      logo,
    });
    return res;
  }

  async getCentralIdentitySystem({ systemId }: { systemId: string }) {
    const res = await axios.get<
      {
        system: CentralIdentitySystem;
      } & ConductorBaseResponse
    >(`/central-identity/systems/${systemId}`);
    return res;
  }

  async putCentralIdentitySystem({
    systemId,
    name,
    logo,
  }: {
    systemId: string;
    name?: string;
    logo?: string;
  }) {
    const res = await axios.put<
      {
        system: CentralIdentitySystem[];
      } & ConductorBaseResponse
    >(`/central-identity/systems/${systemId}`, {
      name,
      logo,
    });
    return res;
  }

  async getCentralIdentityADAPTOrgs({
    activePage,
    limit,
    query,
  }: {
    activePage?: number;
    limit?: number;
    query?: string;
  }) {
    const res = await axios.get<
      {
        orgs: string[];
        totalCount: number;
      } & ConductorBaseResponse
    >("/central-identity/adapt-orgs", {
      params: {
        activePage,
        limit,
        query,
      },
    });
    return res;
  }

  async getCentralIdentityApps() {
    const res = await axios.get<
      {
        applications: CentralIdentityApp[];
      } & ConductorBaseResponse
    >("/central-identity/apps");
    return res;
  }

  async getCentralIdentityPublicApps() {
    return await axios.get<{ applications: CentralIdentityApp[] }>(
      "/central-identity/public/apps",
    );
  }

  async getCentralIdentityLicenses() {
    const res = await axios.get<
      {
        licenses: CentralIdentityLicense[];
      } & ConductorBaseResponse
    >("/central-identity/licenses");
    return res;
  }

  async getCentralIdentityUsers({
    page,
    limit,
    query,
    sort,
    order,
    academy_online,
    admin_role,
  }: {
    page?: number;
    limit?: number;
    query?: string;
    /** Omit to let LibreOne pick its default (relevance when `query` is set). */
    sort?: CentralIdentityUserSort;
    order?: CentralIdentitySortOrder;
    academy_online?: number[];
    admin_role?: string[];
  }) {
    const res = await axios.get<
      {
        total: number;
        users: CentralIdentityUser[];
      } & ConductorBaseResponse
    >("/central-identity/users", {
      params: {
        ...(page ? { page } : {}),
        ...(limit ? { limit } : {}),
        ...(query ? { query } : {}),
        ...(sort ? { sort } : {}),
        ...(order ? { order } : {}),
        ...(academy_online?.length ? { academy_online } : {}),
        ...(admin_role?.length ? { admin_role } : {}),
      },
    });
    return res;
  }

  async getCentralIdentityServices({
    activePage,
    limit,
    query,
    sort,
  }: {
    activePage?: number;
    limit?: number;
    query?: string;
    sort?: string;
  }) {
    const res = await axios.get<
      {
        services: CentralIdentityService[];
        totalCount: number;
      } & ConductorBaseResponse
    >("/central-identity/services", {
      params: {
        ...(activePage ? { activePage } : {}),
        ...(limit ? { limit } : {}),
        ...(query ? { query } : {}),
        ...(sort ? { sort } : {}),
      },
    });
    return res;
  }

  async updateCentralIdentityService(body: { body: string }, id: number) {
    const res = await axios.put<ConductorBaseResponse>(
      `/central-identity/services/${id}`,
      body,
    );

    return res;
  }

  async getCentralIdentityVerificationRequests(queryParams: {
    page?: number;
    limit?: number;
    status?: "open" | "closed";
  }) {
    const res = await axios.get<
      {
        requests: CentralIdentityVerificationRequest[];
        totalCount: number;
      } & ConductorBaseResponse
    >("/central-identity/verification-requests", {
      params: queryParams,
    });
    return res;
  }

  async getCentralIdentityUser(uuid: string) {
    const res = await axios.get<
      {
        user: CentralIdentityUser;
      } & ConductorBaseResponse
    >(`/central-identity/users/${uuid}`);
    return res;
  }

  async getCentralIdentityUserApplications(uuid: string) {
    const res = await axios.get<
      {
        applications: CentralIdentityApp[];
      } & ConductorBaseResponse
    >(`/central-identity/users/${uuid}/applications`);
    return res;
  }

  async updateCentralIdentityUser(
    uuid: string,
    data: Partial<CentralIdentityUser>,
  ) {
    const res = await axios.patch<
      {
        user: CentralIdentityUser;
      } & ConductorBaseResponse
    >(`/central-identity/users/${uuid}`, data);
    return res;
  }

  async changeCentralIdentityUserEmail(uuid: string, email: string) {
    const res = await axios.put<
      {
        user: CentralIdentityUser;
      } & ConductorBaseResponse
    >(`/central-identity/users/${uuid}/email`, { email });
    return res;
  }

  async changeCentralIdentityUserPassword(uuid: string, newPassword: string) {
    const res = await axios.post<
      {
        sessions_invalidated?: boolean;
      } & ConductorBaseResponse
    >(`/central-identity/users/${uuid}/password`, { new_password: newPassword });
    return res;
  }

  async disableCentralIdentityUser(uuid: string, reason: string) {
    const res = await axios.patch<ConductorBaseResponse>(
      `/central-identity/users/${uuid}/disable`,
      { reason },
    );
    return res;
  }

  async deleteCentralIdentityUser(uuid: string) {
    const res = await axios.delete<ConductorBaseResponse>(
      `/central-identity/users/${uuid}`,
    );
    return res;
  }

  async reEnableCentralIdentityUser(uuid: string) {
    const res = await axios.patch<ConductorBaseResponse>(
      `/central-identity/users/${uuid}/re-enable`,
    );
    return res;
  }

  async updateCentralIdentityUserOrgs(
    uuid: string,
    orgs: Array<string | number>,
  ) {
    const res = await axios.post<ConductorBaseResponse>(
      `/central-identity/users/${uuid}/orgs`,
      { orgs },
    );
    return res;
  }

  async updateCentralIdentityUserOrgAdminRole(
    uuid: string,
    orgId: string | number,
    admin_role: string,
  ) {
    const res = await axios.patch<ConductorBaseResponse>(
      `/central-identity/users/${uuid}/orgs/${orgId}/admin-role`,
      { admin_role },
    );
    return res;
  }

  async updateCentralIdentityUserAcademyOnlineAccess(
    uuid: string,
    data: EditAcademyOnlineAccessFormValues,
  ) {
    const res = await axios.patch<
      {
        user: CentralIdentityUser;
      } & ConductorBaseResponse
    >(`/central-identity/users/${uuid}/academy-online`, data);
    return res;
  }

  async getCentralIdentityUserAppLicenses(uuid: string) {
    const res = await axios.get<
      {
        licenses: CentralIdentityUserLicenseResult[];
      } & ConductorBaseResponse
    >(`/central-identity/users/${uuid}/app-licenses`);
    return res;
  }

  async grantCentralIdentityAppLicense(data: {
    user_id?: string;
    org_id?: string;
    application_license_id: string;
  }) {
    const res = await axios.post<
      {
        entity_id: string;
        application_license_id: string;
      } & ConductorBaseResponse
    >("/central-identity/app-licenses/grant", data);
    return res;
  }

  async revokeCentralIdentityAppLicense(
    // Either user_id or org_id must be present, but not both
    data: { user_id?: string; org_id?: string; application_license_id: string },
  ) {
    const res = await axios.post<
      {
        entity_id: string;
        application_license_id: string;
      } & ConductorBaseResponse
    >("/central-identity/app-licenses/revoke", data);
    return res;
  }

  async bulkGenerateCentralIdentityAppLicenseAccessCodes(
    application_license_id: string,
    quantity: number,
  ) {
    const res = await axios.post(
      `/central-identity/app-licenses/${application_license_id}/bulk-generate`,
      {
        quantity,
      },
    );
    return res;
  }

  async getCentralIdentityAvailableAppLicenses() {
    const res = await axios.get<
      {
        licenses: CentralIdentityAppLicense[];
      } & ConductorBaseResponse
    >("/central-identity/app-licenses");
    return res;
  }

  // Client Config
  async getClientConfig() {
    return await axios.get<{ data: ClientConfig } & ConductorBaseResponse>(
      "/config",
    );
  }

  // Commons
  async getCommonsCatalog(params?: {
    activePage?: number;
    limit?: number;
    seed?: number;
  }) {
    return await axios.get<
      {
        books: BookWithAutoMatched[];
        numTotal: number;
        hasMore: boolean;
        seed: number;
      } & ConductorBaseResponse
    >("/commons/catalog", { params });
  }

  async getMasterCatalog(params?: { search?: string; sort?: string }) {
    return await axios.get<
      {
        books: Book[];
      } & ConductorBaseResponse
    >("/commons/mastercatalog", { params });
  }

  async getMasterCatalogV2() {
    return await axios.get<MasterCatalogV2Response & ConductorBaseResponse>(
      "/commons/mastercatalog/v2",
    );
  }

  async getADAPTCommonsCourses() {
    return await axios.get<
      {
        courses: Homework[];
      } & ConductorBaseResponse
    >("/commons/homework/adapt");
  }

  async syncWithLibraries() {
    return await axios.post<{ msg: string } & ConductorBaseResponse>(
      "/commons/syncwithlibs",
    );
  }

  async enableBookOnCommons(bookID: string) {
    return await axios.put<ConductorBaseResponse>(
      `/commons/catalogs/addresource`,
      {
        bookID,
      },
    );
  }

  async disableBookOnCommons(bookID: string) {
    return await axios.put<ConductorBaseResponse>(
      `/commons/catalogs/removeresource`,
      { bookID },
    );
  }

  async excludeBookFromAutoCatalogMatching(bookID: string) {
    return await axios.put<ConductorBaseResponse>(
      `/commons/catalogs/exclude-auto-match`,
      { bookID },
    );
  }

  /**
   * Gets a download URL for a file in the Commons.
   * At some point we should determine if this can be
   * replace entirely with @link getFileDownloadURL from the
   * Projects API, but for now this is a separate endpoint.
   */
  async getCommonsDownloadFileURL(bookID: string, fileID: string) {
    const res = await axios.get<{ url: string } & ConductorBaseResponse>(
      `/commons/book/${bookID}/files/${fileID}/download`,
    );
    return res;
  }

  // Harvest Requests
  async createHarvestRequest(data: HarvestRequest) {
    const res = await axios.post<ConductorBaseResponse>(
      "/harvestingrequest",
      data,
    );
    return res;
  }

  // Search
  async recordSearchQuery(params: { query: string; scope: string }) {
    const res = await axios.post<ConductorBaseResponse>(
      "/search/record",
      params,
    );
    return res;
  }

  async getAutoCompleteSuggestions(query: string, limit?: number) {
    const res = await axios.get<
      { numResults: number; results: string[] } & ConductorBaseResponse
    >("/search/autocomplete", {
      params: {
        query,
        limit,
      },
    });
    return res;
  }

  async getAssetFilterOptions() {
    const res = await axios.get<
      {
        licenses: string[];
        orgs: string[];
        fileTypes: string[];
        people: ProjectFileAuthor[];
        customFilters: CustomFilter[];
      } & ConductorBaseResponse
    >("/search/asset-filters");
    return res;
  }

  async getAuthorFilterOptions() {
    const res = await axios.get<
      {
        primaryInstitutions: string[];
      } & ConductorBaseResponse
    >("/search/author-filters");
    return res;
  }

  async getProjectFilterOptions() {
    const res = await axios.get<
      {
        statuses: string[];
      } & ConductorBaseResponse
    >("/search/project-filters");
    return res;
  }

  async assetsSearch(params: AssetSearchParams) {
    const res = await axios.get<
      ConductorSearchResponse<"assets"> & ConductorBaseResponse
    >("/search/assets", {
      params: {
        ...params,
      },
    });
    return res;
  }

  async authorsSearch(params: AuthorSearchParams) {
    const res = await axios.get<
      ConductorSearchResponse<"authors"> & ConductorBaseResponse
    >("/search/authors", {
      params: {
        ...params,
      },
    });
    return res;
  }

  async booksSearchV2(params: BookSearchParams) {
    const res = await axios.get<
      ConductorSearchResponse<"books"> & ConductorBaseResponse
    >("/search/books-v2", {
      params: {
        ...params,
      },
    });
    return res;
  }

  async homeworkSearch(params: HomeworkSearchParams) {
    const res = await axios.get<
      ConductorSearchResponse<"homework"> & ConductorBaseResponse
    >("/search/homework", {
      params: {
        ...params,
      },
    });
    return res;
  }

  async miniReposSearch(params: MiniRepoSearchParams) {
    const res = await axios.get<
      ConductorSearchResponse<"minirepos"> & ConductorBaseResponse
    >("/search/minirepos", {
      params: {
        ...params,
      },
    });
    return res;
  }

  async projectsSearchV2(params: ProjectSearchParams) {
    const res = await axios.get<
      ConductorSearchResponse<"projects"> & ConductorBaseResponse
    >("/search/projects-v2", {
      params: {
        ...params,
      },
    });
    return res;
  }

  async usersSearch(params: UserSearchParams) {
    const res = await axios.get<
      ConductorSearchResponse<"users"> & ConductorBaseResponse
    >("/search/users", {
      params: {
        ...params,
      },
    });
    return res;
  }

  // Libraries
  async getLibraries() {
    const res = await axios.get<
      {
        libraries: Library[];
      } & ConductorBaseResponse
    >("/commons/libraries");
    return res;
  }

  async getLibraryBySubdomain(subdomain: string, includeHidden?: boolean) {
    const res = await axios.get<
      {
        library: Library;
      } & ConductorBaseResponse
    >(`/commons/libraries/${subdomain}`, {
      params: {
        includeHidden,
      },
    });
    return res;
  }

  /**
   * Lists the shelves one level beneath `path` on a library. Omit `path` for the
   * library's sync roots (`Bookshelves`, `Courses`).
   */
  async getLibraryShelves(subdomain: string, path?: string) {
    const res = await axios.get<
      { shelves: LibraryShelfNode[] } & ConductorBaseResponse
    >(`/commons/libraries/${subdomain}/shelves`, {
      params: path ? { path } : undefined,
    });
    return res.data;
  }

  /**
   * Finds every library carrying the same shelf path, so one shelf can be added
   * across all of them at once. Libraries without the path are simply absent.
   */
  async findShelfAcrossLibraries(path: string) {
    const res = await axios.get<
      {
        path: string;
        matches: CollectionShelf[];
        checked: number;
      } & ConductorBaseResponse
    >("/commons/libraries/shelves/search", { params: { path } });
    return res.data;
  }

  // Organization
  async getCampusAdmins(orgID: string) {
    return await axios.get<GetCampusAdminResponse>(
      `/org/${orgID}/campus-admins`,
    );
  }

  async updateOrganization(orgID: string, data: Partial<Organization>) {
    const res = await axios.put<
      { updatedOrg: Organization } & ConductorBaseResponse
    >(`/org/${orgID}`, data);
    return res;
  }

  async updateAutomaticCatalogMatchingSettings(
    orgID: string,
    params: {
      autoCatalogMatchingEnabled: boolean;
    },
  ) {
    const res = await axios.patch<ConductorBaseResponse>(
      `/org/${orgID}/automatic-catalog-matching`,
      params,
    );
    return res;
  }

  //Projects
  async getAddableTeamMembers(params: {
    projectID: string;
    searchString: string;
    includeOutsideOrg: boolean;
    page?: number;
    limit?: number;
  }) {
    const queryParams = new URLSearchParams({
      search: params.searchString,
      includeOutsideOrg: params.includeOutsideOrg.toString(),
      page: params.page?.toString() || "1",
      limit: params.limit?.toString() || "20",
    });
    const res = await axios.get<
      { users: AddableProjectTeamMember[] } & ConductorBaseResponse
    >(`/project/${params.projectID}/team/addable?${queryParams}`);

    return res;
  }

  async reSyncProjectTeamBookAccess(
    projectID: string,
    cascade: "delta" | "absolute" = "delta",
  ) {
    const res = await axios.put<ConductorBaseResponse>(
      `/project/${projectID}/team/re-sync`,
      { cascade },
    );
    return res;
  }

  async getPinnedProjects() {
    const res = await axios.get<
      {
        pinned: NonNullable<User["pinnedProjects"]>;
      } & ConductorBaseResponse
    >("/projects/pinned");
    return res;
  }

  async getRecentProjects() {
    const res = await axios.get<
      {
        projects: Project[];
      } & ConductorBaseResponse
    >("/projects/recent");
    return res;
  }

  async getUserProjects() {
    const res = await axios.get<
      {
        projects: Project[];
      } & ConductorBaseResponse
    >("/projects/all");
    return res;
  }

  async updateUserPinnedProjects(
    data:
      | {
        action: "add-project" | "move-project";
        folder: string;
        projectID: string;
      }
      | {
        action: "remove-project";
        projectID: string;
      }
      | {
        action: "add-folder" | "remove-folder";
        folder: string;
      },
  ) {
    const res = await axios.patch<ConductorBaseResponse>(
      "/user/projects/pinned",
      data,
    );
    return res;
  }

  /**
   * Per-user UX record-keeping: fetch which one-off UI prompts (banners,
   * welcome dialogs, tours) the current user has seen/dismissed/completed.
   */
  async getUserUXAcknowledgments() {
    const res = await axios.get<
      { acknowledgments: UXAcknowledgmentMap } & ConductorBaseResponse
    >("/user/ux-acknowledgments");
    return res;
  }

  async recordUserUXAcknowledgment(
    key: string,
    data?: { status?: UXAcknowledgmentStatus; data?: Record<string, unknown> },
  ) {
    const res = await axios.post<
      {
        key: string;
        acknowledgment: UXAcknowledgmentEntry | null;
      } & ConductorBaseResponse
    >(`/user/ux-acknowledgments/${key}`, data ?? {});
    return res;
  }

  async deleteUserUXAcknowledgment(key: string) {
    const res = await axios.delete<{ key: string } & ConductorBaseResponse>(
      `/user/ux-acknowledgments/${key}`,
    );
    return res;
  }

  // WHAT'S NEW IN CONDUCTOR
  /**
   * The single What's New entry the current user should be offered, or null.
   * Only the newest published, non-stale, non-expired entry is ever returned.
   */
  async getActiveWhatsNew() {
    const res = await axios.get<
      { entry: WhatsNewEntry | null } & ConductorBaseResponse
    >("/whats-new/active");
    return res;
  }

  async getWhatsNewEntries(params?: {
    page?: number;
    limit?: number;
    status?: WhatsNewStatus;
  }) {
    const res = await axios.get<
      ConductorInfiniteScrollResponse<WhatsNewEntryAdmin>
    >("/whats-new", { params });
    return res;
  }

  async createWhatsNewEntry(entry: WhatsNewEntryPayload) {
    const res = await axios.post<
      { entry: WhatsNewEntryAdmin } & ConductorBaseResponse
    >("/whats-new", entry);
    return res;
  }

  async updateWhatsNewEntry(id: string, entry: WhatsNewEntryPayload) {
    const res = await axios.patch<
      { entry: WhatsNewEntryAdmin } & ConductorBaseResponse
    >(`/whats-new/${id}`, entry);
    return res;
  }

  async deleteWhatsNewEntry(id: string) {
    const res = await axios.delete<
      { deleted: boolean } & ConductorBaseResponse
    >(`/whats-new/${id}`);
    return res;
  }

  async getPublicProjects(params?: { page?: number; limit?: number }) {
    const res = await axios.get<
      {
        projects: Project[];
        totalCount: number;
      } & ConductorBaseResponse
    >("/projects/public", {
      params,
    });
    return res;
  }
  async getProject(projectID: string) {
    const res = await axios.get<
      {
        project: Project;
      } & ConductorBaseResponse
    >("/project", {
      params: {
        projectID,
      },
    });
    return res;
  }

  async flagProject(projectID: string, flagOption: string, flagDescrip?: string) {
    const res = await axios.put<ConductorBaseResponse>("/project/flag", {
      projectID,
      flagOption,
      ...(flagDescrip ? { flagDescrip } : {}),
    });
    return res;
  }

  async clearProjectFlag(projectID: string) {
    const res = await axios.put<ConductorBaseResponse>("/project/flag/clear", {
      projectID,
    });
    return res;
  }

  async getProjectTasks(projectID: string) {
    const res = await axios.get<
      {
        tasks: ProjectTask[];
      } & ConductorBaseResponse
    >("/project/tasks", {
      params: {
        projectID,
      },
    });
    return res;
  }

  async createTask(data: {
    projectID: string;
    title: string;
    status: TaskStatus;
    description?: string;
    parent?: string;
    startDate?: string;
    endDate?: string;
  }) {
    const res = await axios.post<ConductorBaseResponse>("/project/task", data);
    return res;
  }

  async updateTask(data: {
    taskID: string;
    projectID?: string;
    title?: string;
    description?: string;
    status?: TaskStatus;
    startDate?: string;
    endDate?: string;
    dependencies?: string[];
  }) {
    const res = await axios.put<ConductorBaseResponse>("/project/task", data);
    return res;
  }

  async deleteTask(taskID: string) {
    const res = await axios.delete<ConductorBaseResponse>("/project/task", {
      data: {
        taskID,
      },
    });
    return res;
  }

  async batchAddTasks(data: {
    projectID: string;
    tasks: number;
    titlePrefix: string;
    addSubtasks?: boolean;
    subtasks?: number;
    subtitlePrefix?: string;
  }) {
    const res = await axios.post<ConductorBaseResponse>(
      "/project/task/batchadd",
      data
    );
    return res;
  }

  async addTaskAssignee(data: {
    projectID: string;
    taskID: string;
    assignee: string;
    subtasks: boolean;
  }) {
    const res = await axios.put<ConductorBaseResponse>(
      "/project/task/assignees/add",
      data
    );
    return res;
  }

  async addAllTaskAssignees(data: {
    projectID: string;
    taskID: string;
    subtasks: boolean;
  }) {
    const res = await axios.put<ConductorBaseResponse>(
      "/project/task/assignees/add-all",
      data
    );
    return res;
  }

  async removeTaskAssignee(data: {
    projectID: string;
    taskID: string;
    assignee: string;
    subtasks: boolean;
  }) {
    const res = await axios.put<ConductorBaseResponse>(
      "/project/task/assignees/remove",
      data
    );
    return res;
  }

  async getTaskMessages(taskID: string) {
    const res = await axios.get<
      {
        messages: any[];
      } & ConductorBaseResponse
    >("/project/task/messages", {
      params: {
        taskID,
      },
    });
    return res;
  }

  async updateProject(project: Pick<Project, "projectID"> & Partial<Project>) {
    const res = await axios.put<ConductorBaseResponse>("/project", project);
    return res;
  }

  async deleteProject(projectID: string) {
    const res = await axios.delete(`/project/${projectID}`);
    return res;
  }

  async getProjectBatchUpdateJobs(projectID: string) {
    return await axios.get<
      {
        project_id: string;
        batch_update_jobs: ProjectBookBatchUpdateJob[];
      } & ConductorBaseResponse
    >(`/project/${projectID}/batch-update-jobs`);
  }

  async uploadProjectThumbnail(projectID: string, formData: FormData) {
    const res = await axios.put(`/project/${projectID}/thumbnail`, formData, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    });
    return res;
  }

  async getTags() {
    const res = await axios.get<{ tags: ProjectTag[] } & ConductorBaseResponse>(
      "projects/tags/org",
    );
    return res;
  }

  async getCIDDescriptors(detailed?: boolean) {
    const res = await axios.get<
      {
        descriptors: CIDDescriptor[];
      } & ConductorBaseResponse
    >("/c-ids", {
      params: {
        detailed,
      },
    });
    return res;
  }

  async getProjectFiles(
    projectID: string,
    folderID?: string,
    publicOnly = false,
  ) {
    const res = await axios.get<
      {
        files: ProjectFile[];
        path: { fileID: string; name: string }[];
      } & ConductorBaseResponse
    >(`/project/${projectID}/files/content/${folderID ? folderID : ""}`, {
      params: {
        ...(publicOnly ? { publicOnly } : {}),
      },
    });
    return res;
  }
  async getProjectFile(projectID: string, fileID: string) {
    const res = await axios.get<
      {
        file: ProjectFile;
        videoStreamURL?: string;
      } & ConductorBaseResponse
    >(`/project/${projectID}/files/${fileID}`);
    return res;
  }

  async getFileDownloadURL(
    projectID: string,
    fileID: string,
    shouldIncrement?: boolean,
  ) {
    const res = await axios.get<
      {
        url: string;
      } & ConductorBaseResponse
    >(`/project/${projectID}/files/${fileID}/download`, {
      params: {
        shouldIncrement,
      },
    });
    return res;
  }

  async bulkDownloadFiles(projectID: string, fileIDs: string[]) {
    const arrQuery = fileIDs.map((id) => `fileID=${id}`).join(`&`);
    const res = await axios.get<{ file?: string } & ConductorBaseResponse>(
      `/project/${projectID}/files/bulk`,
      {
        params: {
          fileIDs: arrQuery,
        },
      },
    );
    return res;
  }

  async bulkUpdateProjectFiles(
    projectID: string,
    fileIDs: string[],
    data: {
      tags: AssetTag[];
      tagMode: "replace" | "append";
    },
  ) {
    return await axios.patch<{ files: ProjectFile[] } & ConductorBaseResponse>(
      `/project/${projectID}/files/bulk`,
      {
        fileIDs,
        ...data,
      },
    );
  }

  /**
   * Bulk-updates licensing, authorship, and publisher metadata on the given files.
   * Only include fields the user set — omitted fields are left unchanged on each file.
   * Selected folder IDs are expanded to their descendant files server-side.
   */
  async bulkUpdateProjectFileMetadata(
    projectID: string,
    fileIDs: string[],
    data: {
      license?: Partial<License>;
      primaryAuthor?: string;
      originalPublisher?: { name?: string; url?: string };
    },
  ) {
    return await axios.patch<{ updatedCount: number } & ConductorBaseResponse>(
      `/project/${projectID}/files/bulk/metadata`,
      {
        fileIDs,
        ...data,
      },
    );
  }

  async getPublicProjectFiles(params?: { page?: number; limit?: number }) {
    const res = await axios.get<
      {
        files: ConductorSearchResponseFile[];
        totalCount: number;
      } & ConductorBaseResponse
    >("/projects/files/public", {
      params,
    });
    return res;
  }

  async requestProjectPublishing(projectID: string) {
    const res = await axios.post<ConductorBaseResponse>("/project/publishing", {
      projectID,
    });
    return res;
  }

  // Knowledge Base
  async getKBDocLinks() {
    const res = await axios.get<
      { links: Partial<Record<DocLinkKey, string>> } & ConductorBaseResponse
    >("/kb/doc-links");
    return res;
  }

  async getKBOEmbed(url: string) {
    const res = await axios.get<{ oembed: string } & ConductorBaseResponse>(
      "/kb/oembed",
      {
        params: { url },
      },
    );
    return res;
  }

  // Support
  async getSupportQueues({ withCount }: { withCount?: boolean } = {}) {
    const res = await axios.get<
      {
        queues: SupportQueue[];
      } & ConductorBaseResponse
    >("/support-queues", {
      params: {
        ...(withCount ? { with_count: withCount } : {}),
      },
    });
    return res;
  }

  async getSupportQueueMetrics(slug: string) {
    const res = await axios.get<
      {
        metrics: SupportQueueMetrics;
      } & ConductorBaseResponse
    >(`/support-queues/${slug}/metrics`);
    return res;
  }

  async getQueueAutoAssignConfig() {
    const res = await axios.get<
      {
        queues: SupportQueueAutoAssignConfig[];
      } & ConductorBaseResponse
    >("/support-queues/auto-assign-config");
    return res;
  }

  async updateQueueAutoAssignConfig(
    id: string,
    config: { auto_assign_enabled: boolean; auto_assign_uuids: string[] },
  ) {
    const res = await axios.put<
      {
        queue: SupportQueueAutoAssignConfig;
      } & ConductorBaseResponse
    >(`/support-queues/${id}/auto-assign-config`, config);
    return res;
  }

  async deleteTicket(ticketID: string) {
    const res = await axios.delete<ConductorBaseResponse>(
      `/support/ticket/${ticketID}`,
    );
    return res;
  }

  async bulkUpdateTickets({
    tickets,
    assignee,
    priority,
    status,
    queue,
  }: {
    tickets: string[];
    assignee?: string[];
    priority?: string;
    status?: string;
    queue?: string;
  }) {
    return await axios.patch<{ updated_count: number } & ConductorBaseResponse>(
      `/support/ticket/bulk-update`,
      {
        tickets,
        assignee,
        priority,
        status,
        queue,
      },
    );
  }

  async getTicketAttachmentURL(
    ticketID: string,
    attachmentID: string,
    guestAccessKey?: string,
  ) {
    const res = await axios.get<
      {
        url: string;
      } & ConductorBaseResponse
    >(`/support/ticket/${ticketID}/attachments/${attachmentID}`, {
      params: {
        ...(guestAccessKey ? { accessKey: guestAccessKey } : {}),
      },
    });
    return res;
  }

  async createProjectFromHarvestingRequest(ticketID: string) {
    return await axios.post<
      {
        project: Project;
      } & ConductorBaseResponse
    >(`/support/ticket/${ticketID}/create-project-from-harvesting-request`);
  }

  // Commons Collections
  async getCollection(collectionIDOrTitle: string) {
    return await axios.get<
      {
        collection: Collection;
      } & ConductorBaseResponse
    >(`/commons/collection/${encodeURIComponent(collectionIDOrTitle)}`);
  }

  async getCollectionResources({
    collIDOrTitle,
    limit,
    page,
    query,
    sort,
  }: {
    collIDOrTitle?: string;
    limit?: number;
    page?: number;
    query?: string | null;
    sort?: string;
  }) {
    return await axios.get<
      {
        resources: CollectionResource[];
        total_items: number;
        cursor?: number;
      } & ConductorBaseResponse
    >(
      `/commons/collection/${encodeURIComponent(
        collIDOrTitle ?? "",
      )}/resources`,
      {
        params: {
          page,
          limit,
          sort,
          query,
        },
      },
    );
  }

  async getCommonsCollections({
    limit,
    page,
    query,
    sort,
    sortDirection,
  }: {
    limit?: number;
    page?: number;
    query?: string | null;
    sort?: string;
    sortDirection?: SortDirection;
  }) {
    return await axios.get<
      {
        collections: Collection[];
        total_items: number;
        cursor?: number;
      } & ConductorBaseResponse
    >(`/commons/collections`, {
      params: {
        limit,
        page,
        query,
        sort,
        sortDirection,
      },
    });
  }

  async getAllCollections({
    limit,
    page,
    query,
    sort,
    sortDirection,
  }: {
    limit?: number;
    page?: number;
    query?: string | null;
    sort?: string;
    sortDirection?: SortDirection;
  }) {
    return await axios.get<
      {
        collections: Collection[];
        total_items: number;
      } & ConductorBaseResponse
    >(`/commons/collections/all`, {
      params: {
        limit,
        page,
        query,
        sort,
        sortDirection,
      },
    });
  }

  async deleteCollection(id: string) {
    return await axios.delete<ConductorBaseResponse>(
      `/commons/collection/${id}`,
    );
  }

  async deleteCollectionResource(collID: string, resourceID: string) {
    return await axios.delete<ConductorBaseResponse>(
      `/commons/collection/${collID}/resources/${resourceID}`,
    );
  }

  // SUPPORT
  async getSupportTicket(ticketID: string) {
    return await axios.get<
      {
        ticket: SupportTicket;
      } & ConductorBaseResponse
    >(`/support/ticket/${ticketID}`);
  }

  async getUserSupportTickets({
    uuid,
    queue,
    page,
    limit,
    sort,
  }: {
    uuid: string;
    queue?: string;
    page?: number;
    limit?: number;
    sort?: string;
  }) {
    return await axios.get<
      {
        tickets: SupportTicket[];
        total: number;
      } & ConductorBaseResponse
    >(`/support/user/${uuid}/tickets`, {
      params: {
        queue,
        page,
        limit,
        sort,
      },
    });
  }

  async getSupportAssignableUsers() {
    return await axios.get<
      {
        users: Pick<
          User,
          "uuid" | "firstName" | "lastName" | "email" | "avatar"
        >[];
      } & ConductorBaseResponse
    >(`/support/assignable-users`);
  }

  async updateSupportTicket(
    ticketID: string,
    payload: {
      status?: SupportTicketStatus;
      priority?: SupportTicketPriority;
      autoCloseSilenced?: boolean;
      category?: string;
      queue?: string; // queue slug
      privacy?: Record<string, unknown>;
    },
  ) {
    return await axios.patch<{ ticket: SupportTicket } & ConductorBaseResponse>(
      `/support/ticket/${ticketID}`,
      payload,
    );
  }

  async answerSupportTicketWithAI(ticketID: string) {
    return await axios.post<
      {
        hasContext: boolean;
        answer?: string;
        message?: string;
        confidence: number;
        sources: Array<{
          id: string;
          title: string;
          source: "knowledge_base" | "closed_support_ticket";
          score: number;
          url?: string;
        }>;
      } & ConductorBaseResponse
    >(`/support/ticket/${ticketID}/ai-answer`);
  }

  async assignSupportTicket(ticketID: string, assigned: string[]) {
    return await axios.patch<ConductorBaseResponse>(
      `/support/ticket/${ticketID}/assign`,
      {
        assigned,
      },
    );
  }

  async addSupportTicketCC(ticketID: string, email: string) {
    return await axios.post<ConductorBaseResponse>(
      `/support/ticket/${ticketID}/cc`,
      {
        email,
      },
    );
  }

  async removeSupportTicketCC(ticketID: string, email: string) {
    return await axios.delete<ConductorBaseResponse>(
      `/support/ticket/${ticketID}/cc`,
      {
        data: {
          email,
        },
      },
    );
  }

  // USERS (Control Panel)
  async getUsers(params: {
    query?: string;
    page?: number;
    limit?: number;
    sort?: string;
  }) {
    return await axios.get<
      {
        results: User[];
        total_items: number;
      } & ConductorBaseResponse
    >("/users", {
      params,
    });
  }

  async getUserCentralID(uuid: string) {
    const res = await axios.get<
      {
        centralID: string | null;
      } & ConductorBaseResponse
    >(`/user/${uuid}/central-id`);
    return res.data;
  }

  async getUserFromCentralID(centralID: string) {
    const res = await axios.get<
      {
        uuid: string;
      } & ConductorBaseResponse
    >(`/user/from-central-id/${centralID}`);
    return res.data;
  }

  // Project Invitations
  async createProjectInvitation(
    projectID: string,
    email: string,
    role: string,
  ) {
    const res = await axios.post<
      {
        responseInvitation: BaseInvitation;
      } & ConductorBaseResponse
    >(`/project-invitations/${projectID}`, {
      email,
      role,
    });
    return res.data;
  }

  async getAllProjectInvitations(
    projectID: string,
    page: number = 1,
    limit: number,
  ) {
    const res = await axios.get<
      {
        data: InvitationsResponse;
      } & ConductorBaseResponse
    >(`/project-invitations/project/${projectID}`, {
      params: { page, limit },
    });
    return res.data;
  }

  async getProjectInvitation(inviteID: string, token: string | null) {
    const res = await axios.get<
      {
        invitation: BaseInvitation & { sender: Sender } & {
          project: ProjectSummary;
        };
      } & ConductorBaseResponse
    >(`/project-invitations/${inviteID}`, {
      params: { token },
    });
    return res.data;
  }

  async deleteInvitation(invitationId: string) {
    const res = await axios.delete<
      {
        deleted: boolean;
      } & ConductorBaseResponse
    >(`/project-invitations/${invitationId}`);

    return res.data;
  }

  async updateInvitationRole(inviteID: string, role: string) {
    const res = await axios.put<
      {
        updatedInvitation: BaseInvitation;
      } & ConductorBaseResponse
    >(`/project-invitations/${inviteID}/update`, { role });

    return res.data;
  }

  async acceptProjectInvitation(inviteID: string | null, token: string | null) {
    const res = await axios.post<
      {
        data: string;
      } & ConductorBaseResponse
    >(
      `/project-invitation/${inviteID}/accept`,
      {},
      {
        params: { token },
      },
    );

    return res.data;
  }

  // Library access
  async checkTeamLibraryAccess(projectID: string, library?: string) {
    const res = await axios.get<
      ConductorBaseResponse & { data: TeamMemberLibraryAccess[] }
    >(`/project/${projectID}/team/library-access`, {
      params: { library },
    });
    return res.data;
  }

  // user manager
  async getUserRoles(uuid: string) {
    const res = await axios.get<
      {
        user: {
          uuid: string;
          roles: {
            org: Pick<Organization, "orgID" | "name" | "shortName">;
            role: string;
            roleInternal: string;
          }[];
        };
      } & ConductorBaseResponse
    >("/user/roles", { params: { uuid } });
    return res;
  }

  async updateUserRole(uuid: string, orgID: string, role: string) {
    const res = await axios.put<ConductorBaseResponse>("/user/role/update", {
      uuid,
      orgID,
      role,
    });
    return res;
  }

  async getAllOrganizations() {
    const res = await axios.get<
      { orgs: Organization[] } & ConductorBaseResponse
    >("/orgs");
    return res;
  }

  async deleteUserRole(orgID: string, uuid: string) {
    const res = await axios.delete<ConductorBaseResponse>(`/user/role/delete`, {
      data: {
        orgID,
        uuid,
      },
    });
    return res;
  }

  // User Notes
  async getUserNotes(userID: string, page: number = 1, limit: number = 25) {
    const res = await axios.get<
      {
        notes: Note[];
        total: number;
        has_more: boolean;
      } & ConductorBaseResponse
    >(`/central-identity/users/${userID}/notes`, {
      params: {
        page,
        limit,
      },
    });
    return res;
  }

  async createUserNote(userID: string, note: string) {
    const res = await axios.post<
      {
        note: Note;
      } & ConductorBaseResponse
    >(`/central-identity/users/${userID}/notes`, { content: note });
    return res;
  }

  async updateUserNote(userID: string, noteID: string, note: string) {
    const res = await axios.patch<
      {
        note: Note;
      } & ConductorBaseResponse
    >(`/central-identity/users/${userID}/notes/${noteID}`, { content: note });
    return res;
  }

  async deleteUserNote(userID: string, noteID: string) {
    const res = await axios.delete<
      {
        note: Note;
      } & ConductorBaseResponse
    >(`/central-identity/users/${userID}/notes/${noteID}`);
    return res;
  }

  // Project Traffic Analytics
  async getProjectTrafficAnalyticsAggregatedMetricsByPage(
    params: TrafficAnalyticsBaseRequestParams,
    signal?: AbortSignal,
  ) {
    const { projectID, ...rest } = params;
    return await axios.get<
      {
        data: TrafficAnalyticsAggregatedMetricsByPageDataPoint[];
      } & ConductorBaseResponse
    >(
      `/project/${projectID}/book/traffic-analytics/aggregated-metrics-by-page`,
      {
        params: rest,
        signal,
      },
    );
  }

  async getProjectTrafficAnalyticsPageViews(
    params: TrafficAnalyticsBaseRequestParams,
    signal?: AbortSignal,
  ) {
    const { projectID, ...rest } = params;
    return await axios.get<
      {
        data: TrafficAnalyticsPageViewsDataPoint[];
      } & ConductorBaseResponse
    >(`/project/${projectID}/book/traffic-analytics/page-views`, {
      params: rest,
      signal,
    });
  }

  async getProjectTrafficAnalyticsUniqueVisitors(
    params: TrafficAnalyticsBaseRequestParams,
    signal?: AbortSignal,
  ) {
    const { projectID, ...rest } = params;
    return await axios.get<
      {
        data: TrafficAnalyticsUniqueVisitorsDataPoint[];
      } & ConductorBaseResponse
    >(`/project/${projectID}/book/traffic-analytics/unique-visitors`, {
      params: rest,
      signal,
    });
  }

  async getProjectTrafficAnalyticsVisitorCountries(
    params: TrafficAnalyticsBaseRequestParams,
    signal?: AbortSignal,
  ) {
    const { projectID, ...rest } = params;
    return await axios.get<
      {
        data: TrafficAnalyticsVisitorCountriesDataPoint[];
      } & ConductorBaseResponse
    >(`/project/${projectID}/book/traffic-analytics/visitor-countries`, {
      params: rest,
      signal,
    });
  }

  async getCheckoutSession(order_id: string) {
    const res = await axios.get<
      {
        data: {
          charge: OrderCharge;
          session: OrderSession;
          shipping: import("./types/Store").StoreOrderShippingData | null;
        };
      } & ConductorBaseResponse
    >(`/store/checkout/session/${order_id}`);
    return res.data;
  }

  /**
   * Create a new agent session for LangGraph
   */
  async createAgentSession() {
    const res = await axios.post<
      {
        sessionId: string;
      } & ConductorBaseResponse
    >("/agent/create-session");

    return res.data;
  }

  /**
   * Get non-deleted agent sessions for the current user (where is_deleted = false)
   */
  async getAgentSessions() {
    const res = await axios.get<
      {
        sessions: Array<{
          sessionId: string;
          title: string;
          is_deleted: boolean;
          updatedAt: string;
          messages: Array<{
            role: "user" | "agent";
            content: string;
            approval?: AgentApprovalCard;
      checklist?: AgentChecklist;
            feedback?: "up" | "down" | null;
            durationMs?: number;
            tokenUsage?: {
              promptTokens: number;
              completionTokens: number;
              totalTokens: number;
            };
            steps?: Array<{
              stepNumber: number;
              toolType: string;
              title: string;
              serverName?: string;
              toolName?: string;
              input?: Record<string, any>;
              outputPreview?: string;
              durationMs?: number;
              status: "completed" | "error";
            }>;
            sources?: Array<{
              number: number;
              title: string;
              url: string;
              source: "kb" | "web";
            }>;
            timestamp?: string;
          }>;
        }>;
      } & ConductorBaseResponse
    >("/agent/sessions");

    return res.data;
  }

  /**
   * Soft-delete an agent session in MongoDB (sets is_deleted = true)
   */
  async deleteAgentSession(sessionId: string) {
    const res = await axios.delete<
      {
        sessionId: string;
        is_deleted: boolean;
      } & ConductorBaseResponse
    >(`/agent/session/${encodeURIComponent(sessionId)}`);

    return res.data;
  }

  /**
   * Record thumbs-up or thumbs-down feedback on an agent message in MongoDB
   */
  async recordAgentMessageFeedback(
    sessionId: string,
    messageIndex: number,
    feedback: "up" | "down" | null
  ) {
    const res = await axios.post<
      {
        sessionId: string;
        messageIndex: number;
        feedback: "up" | "down" | null;
      } & ConductorBaseResponse
    >(`/agent/session/${encodeURIComponent(sessionId)}/feedback`, {
      messageIndex,
      feedback,
    });

    return res.data;
  }

  async resolveAgentApproval(approvalId: string, approved: boolean, callbacks?: AgentStreamCallbacks) {
    if (callbacks) {
      const baseUrl = axios.defaults.baseURL || "/api/v1";
      const response = await fetch(`${baseUrl}/agent/approval/${encodeURIComponent(approvalId)}?stream=true`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json", Accept: "text/event-stream", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify({ approved }),
      });
      return readAgentStream<AgentRunResponse>(response, callbacks);
    }
    const res = await axios.post(`/agent/approval/${encodeURIComponent(approvalId)}`, { approved }, { timeout: 120_000 });
    return res.data;
  }

  async queryLangGraphAgent(
    query: string,
    sessionId: string,
    screenContext?: {
      pathname: string;
      pageTitle: string;
      activeSection?: string;
      routeParams?: Record<string, string>;
      visibleText: string;
    }
  ) {
    const res = await axios.post<
      {
        approval?: AgentApprovalCard;
      checklist?: AgentChecklist;
        response: string;
        sources: Array<{
          number: number;
          title: string;
          description: string;
          slug?: string;
          url: string;
          relevanceScore?: number;
          source: "kb" | "web";
        }>;
        steps?: Array<{
          stepNumber: number;
          toolType: string;
          title: string;
          serverName?: string;
          toolName?: string;
          input?: Record<string, any>;
          outputPreview?: string;
          durationMs?: number;
          status: "completed" | "error";
        }>;
        durationMs?: number;
        query: string;
        timestamp: string;
      } & ConductorBaseResponse
    >("/agent/query-langgraph", {
      query,
      sessionId,
      ...(screenContext ? { screenContext } : {}),
    });

    return res.data;
  }

  /**
   * Stream agent execution trace steps in real time via SSE while waiting for the final answer
   */
  async streamLangGraphAgent(
    query: string,
    sessionId: string,
    callbacks?: {
      onApprovalUpdate?: (update: AgentApprovalUpdate) => void;
      onChecklist?: (checklist: AgentChecklist) => void;
      onStatus?: (status: string) => void;
      onStep?: (step: {
        stepNumber: number;
        toolType: string;
        title: string;
        serverName?: string;
        toolName?: string;
        input?: Record<string, any>;
        outputPreview?: string;
        durationMs?: number;
        status: "completed" | "error";
      }) => void;
    },
    screenContext?: {
      pathname: string;
      pageTitle: string;
      activeSection?: string;
      routeParams?: Record<string, string>;
      visibleText: string;
    },
    attachments?: AgentAttachment[]
  ) {
    const baseUrl = axios.defaults.baseURL || "/api/v1";
    const resp = await fetch(
      `${baseUrl}/agent/query-langgraph?stream=true`,
      {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          "X-Requested-With": "XMLHttpRequest",
        },
        body: JSON.stringify({
          query,
          sessionId,
          ...(attachments?.length ? { attachments } : {}),
          ...(screenContext ? { screenContext } : {}),
        }),
      }
    );

    return readAgentStream<AgentRunResponse>(resp, callbacks);
  }

  /**
   * Transcribe user voice audio using OpenAI gpt-transcribe
   */
  async transcribeAgentAudio(
    audioBlob: Blob,
    filename = "voice.webm",
    signal?: AbortSignal
  ) {
    const formData = new FormData();
    formData.append("audio", audioBlob, filename);

    const res = await axios.post<
      {
        text: string;
      } & ConductorBaseResponse
    >("/agent/transcribe", formData, {
      signal,
      timeout: 60_000,
      headers: {
        "Content-Type": "multipart/form-data",
      },
    });

    return res.data;
  }

  /**
   * Synthesize WAV speech using OpenAI gpt-realtime-2.1-mini
   */
  async speakAgentText(
    text: string,
    voice = "marin",
    styleInstructions?: string,
    signal?: AbortSignal
  ): Promise<Blob> {
    const res = await axios.post<Blob>(
      "/agent/speak",
      { text, voice, styleInstructions },
      { responseType: "blob", signal, timeout: 70_000 }
    );
    return res.data;
  }

  /**
   * Fetch screen-sharing availability for verified instructors.
   */
  async getAgentCapabilities() {
    const res = await axios.get<{ err: boolean; screenSharing: { enabled: boolean }; attachments?: { enabled: boolean; beta: boolean } }>(
      "/agent/capabilities", { timeout: 10_000 }
    );
    return res.data;
  }

  /** Fetch the Information Network for SuperAdmins. */
  async getInsightsAgentSession() {
    return (await axios.get("/agent/admin/session")).data;
  }
  async getInsightsEndpointStatus() {
    return (await axios.get("/agent/admin/endpoints")).data;
  }
  async sendInsightsAgentMessage(message: string, sessionId?: string, screenshots?: Array<{ name: string; dataUrl: string }>) {
    return (await axios.post("/agent/admin/chat", { message, ...(sessionId ? { sessionId } : {}), ...(screenshots?.length ? { screenshots } : {}) }, { timeout: 180_000 })).data;
  }
  async decideInsightsTool(proposalId: string, approved: boolean) {
    return (await axios.post(`/agent/admin/proposals/${encodeURIComponent(proposalId)}/decision`, { approved }, { timeout: 60_000 })).data;
  }
  async reindexInsightsEndpoints() {
    return (await axios.post("/agent/admin/endpoints/reindex", {}, { timeout: 180_000 })).data;
  }

  async setBennyAccess(userId: string, suspended: boolean, reason: string) {
    return (await axios.patch(`/agent/users/${encodeURIComponent(userId)}/access`, { suspended, reason })).data;
  }

  async getAgentBilling() {
    return (await axios.get("/agent/billing", { timeout: 20000 })).data;
  }

  async getAgentNetwork() {
    const res = await axios.get<
      {
        network: {
          agent: {
            name: string;
            model: string;
            role: string;
          };
          navigator: {
            name: string;
            metaTools: string[];
            localTools: string[];
          };
          localServer?: {
            id: string;
            name: "Local Tools";
            description: string;
            icon: "local";
            enabled: boolean;
            toolCount: number;
            activeToolCount: number;
            tools: Array<{
              id: string;
              name: string;
              server_name: string;
              description: string;
              execution_type: string;
              method: string;
              route: string;
              input_schema: Record<string, any>;
              enabled: boolean;
              effectiveEnabled: boolean;
              betaPaused?: boolean;
              unavailableReason?: string;
            }>;
          };
          servers: Array<{
            id: string;
            name: string;
            description: string;
            icon: "projects" | "books" | "insights";
            enabled: boolean;
            toolCount: number;
            activeToolCount: number;
            tools: Array<{
              id: string;
              name: string;
              server_name: string;
              description: string;
              execution_type: string;
              method: string;
              route: string;
              input_schema: Record<string, any>;
              enabled: boolean;
              effectiveEnabled: boolean;
              betaPaused?: boolean;
              unavailableReason?: string;
            }>;
          }>;
        };
      } & ConductorBaseResponse
    >("/agent/network");
    return res.data;
  }

  /**
   * Connect or disconnect an entire MCP server (or "Local Tools") in the Information Network (SuperAdmin only)
   */
  async toggleAgentNetworkServer(
    serverName: string,
    enabled: boolean
  ) {
    const res = await axios.patch("/agent/network/server", {
      serverName,
      enabled,
    });
    if (!res.data.err) window.dispatchEvent(new Event("benny-network-changed"));
    return res.data;
  }

  /**
   * Connect or disconnect a single MCP tool in the Information Network (SuperAdmin only)
   */
  async toggleAgentNetworkTool(toolName: string, enabled: boolean) {
    const res = await axios.patch("/agent/network/tool", {
      toolName,
      enabled,
    });
    if (!res.data.err) window.dispatchEvent(new Event("benny-network-changed"));
    return res.data;
  }

  /**
   * Fetch SuperAdmin Agent Usage, Token Spend & Conversation Analytics
   */
  async searchInsightsUsers(query: string) {
    const res = await axios.get<{ err: boolean; errMsg?: string; users: Array<{ userId: string; name: string; email: string; matchedSessionId?: string }>; hasMore: boolean }>("/agent/admin/users/search", { params: { query } });
    return res.data;
  }

  async getAgentAnalytics(userId?: string, sessionId?: string) {
    const res = await axios.get<
      {
        summary: {
          hasMoreSessions: boolean;
          totalSessions: number;
          activeSessions: number;
          deletedSessions: number;
          totalQueries: number;
          totalTokens: number;
          promptTokens: number;
          completionTokens: number;
          uniqueInstructors: number;
          helpfulCount: number;
          unhelpfulCount: number;
        };
        instructors: Array<{
          canManageAccess: boolean;
          promptsLast24h: number;
          bennyAccess?: { suspended: boolean; updatedAt?: string; updatedBy?: string; reason?: string };
          userId: string;
          name: string;
          email: string;
          avatar?: string;
          sessionCount: number;
          activeSessionCount: number;
          deletedSessionCount: number;
          queryCount: number;
          totalTokens: number;
          promptTokens: number;
          completionTokens: number;
          helpfulCount: number;
          unhelpfulCount: number;
          lastActiveAt: string;
        }>;
        sessions: Array<{
          sessionId: string;
          userId: string;
          userName: string;
          userEmail: string;
          userAvatar?: string;
          title: string;
          is_deleted: boolean;
          queryCount: number;
          messageCount: number;
          totalTokens: number;
          promptTokens: number;
          completionTokens: number;
          helpfulCount: number;
          unhelpfulCount: number;
          createdAt: string;
          updatedAt: string;
          messages: Array<{
            checklist?: AgentChecklist;
            role: "user" | "agent";
            content: string;
            feedback?: "up" | "down" | null;
            durationMs?: number;
            tokenUsage?: {
              promptTokens: number;
              completionTokens: number;
              totalTokens: number;
            };
            steps?: Array<{
              stepNumber: number;
              toolType: string;
              title: string;
              serverName?: string;
              toolName?: string;
              input?: Record<string, any>;
              outputPreview?: string;
              durationMs?: number;
              status: "completed" | "error";
            }>;
            sources?: Array<{
              title: string;
              slug?: string;
              url: string;
            }>;
            timestamp?: string;
          }>;
        }>;
      } & ConductorBaseResponse
    >("/agent/analytics", { params: { userId, sessionId } });
    return res.data;
  }

  // SEARCH INDEX MANAGEMENT
  async getSearchIndexStatus() {
    const res = await axios.get<
      {
        indexes: Array<{
          name: string;
          numberOfDocuments?: number;
          isIndexing?: boolean;
          fieldDistribution?: Record<string, number>;
          searchableAttributes?: string[];
          filterableAttributes?: string[];
          sortableAttributes?: string[];
          error?: string;
        }>;
      } & ConductorBaseResponse
    >("/search-index/status");
    return res.data;
  }

  async clearSearchQueriesIndex() {
    const res = await axios.post<
      {
        message: string;
      } & ConductorBaseResponse
    >("/search-index/clear-search-queries");
    return res.data;
  }

  async resyncSearchIndex(indexName: string) {
    const res = await axios.post<
      {
        msg: string;
      } & ConductorBaseResponse
    >("/search-index/resync", {
      indexName,
    });
    return res.data;
  }

  async reinitializeSearchIndexSettings(indexName: string) {
    const res = await axios.post<
      {
        message: string;
      } & ConductorBaseResponse
    >("/search-index/reinitialize-settings", {
      indexName,
    });
    return res.data;
  }

  // Shapeshift
  async createShapeshiftJob({
    highPriority,
    url,
  }: {
    highPriority?: boolean;
    url: string;
  }) {
    const res = await axios.post<{ jobId: string } & ConductorBaseResponse>(
      "/shapeshift/job",
      {
        highPriority,
        url,
      },
    );
    return res.data;
  }

  async getShapeshiftJobs({
    limit,
    offset,
  }: {
    limit?: number;
    offset?: number;
  }) {
    const res = await axios.get<
      {
        jobs: ShapeshiftJob[];
        meta: { offset: number; limit: number; total: number };
      } & ConductorBaseResponse
    >("/shapeshift/jobs", {
      params: {
        limit: limit ?? 100,
        offset: offset ?? 0,
      },
    });
    return res.data;
  }

  /**
   * Every export the downloads service holds for a book, with sizes and
   * generation dates, plus the book's stored compilation info.
   */
  async getBookExports(bookID: string) {
    const res = await axios.get<BookExportManifest & ConductorBaseResponse>(
      `/shapeshift/book/${encodeURIComponent(bookID)}/exports`,
    );
    return res.data;
  }

  /**
   * Status of the most recent compile submitted from Conductor. `job` is null
   * when the book has never been compiled from here.
   */
  async getBookCompileJob(bookID: string) {
    const res = await axios.get<BookCompileJob & ConductorBaseResponse>(
      `/shapeshift/book/${encodeURIComponent(bookID)}/job`,
    );
    return res.data;
  }

  async compileBook(bookID: string) {
    const res = await axios.post<{ jobId: string } & ConductorBaseResponse>(
      `/shapeshift/book/${encodeURIComponent(bookID)}/compile`,
    );
    return res.data;
  }

  /**
   * URL of the all-exports archive.
   *
   * A plain URL rather than a request: the response is a file download, so the
   * browser navigates to it instead of the client buffering it.
   */
  buildBookExportsDownloadAllURL(bookID: string) {
    return `${axios.defaults.baseURL ?? ""}/shapeshift/book/${encodeURIComponent(
      bookID,
    )}/exports/download-all`;
  }

  async searchGlossary(term: string) {
    const res = await axios.get<
      {
        data: string[];
      } & ConductorBaseResponse
    >("/commons/glossary/term-search", {
      params: { term },
    });
    return res.data;
  }

  async createGlossaryTerm(props: {
    usageID?: string;
    term: string;
    definition: string;
    coverID: string;
    bookId?: string;
    library: string;
    imageFile?: File;
    removeImage?: boolean;
    altText?: string;
    caption?: string;
    link?: string;
    source?: string;
    sourceVersion?: string;
    glossaryID?: string;
    author?: string;
    imageAuthor?: string;
    imageLicense?: string;
    aliases?: string[];
    imageSource?: string;
    italic?: boolean;
  }) {
    const { coverID, library, imageFile, removeImage, aliases, ...rest } =
      props;
    const formData = new FormData();
    Object.entries(rest).forEach(([key, value]) => {
      if (value !== undefined && value !== "") {
        formData.append(key, String(value));
      }
    });
    if (aliases) {
      formData.append("aliases", aliases.join(","));
    }
    if (imageFile) {
      formData.append("image", imageFile);
    }
    if (removeImage) {
      formData.append("removeImage", "true");
    }

    const res = await axios.post<
      {
        term: string;
      } & ConductorBaseResponse
    >(`/commons/book/${library}/${coverID}/glossary`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return res.data;
  }

  async getBookGlossary(library: string, coverID: string) {
    const res = await axios.get<
      {
        data: Array<GlossaryEntry>;
      } & ConductorBaseResponse
    >(`/commons/book/${library}/${coverID}/glossary`);
    return res.data;
  }

  async addGlossaryTermsToPages(props: {
    pageIds: string[];
    usageIds: string[];
    library: string;
    coverID: string;
  }) {
    const { pageIds, usageIds, library, coverID } = props;
    const res = await axios.put<ConductorBaseResponse>(
      `/commons/book/${library}/${coverID}/glossary`,
      {
        pageIds,
        usageIds,
      },
    );
    return res.data;
  }

  async importGlossaryTermsFromExistingGlossary(props: {
    library: string;
    coverID: string;
    glossaryID: string;
    auxGlossaryID?: string;
    auxGlossaryParentID?: string;
  }) {
    const { library, coverID, glossaryID, auxGlossaryID, auxGlossaryParentID } =
      props;
    const res = await axios.patch<ConductorBaseResponse>(
      `/commons/book/${library}/${coverID}/glossary`,
      { glossaryID, auxGlossaryID, auxGlossaryParentID },
    );
    return res.data;
  }
  async importGlossaryTermsFromCsv(props: {
    library: string;
    coverID: string;
    file: File;
    glossaryID?: string;
    duplicateAction?: "overwrite" | "skip";
  }) {
    const { library, coverID, file, glossaryID, duplicateAction } = props;
    const formData = new FormData();
    formData.append("file", file);
    if (glossaryID) {
      formData.append("glossaryID", glossaryID);
    }
    if (duplicateAction) {
      formData.append("duplicateAction", duplicateAction);
    }

    const res = await axios.post<
      {
        jobID?: string;
        totalRows: number;
        requiresConfirmation?: boolean;
        duplicateTerms?: string[];
      } & ConductorBaseResponse
    >(`/commons/book/${library}/${coverID}/glossary/csv-import`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return res.data;
  }

  async getGlossaryCsvImportJobStatus(jobID: string) {
    const res = await axios.get<
      {
        job: {
          jobID: string;
          status: "pending" | "running" | "success" | "error";
          totalRows: number;
          processedRows: number;
          /** Rows that added a new term. */
          imported: number;
          /** Rows that overwrote an existing term. */
          updated: number;
          errorMessage?: string;
        };
      } & ConductorBaseResponse
    >(`/commons/glossary/csv-import/${jobID}`);
    return res.data;
  }

  async getExistingGlossary(library: string, coverID: string) {
    const res = await axios.put<ConductorBaseResponse>(
      `/commons/book/${library}/${coverID}/glossary/existing`,
    );
    return res.data;
  }
  async removePageFromGlossary(props: { pageId: string; usageId: string }) {
    const { pageId, usageId } = props;
    const res = await axios.delete<ConductorBaseResponse>(
      `/commons/glossary/usage/${usageId}/page/${pageId}`,
    );
    return res.data;
  }

  async removeGlossaryTerm(props: { usageId: string }) {
    const { usageId } = props;
    const res = await axios.delete<ConductorBaseResponse>(
      `/commons/glossary/usage/${usageId}`,
    );
    return res.data;
  }

  async bulkDeleteGlossaryTerms(props: {
    library: string;
    coverID: string;
    usageIds: string[];
  }) {
    const { library, coverID, usageIds } = props;
    const res = await axios.delete<
      { deletedCount: number } & ConductorBaseResponse
    >(`/commons/book/${library}/${coverID}/glossary/usage/bulk`, {
      data: { usageIds },
    });
    return res.data;
  }

  async bulkUpdateGlossaryAttribution(props: {
    library: string;
    coverID: string;
    usageIds: string[];
    author?: string;
    link?: string;
    source?: string;
    sourceVersion?: string;
  }) {
    const { library, coverID, usageIds, author, link, source, sourceVersion } =
      props;
    const res = await axios.patch<
      { modifiedCount: number } & ConductorBaseResponse
    >(`/commons/book/${library}/${coverID}/glossary/usage/bulk/attribution`, {
      usageIds,
      author,
      link,
      source,
      sourceVersion,
    });
    return res.data;
  }

  async getGlossaryConfig(library: string, coverID: string) {
    const res = await axios.get<
      { exists: boolean; config: GlossaryConfig | null } & ConductorBaseResponse
    >(`/commons/book/${library}/${coverID}/glossary-config`);
    return res.data;
  }

  async saveGlossaryConfig(props: {
    library: string;
    coverID: string;
    mode: GlossaryConfigMode;
    glossaryPageId?: string;
    groups: GlossaryConfigGroup[];
  }) {
    const { library, coverID, mode, glossaryPageId, groups } = props;
    const res = await axios.put<
      { config: GlossaryConfig } & ConductorBaseResponse
    >(`/commons/book/${library}/${coverID}/glossary-config`, {
      mode,
      glossaryPageId,
      groups,
    });
    return res.data;
  }

  async deleteGlossaryConfig(library: string, coverID: string) {
    const res = await axios.delete<ConductorBaseResponse>(
      `/commons/book/${library}/${coverID}/glossary-config`,
    );
    return res.data;
  }

  // Book Publishing
  async getPublishStatus(projectID: string) {
    const res = await axios.get<{ status: PublishStatus } & ConductorBaseResponse>(
      `/project/${projectID}/publish`,
    );
    return res.data;
  }

  /**
   * Lists the destinations under `path`. Omit `path` for the library's roots.
   */
  async getPublishDestinations(projectID: string, path?: string) {
    const res = await axios.get<
      { destinations: PublishDestination[] } & ConductorBaseResponse
    >(`/project/${projectID}/publish/destinations`, {
      params: path ? { path } : undefined,
    });
    return res.data;
  }

  async submitPublishPreprocess(projectID: string) {
    const res = await axios.post<{ jobID: string } & ConductorBaseResponse>(
      `/project/${projectID}/publish/preprocess`,
    );
    return res.data;
  }

  async setPublishBookSecurity(projectID: string) {
    const res = await axios.post<ConductorBaseResponse>(
      `/project/${projectID}/publish/security`,
    );
    return res.data;
  }

  /**
   * Writes the book's Lulu printing tag onto its coverpage. Pass an empty
   * string to remove whatever tag is there.
   */
  async setPublishLuluTag(projectID: string, tag: string) {
    const res = await axios.put<
      { luluTag: string | null } & ConductorBaseResponse
    >(`/project/${projectID}/publish/lulu-tag`, { tag });
    return res.data;
  }

  async movePublishedBook(projectID: string, to: string) {
    const res = await axios.post<{ path: string } & ConductorBaseResponse>(
      `/project/${projectID}/publish/move`,
      { to },
    );
    return res.data;
  }

  async setPublishVisibility(projectID: string) {
    const res = await axios.post<ConductorBaseResponse>(
      `/project/${projectID}/publish/visibility`,
    );
    return res.data;
  }

  async submitPublishCompile(projectID: string) {
    const res = await axios.post<{ jobID: string } & ConductorBaseResponse>(
      `/project/${projectID}/publish/compile`,
    );
    return res.data;
  }

  // Book Bots
  async submitEditorPreprocessJob({ url }: { url: string }) {
    const res = await axios.post<{ jobID: string } & ConductorBaseResponse>(
      "/book-bots/editor-preprocess",
      { url },
    );
    return res.data;
  }

  async getBookBotRun(jobID: string) {
    const res = await axios.get<{ run: BookBotRun } & ConductorBaseResponse>(
      `/book-bots/runs/${jobID}`,
    );
    return res.data;
  }

  async listBookBotRuns({
    botType,
    page,
    limit,
  }: { botType?: BookBotType; page?: number; limit?: number } = {}) {
    const res = await axios.get<
      {
        runs: BookBotRun[];
        meta: { page: number; limit: number; total: number };
      } & ConductorBaseResponse
    >("/book-bots/runs", {
      params: {
        botType,
        page: page ?? 1,
        limit: limit ?? 25,
      },
    });
    return res.data;
  }

  async createMatter(
    projectID: string,
    type: CreateMatterSelection,
    overwrite: boolean,
  ) {
    const res = await axios.post<ConductorBaseResponse>(
      `/remixer/${projectID}/create-matter`,
      {
        type,
        overwrite,
      },
    );
    return res.data;
  }

  async getRemixerProject(id: string) {
    const res = await axios.get<
      {
        project: Project;
      } & ConductorBaseResponse
    >(`/remixer/${id}/project`);
    return res.data;
  }

  async saveRemixerProjectState(
    id: string,
    currentBook: unknown[],
    settings?: {
      autoNumbering?: boolean;
      copyModeState?: string;
      pathLevelFormats?: unknown[];
    },
  ) {
    return this.streamJson<
      {
        projectID: string;
        currentBook: unknown[];
        autoNumbering?: boolean;
        copyModeState?: string;
        pathLevelFormats?: unknown[];
      } & ConductorBaseResponse
    >("PUT", `/remixer/${id}/project`, { currentBook, ...settings });
  }

  async publishRemixerProject(
    id: string,
    currentBook: unknown[],
    settings?: {
      autoNumbering?: boolean;
      copyModeState?: string;
      pathLevelFormats?: unknown[];
      importGlossaryTerms?: boolean;
      importReferences?: boolean;
      /** Fingerprint of the live book the edits were made against; see the publish route. */
      liveBookFingerprint?: string;
    },
  ) {
    return this.streamJson<
      {
        projectID: string;
        currentBook: unknown[];
      } & ConductorBaseResponse
    >("POST", `/remixer/${id}/publish`, { currentBook, ...settings });
  }

  async getRemixerPublishJobStatus(id: string) {
    const res = await axios.get<
      {
        job: {
          jobID: string;
          projectID: string;
          userID: string;
          status: "pending" | "running" | "success" | "error";
          messages: string[];
          errorMessage?: string;
          /** Draft id → live id for every page the run created (see the job model). */
          createdPages?: { draftID: string; pageID: string }[];
          /** Unchanged pages counted instead of logged one by one. */
          skippedPages?: number;
          createdAt?: string;
          updatedAt?: string;
        } | null;
      } & ConductorBaseResponse
    >(`/remixer/${id}/publish`);
    return res.data;
  }

  async getRemixerProjectState(id: string) {
    const res = await axios.post<
      {
        projectID: string;
        currentBook: unknown[];
        autoNumbering?: boolean;
        copyModeState?: string;
        pathLevelFormats?: unknown[];
        updatedAt?: Date;
        updatedBy?: string;
        /** Pages that no longer exist in the live book and were dropped. */
        untracked?: unknown[];
        /** Kept pages whose parent was dropped; reparented to the book root. */
        reparented?: unknown[];
        /** False when the live TOC was unavailable, so `untracked` proves nothing. */
        reconciled?: boolean;
        publishedAt?: Date | string;
      } & ConductorBaseResponse
    >(`/remixer/${id}/project`, {});
    return res.data;
  }

  async deleteRemixerProjectState(id: string) {
    const res = await axios.delete<
      {
        projectID: string;
        currentBook: unknown[];
      } & ConductorBaseResponse
    >(`/remixer/${id}/project`);
    return res.data;
  }

  async getRemixerPage(
    id: string,
    path: string,
    subdomain: string,
    pageDetails: boolean = false,
    currentbook: boolean = true,
    option: { includeMatter: boolean; linkTitle: boolean; full: boolean },
  ) {
    const res = await axios.post(`/remixer/${id}/page`, {
      path,
      subdomain,
      pageDetails,
      currentbook,
      option,
    });
    return res.data;
  }

  async getRemixerTreeFlattened(
    id: string,
    path: string,
    subdomain: string,
    options?: { flatten?: boolean | true; preserveConfigs?: boolean | true },
  ) {
    const res = await axios.post(`/remixer/${id}/page/tree`, {
      path,
      subdomain,
      options,
    });
    return res.data;
  }

  async createPressbooksJob(values: ImportWorkbenchForm, projectID: string) {
    const response = axios.post("/commons/import-pressbooks", {
      ...values,
      projectID,
    });
    return response;
  }

  async createWorkbench(values: CreateWorkbenchForm, projectID: string) {
    return axios.post<
      {
        path: string;
        url: string;
        warnings?: string[];
      } & ConductorBaseResponse
    >("/commons/book", {
      ...values,
      projectID,
    });
  }

  async getRestackerToc(id: string) {
    // /projects/:projectID/restacker/toc
    const res = await axios.get<
      {
        toc: TableOfContents;
      } & ConductorBaseResponse & { status: "pending" | "completed" | "failed" }
    >(`/projects/${id}/restacker/toc`);
    return res.data;
  }

  async getRestacker(id: string) {
    const res = await axios.get<
      {
        restacker: RestackerEntry[];
      } & ConductorBaseResponse
    >(`/projects/${id}/restacker`);
    return res.data;
  }

  async getRestackerStatus(id: string) {
    const res = await axios.get<
      {
        status: "pending" | "completed" | "failed" | "notfound";
        processing: boolean;
        bulkJob?: {
          jobID: string;
          status: "running" | "completed" | "failed";
          total: number;
          processed: number;
          updated: number;
          failed: number;
          skipped: number;
        };
        total: number;
        completed: number;
        failed: number;
        pending: number;
      } & ConductorBaseResponse
    >(`/projects/${id}/restacker/status`);
    return res.data;
  }

  /**
   * Re-runs the license scan. "content" rescans every page's HTML (slow);
   * "page" only re-reads page and book license tags (fast).
   */
  async reloadRestacker(id: string, mode: "content" | "page" = "content") {
    const res = await axios.post<
      {
        toc: TableOfContents;
      } & ConductorBaseResponse & { status: "pending" | "completed" | "failed" }
    >(`/projects/${id}/restacker/toc`, { mode });
    return res.data;
  }

  async updateRestackerLicense(
    projectID: string,
    data: {
      pageID: string;
      license: string;
      version?: string;
      force?: boolean;
    },
  ) {
    const res = await axios.patch<
      {
        license?: RestackerTocLicense;
        warning?: boolean;
        warningMsg?: string;
      } & ConductorBaseResponse
    >(`/projects/${projectID}/restacker/license`, data);
    return res.data;
  }

  async bulkUpdateRestackerLicense(
    projectID: string,
    data: {
      pageIDs: string[];
      license: string;
      version?: string;
    },
  ) {
    const res = await axios.patch<
      {
        license?: RestackerTocLicense;
        /** Set when pages were queued; poll getRestackerStatus for `bulkJob`. */
        jobID?: string;
        queued: number;
        skipped: { pageID: string; reason: string }[];
      } & ConductorBaseResponse
    >(`/projects/${projectID}/restacker/license/bulk`, data);
    return res.data;
  }

  async updateBookReferenceFormat(
    projectID: string,
    data: {
      format: ReferenceFormatType;
      displayLocation?: ReferenceDisplayLocation;
      pageTitle?: string;
      selectedList?: string[];
    },
  ) {
    const res = await axios.post<
      {
        data: {
          format: ReferenceFormatType;
          displayLocation?: ReferenceDisplayLocation;
          pageTitle?: string;
          selectedList?: string[];
        };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference`, data);
    return res.data;
  }

  /** Reuse totals and scan progress per library (LibreTexts staff). */
  async getProvenanceStats() {
    const res = await axios.get<
      { data: { libraries: LibraryReuseStats[] } } & ConductorBaseResponse
    >("/provenance/stats");
    return res.data;
  }

  /**
   * The book connection graph (LibreTexts staff): links touching the books of
   * any of `libraries`, or every library when it's empty or left out.
   */
  async getProvenanceGraph({
    libraries,
    ...params
  }: { libraries?: string[]; minPages?: number; limit?: number } = {}) {
    const res = await axios.get<{ data: BookGraph } & ConductorBaseResponse>(
      "/provenance/graph",
      { params: { ...params, ...(libraries?.length ? { library: libraries.join(",") } : {}) } },
    );
    return res.data;
  }

  /** Every book and reuse link, for the staff library map. */
  async getProvenanceMap() {
    const res = await axios.get<{ data: LibraryMap } & ConductorBaseResponse>("/provenance/map");
    return res.data;
  }

  /** The project book's provenance overview (Content Sources). */
  async getContentSources(projectID: string) {
    const res = await axios.get<
      { data: ContentSourcesOverview } & ConductorBaseResponse
    >(`/project/${projectID}/content-sources`);
    return res.data;
  }

  /** The project book's pages, in table-of-contents order, with their direct sources. */
  async getContentSourcesPages(
    projectID: string,
    params: { kind?: PageNodeKind; attention?: boolean } = {},
  ) {
    const res = await axios.get<
      { data: ContentSourcesPagesResult } & ConductorBaseResponse
    >(`/project/${projectID}/content-sources/pages`, {
      params: {
        ...params,
        attention: params.attention ? "true" : undefined,
      },
    });
    return res.data;
  }

  /** One page's reuse chain: `up` = where it comes from, `down` = who reuses it. */
  async getContentSourcesLineage(
    projectID: string,
    pageID: number,
    direction: "up" | "down" = "up",
  ) {
    const res = await axios.get<
      { data: ContentSourcesLineage } & ConductorBaseResponse
    >(`/project/${projectID}/content-sources/pages/${pageID}/lineage`, {
      params: { direction },
    });
    return res.data;
  }

  /** The library revisions a source change spans, with the diff between its ends. */
  async getContentSourcesChangeRevisions(projectID: string, eventID: string) {
    const res = await axios.get<
      { data: ContentSourcesChangeRevisions } & ConductorBaseResponse
    >(`/project/${projectID}/content-sources/changes/${eventID}/revisions`);
    return res.data;
  }

  /** One revision of a change's source page: its message, the page then, and its diff. */
  async getContentSourcesRevision(projectID: string, eventID: string, revision: number) {
    const res = await axios.get<
      { data: ContentSourcesRevisionDetail } & ConductorBaseResponse
    >(`/project/${projectID}/content-sources/changes/${eventID}/revisions/${revision}`);
    return res.data;
  }

  /** Marks a source change reviewed for the project's book (leads and liaisons). */
  async reviewContentSourcesChange(projectID: string, eventID: string) {
    const res = await axios.post<
      { data: { reviewed: number; edgesReset: number } } & ConductorBaseResponse
    >(`/project/${projectID}/content-sources/changes/${eventID}/review`);
    return res.data;
  }

  async getBookReferenceDetails(projectID: string) {
    const res = await axios.get<
      {
        data: {
          /** Absent until references are set up for the book. */
          format?: ReferenceFormatType;
          displayLocation?: ReferenceDisplayLocation;
          pageTitle?: string;
          selectedList?: string[];
          backmatterPageID?: string;
          scopeMode?: ReferenceScopeMode;
          scopeGroups?: ReferenceScopeGroup[];
          entries: ReferenceEntry[];
          /** Comparison with the last citation scan; null before the first one. */
          citationCheck?: CitationScanData | null;
        };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference`);
    return res.data;
  }

  /**
   * Saves the reference format and scope (mode + groups) — the glossary
   * scope model. The server derives the legacy display fields from it.
   */
  async saveReferenceScope(
    projectID: string,
    data: {
      format: ReferenceFormatType;
      pageTitle?: string;
      mode: ReferenceScopeMode;
      groups: ReferenceScopeGroup[];
    },
  ) {
    const res = await axios.put<
      {
        data: {
          format: ReferenceFormatType;
          displayLocation?: ReferenceDisplayLocation;
          pageTitle?: string;
          selectedList: string[];
          scopeMode: ReferenceScopeMode;
          scopeGroups: ReferenceScopeGroup[];
        };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference/scope`, data);
    return res.data;
  }

  /** Forgets the saved reference scope; the editor falls back to defaults. */
  async resetReferenceScope(projectID: string) {
    const res = await axios.delete<ConductorBaseResponse>(
      `/projects/${projectID}/reference/scope`,
    );
    return res.data;
  }

  async addBookReference(projectID: string, data: ReferenceFormData) {
    const res = await axios.put<
      {
        data: { referenceID: string; citationKey: string };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference`, { entry: data });
    return res.data;
  }

  /**
   * Saves changes to an existing reference. A reference owned by another
   * project is copied into this one instead, so the returned referenceID can
   * differ from the one sent.
   */
  async updateBookReference(
    projectID: string,
    data: ReferenceFormData & { referenceID: string },
  ) {
    const res = await axios.put<
      {
        data: { referenceID: string; citationKey: string };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference`, { entry: data });
    return res.data;
  }

  async getSearchReferences(projectID: string, query: string) {
    const res = await axios.get<
      {
        data: { references: ReferenceEntry[] };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference/search`, {
      params: { query },
    });
    return res.data;
  }

  /** Removes several references; the response lists any that couldn't be removed. */
  async deleteBookReferences(
    projectID: string,
    referenceIDs: string[],
    deleteFromReferences: boolean,
  ) {
    const res = await axios.post<
      {
        data: {
          removed: string[];
          failed: { referenceID: string; message: string }[];
        };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference/bulk-delete`, {
      referenceIDs,
      deleteFromReferences,
    });
    return res.data;
  }

  async deleteBookReference(
    projectID: string,
    referenceID: string,
    deleteFromReferences: boolean,
  ) {
    const res = await axios.delete<
      {
        data: { referenceID: string; citationKey: string };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference`, {
      data: { referenceID, deleteFromReferences },
    });
    return res.data;
  }

  async addReferencesToProject(projectID: string, referenceIDs: string[]) {
    const res = await axios.patch<
      {
        data: {
          /** referenceIDs added to the book. */
          added: string[];
          /** Not added: unknown ID, or the book already uses its citation key. */
          skipped: { referenceID: string; reason: "not-found" | "key-in-use" }[];
        };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference`, { referenceIDs });
    return res.data;
  }

  async addExistingReferencesToProject(projectID: string, referenceIDs: string[]) {
    const res = await axios.patch<
      {
        data: {
          /** referenceIDs added to the book. */
          added: string[];
          /** Not added: unknown ID, or the book already uses its citation key. */
          skipped: { referenceID: string; reason: "not-found" | "key-in-use" }[];
        };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference/existing`, { referenceIDs });
    return res.data;
  }

  async getReferenceTOC(
    projectID: string,
    query: { toc: boolean; bookID: string },
  ) {
    const res = await axios.get<
      {
        toc: TableOfContents;
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference/book`, {
      params: query,
    });
    return res.data;
  }

  async addBookPageAsReference(projectID: string, data: { bookID: string; pageID: string }) {
    const res = await axios.post<
      {
        data: { referenceID: string; citationKey: string, author: string, title: string, year: string, url: string, };
      } & ConductorBaseResponse
    >(`/projects/${projectID}/reference/book`, { ...data });
    return res.data;
  }

  async populateReferencesDetails(projectID: string) {
    try {
      const res = await axios.get<
        {
          data: {
            status?: string;
            message?: string[];
            totalPages?: number;
            completedPages?: number;
          };
        } & ConductorBaseResponse
      >(`/reference/projects/${projectID}/populate`);
      return res.data;
    } catch (error) {
      // Server returns 404 with empty data when no populate job exists.
      if (axios.isAxiosError(error) && (error.response?.status === 404 || error.response?.status === 500)) {
        return (
          error.response.data ?? {
            err: false,
            data: {},
          }
        );
      }
      throw error;
    }
  }
  async createPopulateJob(projectID: string) {
    const res = await axios.post<
      {
        data: { status: boolean; };
      } & ConductorBaseResponse
    >(`/reference/projects/${projectID}/populate`);
    return res.data;
  }

  // Authorship
  async getAuthorshipToc(projectID: string) {
    const res = await axios.get<
      { toc: TableOfContents; status: AuthorshipStatus } & ConductorBaseResponse
    >(`/projects/${projectID}/authorship/toc`);
    return res.data;
  }

  /**
   * Rescans the book. "content" re-reads every page's body (slow); "page" only re-reads tags and
   * keeps the source/content data. Also refreshes the License Restacker (one shared scan).
   */
  async reloadAuthorship(projectID: string, mode: "content" | "page" = "content") {
    const res = await axios.post<{ status: AuthorshipStatus } & ConductorBaseResponse>(
      `/projects/${projectID}/authorship/toc`,
      { mode },
    );
    return res.data;
  }

  async getAuthorship(projectID: string) {
    const res = await axios.get<
      { bookPageID: string; pages: AuthorshipEntry[] } & ConductorBaseResponse
    >(`/projects/${projectID}/authorship`);
    return res.data;
  }

  async getAuthorshipStatus(projectID: string) {
    const res = await axios.get<
      {
        status: AuthorshipStatus | "notfound";
        processing: boolean;
        total: number;
        completed: number;
        failed: number;
        pending: number;
        bulkJob?: AuthorshipBulkJob;
      } & ConductorBaseResponse
    >(`/projects/${projectID}/authorship/status`);
    return res.data;
  }

  /**
   * Changes one role on one page: "set" replaces everyone in the role (null clears it), "add"
   * adds one person and "remove" removes one tag value.
   */
  async updateAuthorshipAuthor(
    projectID: string,
    data: {
      pageID: string;
      role: CreditRole;
      action?: "set" | "add" | "remove";
      authorKey: string | null;
    },
  ) {
    const res = await axios.patch<
      { pageID: string; role: CreditRole; authorKey: string | null } & ConductorBaseResponse
    >(`/projects/${projectID}/authorship/author`, data);
    return res.data;
  }

  async bulkUpdateAuthorshipAuthor(
    projectID: string,
    data: {
      pageIDs: string[];
      role: CreditRole;
      action?: "set" | "add" | "remove";
      authorKey: string | null;
    },
  ) {
    const res = await axios.patch<
      {
        /** Set when pages were queued; poll getAuthorshipStatus for `bulkJob`. */
        jobID?: string;
        queued: number;
        skipped: { pageID: string; reason: string }[];
      } & ConductorBaseResponse
    >(`/projects/${projectID}/authorship/author/bulk`, data);
    return res.data;
  }

  /** Sets a person per page and role in one background job (the Quick Fix). */
  async assignAuthorshipAuthors(
    projectID: string,
    items: { pageID: string; role: CreditRole; authorKey: string }[],
  ) {
    const res = await axios.patch<
      {
        /** Set when pages were queued; poll getAuthorshipStatus for `bulkJob`. */
        jobID?: string;
        queued: number;
        skipped: { pageID: string; reason: string }[];
      } & ConductorBaseResponse
    >(`/projects/${projectID}/authorship/author/assign`, { items });
    return res.data;
  }

  /** Adds or removes one `book<role>@<authorKey>` credit on the book's main page. */
  async updateBookCredit(
    projectID: string,
    data: { role: CreditRole; authorKey: string; action: "add" | "remove" },
  ) {
    const res = await axios.patch<{ pageID: string } & ConductorBaseResponse>(
      `/projects/${projectID}/authorship/book-credit`,
      data,
    );
    return res.data;
  }

  /**
   * Lists the people credited on pages but not yet on the book (and how many page credits aren't
   * linked to an author). With `apply`, also adds them as book credits.
   */
  async compileBookCredits(projectID: string, apply: boolean) {
    const res = await axios.post<
      {
        applied: boolean;
        additions: BookCreditAddition[];
        unlinked: number;
      } & ConductorBaseResponse
    >(`/projects/${projectID}/authorship/book-credits/compile`, { apply });
    return res.data;
  }
}

export default new API();

export interface AgentAttachment { id: string; name: string; size: number; type: string }
export interface AgentAttachmentAction { actionId: string; parameters: Record<string, string>; label: string; destination: { label: string; href: string }; fileField: string; attachments: AgentAttachment[] }
