import { resolveAttachmentTransport, requireAttachmentMultipart, requireAttachmentBeta } from "./api/agent-attachments.js";
import { getAgentBilling } from "./api/services/agent-billing.js";
import { requireBennyAccess, updateBennyAccess, accessInput } from "./api/agent-access.js";
import * as insightsAdmin from "./api/insights-agent.js";
import { registerApiRouter } from "./mcp/endpoint-inventory.js";
import { captureLegacyValidatorSource } from "./mcp/endpoint-metadata.js";
import { validateCreateProject, validateUpdateProjectText, keepValidatedProjectText } from "./api/validators/project-writes.js";
/**
 * @file Defines all routes for the Conductor API.
 * @author LibreTexts <info@libretexts.org>
 */

import express from "express";
import cors from "cors";
import { catchInternal } from "./util/helpers.js";
import { limitActivityClone, limitAddressValidation, rateLimitMiddleware } from "./util/rateLimitHelpers.js";
import middleware from "./middleware.js"; // Route middleware
import assetTagFrameworkAPI from "./api/assettagframeworks.js";
import authorsAPI from "./api/authors.js";
import authAPI from "./api/auth.js";
import coAuthorAPI from "./api/co-author.js";
import storeAPI from "./api/store.js";
import centralIdentityAPI from "./api/central-identity.js";
import clientConfigAPI from "./api/client-config.js";
import usersAPI from "./api/users.js";
import * as uxAcknowledgmentsAPI from "./api/uxAcknowledgments.js";
import * as whatsNewAPI from "./api/whatsnew.js";
import orgsAPI from "./api/organizations.js";
import alertsAPI from "./api/alerts.js";
import adoptionReportAPI from "./api/adoptionreports.js";
import collectionsAPI from "./api/collections.js";
import activitiesAPI from "./api/activities.js";
import studioLegacyAPI from "./api/studio-legacy.js";
import activityAuthoringAPI from "./api/activity-authoring.js";
import activityCollaboratorsAPI from "./api/activity-collaborators.js";
import studioCompatAPI from "./api/studio-compat.js";
import { requireAdaptIntegration } from "./util/adapt-integration.js";
import booksAPI from "./api/books.js";
import homeworkAPI from "./api/homework.js";
import librariesAPI from "./api/libraries.js";
import searchAPI from "./api/search.js";
import searchIndexManagementAPI from "./api/search-index-management.js";
import announcementAPI from "./api/announcements.js";
import peerReviewAPI from "./api/peerreview.js";
import projectsAPI from "./api/projects.js";
import projectfilesAPI from "./api/projectfiles.js";
import tasksAPI from "./api/tasks.js";
import msgAPI from "./api/messaging.js";
import transFeedbackAPI from "./api/translationfeedback.js";
import apiClientsAPI from "./api/apiclients.js";
import CIDDescriptorsAPI from "./api/ciddescriptors.js";
import analyticsAPI from "./api/analytics.js";
import orgEventsAPI from "./api/orgevents.js";
import paymentsAPI from "./api/payments.js";
import kbAPI from "./api/kb.js";
import supportAPI from "./api/support.js";
import supportQueuesAPI from "./api/supportqueues.js";
import projectInvitationsAPI from "./api/projectinvitations.js";
import * as shapeshiftAPI from "./api/shapeshift.js";
import * as bookBotsAPI from "./api/book-bots.js";
import * as publishAPI from "./api/publish.js";

import * as storeValidators from "./api/validators/store.js";
import * as centralIdentityValidators from "./api/validators/central-identity.js";
import * as collectionValidators from "./api/validators/collections.js";
import * as activityValidators from "./api/validators/activities.js";
import * as studioLegacyValidators from "./api/validators/studio-legacy.js";
import * as kbValidators from "./api/validators/kb.js";
import * as LibraryValidators from "./api/validators/libraries.js";
import * as supportValidators from "./api/validators/support.js";
import * as provenanceValidators from "./api/validators/provenance.js";
import provenanceAPI from "./api/provenance.js";
import * as contentSourcesValidators from "./api/validators/content-sources.js";
import contentSourcesAPI from "./api/content-sources.js";
import * as supportQueueValidators from "./api/validators/supportqueues.js";
import * as ProjectValidators from "./api/validators/projects.js";
import * as ProjectFileValidators from "./api/validators/projectfiles.js";
import * as SearchValidators from "./api/validators/search.js";
import * as AssetTagFrameworkValidators from "./api/validators/assettagframeworks.js";
import * as AuthorsValidators from "./api/validators/authors.js";
import * as BookValidators from "./api/validators/book.js";
import * as UserValidators from "./api/validators/user.js";
import * as ProjectInvitationValidators from "./api/validators/project-invitations.js";
import * as ShapeshiftValidators from "./api/validators/shapeshift.js";
import * as BookBotsValidators from "./api/validators/book-bots.js";
import * as PublishValidators from "./api/validators/publish.js";
import * as GlossaryConfigValidators from "./api/validators/glossaryconfig.js";

import remixerAPI from "./api/remixer.js";
import * as RemixerValidators from "./api/validators/remixer.js";
import * as WhatsNewValidators from "./api/validators/whatsnew.js";

import * as RestackerValidators from "./api/validators/Restacker.js";
import restackerAPI from "./api/restacker.js";
import * as ReferenceValidators from "./api/validators/Reference.js";
import referenceAPI from "./api/reference.js";
import * as AuthorshipValidators from "./api/validators/Authorship.js";
import authorshipAPI from "./api/authorship.js";

// Capture validator evidence once at route setup; request validation is unchanged.
for (const api of [CIDDescriptorsAPI, adoptionReportAPI, alertsAPI, analyticsAPI,
  announcementAPI, apiClientsAPI, assetTagFrameworkAPI, authAPI, centralIdentityAPI,
  msgAPI, orgEventsAPI, orgsAPI, peerReviewAPI, projectsAPI, storeAPI, tasksAPI,
  transFeedbackAPI, usersAPI]) captureLegacyValidatorSource(api);

const corsMiddleware = cors({
  origin(origin, callback) {
    /* Build dynamic origins list */
    let allowedOrigins = [];

    // Allow same-origin requests
    if (!origin) {
      return callback(null, true);
    }

    // Check allowed production and development origins
    if (process.env.NODE_ENV === "production") {
      allowedOrigins = String(process.env.PRODUCTIONURLS).split(",").map((url) => url.trim());
      allowedOrigins.push(/\.libretexts\.org$/); // any LibreTexts subdomain
    }

    if (process.env.NODE_ENV === "development") {
      if (process.env.DEVELOPMENTURLS) {
        allowedOrigins = String(process.env.DEVELOPMENTURLS).split(",").map((url) => url.trim());
      } else {
        allowedOrigins = ["http://localhost:5000","http://localhost:5500","http://127.0.0.1:5500"];
      }
    }

    /* Check provided origin */
    const foundOrigin = allowedOrigins.find((allowed) => {
      if (typeof allowed === "string") return allowed === origin;
      if (allowed instanceof RegExp) return allowed.test(origin);
      return false;
    });

    if (foundOrigin) {
      return callback(null, origin);
    }
    return callback(new Error("CORS policy: Not allowed by CORS"));
  },
  methods: ["GET", "PUT", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Origin",
    "Content-Type",
    "Authorization",
    "X-Requested-With",
  ],
  credentials: true,
  maxAge: 7200,
});

// Handle asset permalinks (no /api/v1 prefix)
export const permalinkRouter = express.Router();
permalinkRouter.use(corsMiddleware);
permalinkRouter.route("/:projectID/:fileID").get(
  middleware.validateZod(ProjectFileValidators.getProjectFileDownloadURLSchema),
  projectfilesAPI.redirectPermanentLink
);

// Handle standard API routes (with /api/v1 prefix)
const router = express.Router();

// Anonymous reads the library pages fetch on every load, cached at Cloudflare.
// Cloudflare's cache ignores `Vary: Origin`, so the reflected origin from
// corsMiddleware would be replayed to every other library. `*` without
// credentials is safe to cache.
const publicCacheableCors = cors({ origin: "*", methods: ["GET"], maxAge: 7200 });
const PUBLIC_CACHEABLE_PATHS = [/^\/reference\/projects\/[^/]+$/, /^\/authors\/key\/[^/]+$/];
router.use((req, res, next) =>
  (req.method === "GET" || req.method === "OPTIONS") &&
  PUBLIC_CACHEABLE_PATHS.some((re) => re.test(req.path))
    ? publicCacheableCors(req, res, next)
    : corsMiddleware(req, res, next)
);
const globalJsonParser = express.json();
const rawBodyPaths = ["/payments/webhook", "/store/webhooks/stripe", "/store/webhooks/lulu"];
router.use((req, res, next) => {
  const pathname = req.path ?? req._parsedUrl?.pathname;

  // If we can't reliably determine the path, fall back to normal JSON parsing.
  if (!pathname) return globalJsonParser(req, res, next);

  // Screenshot payloads are parsed after superadmin authorization.
  if (pathname === "/agent/admin/chat" && req.method === "POST") return next();
  // Raw-body webhooks parse their own payload with express.raw at the route level.
  if (rawBodyPaths.includes(pathname)) return next();
  // Remixer writes are parsed after auth with a 2mb limit (see the /remixer route defs).
  if (pathname.startsWith("/remixer/") && (req.method === "POST" || req.method === "PUT")) {
    return next();
  }
  // Quick Fix assignments can list thousands of pages; parsed after auth with a 2mb limit.
  if (req.method === "PATCH" && /^\/projects\/[^/]+\/authorship\/author\/assign$/.test(pathname)) {
    return next();
  }
  return globalJsonParser(req, res, next);
});
router.use(express.urlencoded({ extended: false }));
router.use(middleware.authSanitizer);

/** Globally resolve user identity (if token present) for rate limiting
 * This global check ONLY verifies the token and extracts basic user attributes for rate limiting purposes
 * - it DOES NOT load user roles or enforce permissions (that is done in route-specific middleware)
 */
router.use(authAPI.optionalVerifyRequest);
router.use(rateLimitMiddleware);

/* Auth */
router.route("/oidc/libretexts").get(authAPI.completeLogin);
router.route("/oidc/back-channel-slo").post(authAPI.handleSingleLogout);

router.route("/auth/login").get(authAPI.initLogin);

router.route("/auth/logout").get(authAPI.logout).post(authAPI.logout);

router
  .route("/auth/fallback-auth")
  .post(
    authAPI.validate("fallbackAuthLogin"),
    middleware.checkValidationErrors,
    authAPI.fallbackAuthLogin
  );

/* LibreOne Auth */
router
  .route("/central-identity/users")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("getUsers"),
    middleware.checkValidationErrors,
    centralIdentityAPI.getUsers
  );

router
  .route("/central-identity/users/:id")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("getUser"),
    middleware.checkValidationErrors,
    centralIdentityAPI.getUser
  )
  .patch(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("updateUser"),
    middleware.checkValidationErrors,
    centralIdentityAPI.updateUser
  )
  .delete(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(centralIdentityValidators.DeleteUserValidator),
    middleware.checkValidationErrors,
    centralIdentityAPI.deleteUser
  );

router
  .route("/central-identity/users/:id/email")
  .put(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("changeUserEmail"),
    middleware.checkValidationErrors,
    centralIdentityAPI.changeUserEmail
  );

router
  .route("/central-identity/users/:id/password")
  .post(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(centralIdentityValidators.ChangeUserPasswordValidator),
    centralIdentityAPI.changeUserPassword
  );

router
  .route("/central-identity/users/:id/disable")
  .patch(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("disableUser"),
    middleware.checkValidationErrors,
    centralIdentityAPI.disableUser
  )

router
  .route("/central-identity/users/:id/re-enable")
  .patch(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("reEnableUser"),
    middleware.checkValidationErrors,
    centralIdentityAPI.reEnableUser
  )

router
  .route("/central-identity/users/:id/academy-online")
  .patch(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("updateUserAcademyOnlineAccess"),
    middleware.checkValidationErrors,
    centralIdentityAPI.updateUserAcademyOnlineAccess
  );

router
  .route("/central-identity/users/:id/applications")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("getUserApplications"),
    middleware.checkValidationErrors,
    centralIdentityAPI.getUserApplications
  )
  .post(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("addUserApplications"),
    middleware.checkValidationErrors,
    centralIdentityAPI.addUserApplications
  );

router
  .route("/central-identity/users/:id/applications/:applicationId")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(
      centralIdentityValidators.CheckUserApplicationAccessValidator
    ),
    centralIdentityAPI.checkUserApplicationAccess
  )
  .delete(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("deleteUserApplication"),
    middleware.checkValidationErrors,
    centralIdentityAPI.deleteUserApplication
  );

router
  .route("/central-identity/users/applications/:applicationId")
  .post(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(
      centralIdentityValidators.CheckUsersApplicationAccessValidator
    ),
    centralIdentityAPI.checkUsersApplicationAccess
  )

router.route("/central-identity/users/:id/app-licenses")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("getUserAppLicenses"),
    middleware.checkValidationErrors,
    centralIdentityAPI.getUserAppLicenses
  )

router
  .route("/central-identity/users/:userId/notes")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(UserValidators.GetUserNotesSchema),
    centralIdentityAPI.getUserNotes
  )
  .post(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(UserValidators.CreateUserNoteSchema),
    centralIdentityAPI.createUserNote
  );

router
  .route("/central-identity/users/:userId/notes/:noteId")
  .patch(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(UserValidators.UpdateUserNoteSchema),
    centralIdentityAPI.updateUserNote
  )
  .delete(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(UserValidators.DeleteUserNoteSchema),
    centralIdentityAPI.deleteUserNote
  );

router
  .route("/central-identity/users/:id/orgs")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("getUserOrgs"),
    middleware.checkValidationErrors,
    centralIdentityAPI.getUserOrgs
  )
  .post(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("addUserOrgs"),
    middleware.checkValidationErrors,
    centralIdentityAPI.addUserOrgs
  );

router
  .route("/central-identity/users/:id/orgs/:orgId")
  .delete(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("deleteUserOrg"),
    middleware.checkValidationErrors,
    centralIdentityAPI.deleteUserOrg
  );

router
  .route("/central-identity/users/:id/orgs/:orgId/admin-role")
  .patch(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("updateUserAdminRole"),
    middleware.checkValidationErrors,
    centralIdentityAPI.updateUserAdminRole
  );

router.route("/central-identity/app-licenses").get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  centralIdentityAPI.getAppLicenses
);

router.route("/central-identity/app-licenses/grant")
  .post(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("grantAppLicense"),
    middleware.checkValidationErrors,
    centralIdentityAPI.grantAppLicense
  );

router.route("/central-identity/app-licenses/revoke")
  .post(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("revokeAppLicense"),
    middleware.checkValidationErrors,
    centralIdentityAPI.revokeAppLicense
  );

router.route("/central-identity/app-licenses/:id/bulk-generate")
  .post(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("bulkGenerateAccessCodes"),
    middleware.checkValidationErrors,
    centralIdentityAPI.bulkGenerateAccessCodes
  );

router
  .route("/central-identity/apps")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.getApplicationsPriveledged
  );

router
  .route("/central-identity/public/apps")
  .get(
    middleware.checkCentralIdentityConfig,
    centralIdentityAPI.getApplicationsPublic
  );

router
  .route("/central-identity/orgs")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("getOrgs"),
    middleware.checkValidationErrors,
    centralIdentityAPI.getOrgs
  )
  .post(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("createOrg"),
    middleware.checkValidationErrors,
    centralIdentityAPI.createOrg
  );

router
  .route("/central-identity/orgs/:orgId")
  .delete(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("deleteOrg"),
    middleware.checkValidationErrors,
    centralIdentityAPI.deleteOrg
  )
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("getOrg"),
    middleware.checkValidationErrors,
    centralIdentityAPI.getOrg
  )
  .patch(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("updateOrg"),
    middleware.checkValidationErrors,
    centralIdentityAPI.updateOrg
  );

router
  .route("/central-identity/orgs/:orgId/admins")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("getOrgAdmins"),
    middleware.checkValidationErrors,
    centralIdentityAPI.getOrgAdmins
  );

router.route("/central-identity/adapt-orgs").get(
  centralIdentityAPI.validate("getADAPTOrgs"), // Don't need checkCentralIdentityConfig here because it does not require a valid API key
  middleware.checkValidationErrors,
  centralIdentityAPI.getADAPTOrgs
);

router
  .route("/central-identity/systems")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.getSystems
  )
  .post(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("createSystem"),
    middleware.checkValidationErrors,
    centralIdentityAPI.createSystem
  );

router
  .route("/central-identity/systems/:systemId")
  .delete(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("deleteUserOrg"),
    middleware.checkValidationErrors,
    centralIdentityAPI.deleteSystem
  )
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("getSystem"),
    middleware.checkValidationErrors,
    centralIdentityAPI.getSystem
  )
  .put(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("updateSystem"),
    middleware.checkValidationErrors,
    centralIdentityAPI.updateSystem
  );

router
  .route("/central-identity/services")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.getServices
  );

router
  .route("/central-identity/services/:id")
  .put(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.updateService
  );

router
  .route("/central-identity/verification-requests")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(
      centralIdentityValidators.GetVerificationRequestsSchema
    ),
    centralIdentityAPI.getVerificationRequests
  );

router
  .route("/central-identity/verification-requests/:id")
  .get(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("getVerificationRequest"),
    middleware.checkValidationErrors,
    centralIdentityAPI.getVerificationRequest
  )
  .patch(
    middleware.checkCentralIdentityConfig,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    centralIdentityAPI.validate("updateVerificationRequest"),
    middleware.checkValidationErrors,
    centralIdentityAPI.updateVerificationRequest
  );

// Public route
router
  .route("/central-identity/licenses")
  .get(middleware.checkCentralIdentityConfig, centralIdentityAPI.getLicenses);

/* Client Config */
router.route('/config').get(
  clientConfigAPI.getClientConfig
);

/* Organizations */
router
  .route("/orgs")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    orgsAPI.validate("getAllOrganizations"),
    middleware.checkValidationErrors,
    orgsAPI.getAllOrganizations
  );

router.route("/orgs/libregrid").get(orgsAPI.getLibreGridOrganizations);

router.route("/org").get(orgsAPI.getCurrentOrganization);

router
  .route("/org/:orgID")
  .get(
    orgsAPI.validate("getinfo"),
    middleware.checkValidationErrors,
    orgsAPI.getOrganizationInfo
  )
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    authAPI.assertCampusAdminForOrgParam,
    orgsAPI.validate("updateinfo"),
    middleware.checkValidationErrors,
    orgsAPI.updateOrganizationInfo
  );

router
  .route("/org/:orgID/branding-images/:assetName")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    authAPI.assertCampusAdminForOrgParam,
    orgsAPI.validate("updateBrandingImageAsset"),
    middleware.checkValidationErrors,
    orgsAPI.assetUploadHandler,
    orgsAPI.updateBrandingImageAsset
  );

router
  .route("/org/:orgID/automatic-catalog-matching")
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    authAPI.assertCampusAdminForOrgParam,
    orgsAPI.validate("updateAutomaticCatalogMatchingSettings"),
    middleware.checkValidationErrors,
    orgsAPI.updateAutomaticCatalogMatchingSettings
  );

router
  .route("/org/:orgID/campus-admins")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    authAPI.assertCampusAdminForOrgParam,
    orgsAPI.validate("getCampusAdmins"),
    middleware.checkValidationErrors,
    orgsAPI.getCampusAdmins
  );

router
  .route("/org/:orgID/custom-cover-config")
  .get(
    orgsAPI.validate("getCustomCoverConfig"),
    middleware.checkValidationErrors,
    orgsAPI.getCustomCoverConfig
  );

/* Asset Tag Frameworks */
router
  .route("/assettagframeworks")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    assetTagFrameworkAPI.validate("getFrameworks"),
    middleware.checkValidationErrors,
    assetTagFrameworkAPI.getFrameworks
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    assetTagFrameworkAPI.validate("createFramework"),
    middleware.checkValidationErrors,
    assetTagFrameworkAPI.createFramework
  );

router
  .route("/assettagframeworks/campusdefault/:orgID")
  .get(
    middleware.validateZod(
      AssetTagFrameworkValidators.getCampusDefaultFrameworkValidator
    ),
    assetTagFrameworkAPI.getCampusDefaultFramework
  );

router
  .route("/assettagframeworks/:uuid")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    assetTagFrameworkAPI.validate("getFramework"),
    middleware.checkValidationErrors,
    assetTagFrameworkAPI.getFramework
  )
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    assetTagFrameworkAPI.validate("updateFramework"),
    middleware.checkValidationErrors,
    assetTagFrameworkAPI.updateFramework
  );

/* Authors */
router
  .route("/authors")
  .get(
    middleware.validateZod(AuthorsValidators.GetAuthorsValidator),
    authorsAPI.getAuthors
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(AuthorsValidators.CreateAuthorValidator),
    authorsAPI.createAuthor
  );

// Declared before /authors/:id, which would otherwise capture "groups"/"keys" as an id.
router
  .route("/authors/groups")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(AuthorsValidators.CreateAuthorGroupValidator),
    authorsAPI.createAuthorGroup
  );

router
  .route("/authors/similar")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(AuthorsValidators.FindSimilarAuthorsValidator),
    authorsAPI.findSimilarAuthors
  );

// Public: no login or role. Lightweight search by name or key, e.g. for autocomplete.
router
  .route("/authors/search")
  .get(
    middleware.validateZod(AuthorsValidators.SearchAuthorsValidator),
    authorsAPI.searchAuthors
  );

router
  .route("/authors/keys")
  .get(
    middleware.validateZod(AuthorsValidators.GetAuthorsByNameKeysValidator),
    authorsAPI.getAuthorsByNameKeys
  );

router
  .route("/authors/:id")
  .get(
    middleware.validateZod(AuthorsValidators.GetAuthorValidator),
    authorsAPI.getAuthor
  )
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(AuthorsValidators.UpdateAuthorValidator),
    authorsAPI.updateAuthor
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(AuthorsValidators.DeleteAuthorValidator),
    authorsAPI.deleteAuthor
  );

router
  .route("/authors/:id/picture")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(AuthorsValidators.UploadAuthorPictureValidator),
    authorsAPI.authorPictureUploadHandler,
    authorsAPI.uploadAuthorPicture
  );

router
  .route("/authors/key/:key")
  .get(
    middleware.validateZod(AuthorsValidators.GetAuthorByNameKeyValidator),
    authorsAPI.getAuthorByNameKey
  );

router
  .route("/authors/:id/assets")
  .get(
    middleware.validateZod(AuthorsValidators.GetAuthorAssetsValidator),
    authorsAPI.getAuthorAssets
  );

/* Adoption Reports */
// (submission route can be anonymous)
router
  .route("/adoptionreport")
  .post(
    middleware.checkLibreCommons,
    adoptionReportAPI.validate("submitReport"),
    middleware.checkValidationErrors,
    adoptionReportAPI.submitReport
  );

router
  .route("/adoptionreports")
  .get(
    middleware.checkLibreCommons,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    adoptionReportAPI.validate("getReports"),
    middleware.checkValidationErrors,
    adoptionReportAPI.getReports
  );

router
  .route("/adoptionreport/delete")
  .delete(
    middleware.checkLibreCommons,
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    adoptionReportAPI.validate("deleteReport"),
    middleware.checkValidationErrors,
    adoptionReportAPI.deleteReport
  );

router.route("/store/checkout/session").post(
  authAPI.optionalVerifyRequest,
  authAPI.optionalGetUserAttributes,
  middleware.validateZod(storeValidators.CreateCheckoutSessionSchema),
  storeAPI.createCheckoutSession
)

router.route("/store/checkout/session/:order_id").get(
  authAPI.optionalVerifyRequest, // User does not need to be logged in to check order status - order ID is pseudorandom
  authAPI.optionalGetUserAttributes,
  middleware.validateZod(storeValidators.GetOrderInfoSchema),
  storeAPI.getOrder
)

router.route("/store/checkout/shipping-options").post(
  authAPI.optionalVerifyRequest,
  authAPI.optionalGetUserAttributes,
  limitAddressValidation, // Tighter rate limit for address validation and shipping options
  middleware.validateZod(storeValidators.GetShippingOptionsSchema),
  storeAPI.getShippingOptions
)

router.route("/store/checkout/validate-address").post(
  authAPI.optionalVerifyRequest,
  authAPI.optionalGetUserAttributes,
  limitAddressValidation, // Tighter rate limit for address validation and shipping options
  middleware.validateZod(storeValidators.ValidateAddressSchema),
  storeAPI.validateAddress
)

router.route("/store/admin/orders").get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(storeValidators.AdminGetStoreOrdersSchema),
  storeAPI.adminGetStoreOrders
);

router.route("/store/admin/orders/:order_id").get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(storeValidators.AdminGetStoreOrderSchema),
  storeAPI.adminGetStoreOrder
);

router.route("/store/admin/orders/:order_id/resubmit").post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(storeValidators.AdminResubmitPrintJobSchema),
  storeAPI.adminResubmitPrintJob
);

router.route("/store/admin/orders/:order_id/print-job-payload").get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(storeValidators.AdminGetPrintJobPayloadSchema),
  storeAPI.adminGetPrintJobPayload
);

router.route("/store/admin/orders/:order_id/print-job").post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(storeValidators.AdminSubmitManualPrintJobSchema),
  storeAPI.adminSubmitManualPrintJob
);

router.route("/store/products").get(
  middleware.validateZod(storeValidators.GetStoreProductsSchema),
  storeAPI.getStoreProducts
)

router.route("/store/products/most-popular").get(
  middleware.validateZod(storeValidators.GetMostPopularStoreProductsSchema),
  storeAPI.getMostPopularStoreProducts
);

router.route("/store/products/:product_id").get(
  middleware.validateZod(storeValidators.GetStoreProductSchema),
  storeAPI.getStoreProduct
);

router.route("/store/sync").put(
  middleware.checkLibreAPIKey,
  storeAPI.syncBooksToStripe
);

router.route("/store/sync/:bookID").put(
  middleware.checkLibreAPIKey,
  middleware.validateZod(storeValidators.SyncSingleBookToStripeSchema),
  storeAPI.syncSingleBookToStripe
);

router.route("/store/webhooks/stripe").post(
  express.raw({ type: "application/json" }),
  storeAPI.processStripeWebhook
);

router.route("/store/webhooks/lulu").post(
  express.raw({ type: "application/json" }),
  storeAPI.processLuluWebhook
)

/* Translation Feedback */
// (submission route can be anonymous)
router
  .route("/translationfeedback")
  .post(
    middleware.checkLibreCommons,
    transFeedbackAPI.validate("submitFeedback"),
    middleware.checkValidationErrors,
    transFeedbackAPI.submitFeedback
  );

router
  .route("/translationfeedback/export")
  .get(
    middleware.checkLibreCommons,
    transFeedbackAPI.validate("exportFeedback"),
    middleware.checkValidationErrors,
    transFeedbackAPI.exportFeedback
  );

/* Commons Collections */
router
  .route("/commons/collections")
  .get(
    middleware.validateZod(collectionValidators.getCommonsCollectionsSchema),
    collectionsAPI.getCommonsCollections
  );

router
  .route("/commons/collections/all")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(collectionValidators.getAllCollectionsSchema),
    collectionsAPI.getAllCollections
  );

// These are defined first because of the nature in which route params fall-through
router
  .route("/commons/collection/:collID/resources")
  .get(
    middleware.validateZod(collectionValidators.getCollectionResourcesSchema),
    collectionsAPI.getCollectionResources
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(collectionValidators.addCollectionResourceSchema),
    collectionsAPI.addResourcesToCollection
  );

router
  .route("/commons/collection/:collID/resources/:resourceID")
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(collectionValidators.removeCollectionResourceSchema),
    collectionsAPI.removeResourceFromCollection
  );

router
  .route("/commons/collection/:collID/assets/:assetName")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(
      collectionValidators.updateCollectionImageAssetSchema
    ),
    collectionsAPI.assetUploadHandler,
    collectionsAPI.updateCollectionImageAsset
  );
// end

router
  .route("/commons/collection/:collID?")
  .get(
    middleware.validateZod(collectionValidators.getCollectionSchema),
    collectionsAPI.getCollection
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(collectionValidators.createCollectionSchema),
    collectionsAPI.createCollection
  )
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(collectionValidators.editCollectionSchema),
    collectionsAPI.editCollection
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(collectionValidators.deleteCollectionSchema),
    collectionsAPI.deleteCollection
  );

/* Commons Activities (H5P) */
router
  .route("/commons/activities")
  .get(
    middleware.validateZod(activityValidators.getCommonsActivitiesSchema),
    activitiesAPI.getCommonsActivities
  );

// Declared before the :activityID route because of the nature in which route
// params fall-through.
router
  .route("/commons/activities/h5p/:h5pContentID")
  .get(
    middleware.validateZod(activityValidators.getActivityByH5PIDSchema),
    activitiesAPI.getActivityByH5PID
  );

router
  .route("/commons/activities/author/:uuid")
  .get(
    middleware.validateZod(activityValidators.getActivitiesByAuthorSchema),
    activitiesAPI.getActivitiesByAuthor
  );
// end

// Replacements for the Studio API paths ADAPT calls, in Studio's exact
// shapes. The studio.libretexts.org Worker forwards each path here once it
// passes its diff against the captured production responses. Anonymous, as
// Studio's were, except author lookups, which kept Studio's Basic auth.
// Production only; see util/adapt-integration.ts.
router.route("/studio/h5p/:idOrAll").get(middleware.checkLibreCommons, requireAdaptIntegration, studioCompatAPI.getStudioH5P);
router
  .route("/studio/author/:email")
  .get(middleware.checkLibreCommons, requireAdaptIntegration, studioCompatAPI.requireStudioBasicAuth, studioCompatAPI.getStudioAuthorH5P);
// "list" is declared before ":cid" so it is not read as a collection id.
router.route("/studio/collections/list").get(middleware.checkLibreCommons, requireAdaptIntegration, studioCompatAPI.getStudioCollectionsList);
router.route("/studio/collections/:cid").get(middleware.checkLibreCommons, requireAdaptIntegration, studioCompatAPI.getStudioCollection);

// H5P authoring. Conductor decides who may edit what and signs capability
// tokens for the H5P service, which owns the content. Owners, collaborators
// and LibreTexts staff (support, superadmin) edit; only owners delete. Routes
// that admit staff load roles with getUserAttributes. See H5P_AUTHORING_DESIGN.md.
router
  .route("/activities")
  .post(
    authAPI.verifyRequest,
    middleware.validateZod(activityValidators.createActivitySchema),
    activityAuthoringAPI.createActivity
  );

router
  .route("/activities/subjects")
  .get(authAPI.verifyRequest, activityAuthoringAPI.listActivitySubjects);

router
  .route("/activities/:activityID/authoring")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(activityValidators.activityIDOnlySchema),
    activityAuthoringAPI.getActivityForEditing
  );

router
  .route("/activities/editor-token")
  .post(authAPI.verifyRequest, activityAuthoringAPI.issueNewActivityEditorToken);

router
  .route("/activities/:activityID/clone")
  .post(
    authAPI.verifyRequest,
    limitActivityClone,
    authAPI.getUserAttributes,
    middleware.validateZod(activityValidators.activityIDOnlySchema),
    activityAuthoringAPI.cloneActivity
  );

// Daily, triggered externally like /alerts/processdaily.
router
  .route("/activities/automation/cleanup")
  .put(middleware.checkLibreAPIKey, activityAuthoringAPI.cleanupAbandonedActivities);

// Hourly, triggered externally. Production only, replaces Studio's ADAPT id cron.
router
  .route("/activities/automation/adapt-ids")
  .put(middleware.checkLibreAPIKey, activityAuthoringAPI.syncAdaptIDsJob);

// Hourly, triggered externally. Makes the H5P service's private flags match.
router
  .route("/activities/automation/h5p-visibility")
  .put(middleware.checkLibreAPIKey, activityAuthoringAPI.reconcileH5PVisibility);

// Triggered externally on a schedule. Each call runs one time-boxed slice of
// the page provenance backfill and resumes where the previous one stopped.
router
  .route("/provenance/automation/scan")
  .put(
    middleware.checkLibreAPIKey,
    middleware.validateZod(provenanceValidators.RunProvenanceScanSchema),
    provenanceAPI.runScanJob,
  );

// LibreTexts staff: library-wide reuse totals and the book connection graph.
router
  .route("/provenance/stats")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["superadmin", "support"]),
    provenanceAPI.getStats,
  );

router
  .route("/provenance/graph")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["superadmin", "support"]),
    middleware.validateZod(provenanceValidators.GetProvenanceGraphSchema),
    provenanceAPI.getGraph,
  );

router
  .route("/provenance/map")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["superadmin", "support"]),
    middleware.validateZod(provenanceValidators.GetProvenanceMapSchema),
    provenanceAPI.getMap,
  );

// Triggered externally once or a few times a day, before notify: reads each
// library's change feed from where the last run stopped and applies it.
router
  .route("/provenance/automation/changes")
  .put(
    middleware.checkLibreAPIKey,
    middleware.validateZod(provenanceValidators.RunProvenanceChangesSchema),
    provenanceAPI.runChangesJob,
  );

// Daily, triggered externally: one email per project lead about reused pages
// that changed or were deleted since the last run.
router
  .route("/provenance/automation/notify")
  .put(
    middleware.checkLibreAPIKey,
    middleware.validateZod(provenanceValidators.RunProvenanceNotifySchema),
    provenanceAPI.runNotifyJob,
  );

router
  .route("/activities/:activityID")
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(activityValidators.updateActivitySchema),
    activityAuthoringAPI.updateActivity
  )
  .delete(
    authAPI.verifyRequest,
    middleware.validateZod(activityValidators.activityIDOnlySchema),
    activityAuthoringAPI.deleteActivity
  );

// Owners and staff manage collaborators; a collaborator may remove only themselves.
router
  .route("/activities/:activityID/collaborators/search")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(activityValidators.searchActivityCollaboratorsSchema),
    activityCollaboratorsAPI.searchCollaboratorCandidates
  );

router
  .route("/activities/:activityID/collaborators/:uuid")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(activityValidators.activityCollaboratorSchema),
    activityCollaboratorsAPI.addCollaborator
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(activityValidators.activityCollaboratorSchema),
    activityCollaboratorsAPI.removeCollaborator
  );

router
  .route("/activities/:activityID/editor-token")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(activityValidators.activityIDOnlySchema),
    activityAuthoringAPI.issueEditorToken
  );

// Opens a private activity's embed on the H5P service. See issueViewToken.
router
  .route("/activities/:activityID/view-token")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(activityValidators.activityIDOnlySchema),
    activityAuthoringAPI.issueViewToken
  );

// The signed-in user's own activities, for My H5P.
router
  .route("/activities/mine")
  .get(
    authAPI.verifyRequest,
    middleware.validateZod(activityValidators.getMyActivitiesSchema),
    activitiesAPI.getMyActivities
  );

router
  .route("/commons/activities/:activityID")
  .get(
    // Roles, when signed in, so staff can open private activities.
    authAPI.optionalGetUserAttributes,
    middleware.validateZod(activityValidators.getActivitySchema),
    activitiesAPI.getActivity
  );

// ADAPT question-bank reconciliation feed, replacing Studio's /api/v2/nodes.
// Anonymous by design: Studio served it without authentication and ADAPT pulls
// it unauthenticated today. Restricted to the LibreTexts instance.
router
  .route("/commons/activities-adapt-feed")
  .get(
    middleware.checkLibreCommons,
    requireAdaptIntegration,
    middleware.validateZod(activityValidators.getAdaptFeedSchema),
    activitiesAPI.getAdaptFeed
  );

// Old studio.libretexts.org page URLs, sent here by Cloudflare Single
// Redirects after cutover. Always answers with a redirect. Anonymous, and
// restricted to the LibreTexts instance, which is the only one Studio fed.
router
  .route("/commons/studio-legacy/:kind(h5p|node|collection)/:value")
  .get(
    middleware.checkLibreCommons,
    middleware.validateZod(studioLegacyValidators.resolveStudioLegacyPathSchema),
    studioLegacyAPI.resolveStudioLegacyPath
  );

// Data export endpoint for 3rd-party content hosts
router
  .route("/commons/kbexport")
  .get(middleware.checkLibreCommons, booksAPI.retrieveKBExport);

/* Libraries Directory */
router.route("/commons/libraries").get(librariesAPI.getLibraries);

/* Shelf picker for auto-managed Collections. Declared before
   `/commons/libraries/:subdomain` so the more specific path wins. */
router.route("/commons/libraries/shelves/search").get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
  middleware.validateZod(LibraryValidators.FindShelfAcrossLibrariesSchema),
  catchInternal((req, res) => librariesAPI.findShelfAcrossLibraries(req, res)),
);

router.route("/commons/libraries/:subdomain/shelves").get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
  middleware.validateZod(LibraryValidators.GetLibraryShelvesSchema),
  catchInternal((req, res) => librariesAPI.getLibraryShelves(req, res)),
);

router.route("/commons/libraries/:subdomain").get(
  middleware.validateZod(LibraryValidators.GetLibraryBySubdomainSchema),
  librariesAPI.getLibraryBySubdomain
)

/* Commons Management */
router
  .route("/commons/syncwithlibs")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    booksAPI.syncWithLibraries
  );

router
  .route("/commons/syncwithlibs/automated")
  .put(
    middleware.checkLibreAPIKey,
    booksAPI.runAutomatedSyncWithLibraries
  );

router.route("/commons/sync-with-search-index").post(
  middleware.checkLibreAPIKey,
  booksAPI.syncWithSearchIndex,
)

router.route("/projects/sync-with-search-index").post(
  middleware.checkLibreAPIKey,
  projectsAPI.syncWithSearchIndex,
)

/* Search Index Management */
router.route("/search-index/status").get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  searchIndexManagementAPI.getIndexStatus
);

router.route("/search-index/resync").post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  searchIndexManagementAPI.resyncIndex
);

router.route("/search-index/reinitialize-settings").post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  searchIndexManagementAPI.reinitializeIndexSettings
);

router.route("/search-index/clear-search-queries").post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  searchIndexManagementAPI.clearSearchQueriesIndex
);

/* Commons Books/Catalogs */
router
  .route("/commons/catalog")
  .get(
    middleware.validateZod(BookValidators.getCommonsCatalogSchema),
    booksAPI.getCommonsCatalog
  );

router
  .route("/commons/mastercatalog")
  .get(
    middleware.validateZod(BookValidators.getMasterCatalogSchema),
    booksAPI.getMasterCatalog
  );

router.route("/commons/mastercatalog/v2").get(
  middleware.validateZod(BookValidators.getMasterCatalogSchema),
  booksAPI.getMasterCatalogV2
);

router
  .route("/commons/book")
  .post(
    authAPI.verifyRequest,
    middleware.validateZod(BookValidators.createBookSchema),
    booksAPI.createBook
  );

router
  .route("/commons/book/get-cover-id-by-url")
  .get(
    middleware.validateZod(BookValidators.getCoverIdByUrlSchema),
    booksAPI.getCoverIdByUrl
  );

router
  .route("/commons/book/:bookID")
  .get(
    middleware.validateZod(BookValidators.getWithBookIDParamSchema),
    booksAPI.getBookDetail
  )
  .delete(
    middleware.validateZod(BookValidators.deleteBookSchema),
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    booksAPI.deleteBook
  );

router
  .route("/commons/book/:bookID/files/:fileID/download")
  .get(
    middleware.validateZod(BookValidators.downloadBookFileSchema),
    booksAPI.downloadBookFile
  );

router
  .route("/commons/book/:bookID/toc")
  .get(
    middleware.validateZod(BookValidators.getWithBookIDParamSchema),
    booksAPI.getBookTOC
  );

// glossary routes
router.route("/commons/book/:library/:coverID/glossary")
  // get glossary of a book
  .get(
    authAPI.optionalGetUserAttributes,
    middleware.validateZod(BookValidators.getWithCoverIDParamSchema),
    booksAPI.getBookGlossary
  )
  // add glossary usage
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    booksAPI.glossaryImageUploadHandler,
    middleware.validateZod(BookValidators.addWithCoverIDParamSchema),
    booksAPI.addBookGlossary
  )
  // read from cxone glossary and add to glossary usage
  // glossary page id is in the body
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.readFromCxOneGlossaryAndAddToGlossaryUsageSchema),
    booksAPI.addExternalGlossaryToGlossaryUsage
  )
  // add page to glossary usage
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    booksAPI.glossaryImageUploadHandler,
    middleware.validateZod(BookValidators.addPageWithCoverIDParamSchema),
    booksAPI.addPageToGlossaryUsage
  );

  // bulk-import glossary terms from an uploaded CSV file (runs as a background job)
  router.route("/commons/book/:library/:coverID/glossary/csv-import").post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    booksAPI.glossaryCsvUploadHandler,
    middleware.validateZod(BookValidators.importGlossaryFromCsvSchema),
    booksAPI.startGlossaryCsvImportJob
  );

  router.route("/commons/glossary/csv-import/:jobID").get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.getGlossaryCsvImportJobStatusSchema),
    booksAPI.getGlossaryCsvImportJobStatus
  );

  router.route("/commons/book/:library/:coverID/glossary/usage/bulk").delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.bulkDeleteGlossaryUsageSchema),
    booksAPI.bulkDeleteGlossaryUsage
  );

  router.route("/commons/book/:library/:coverID/glossary/usage/bulk/attribution").patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.bulkUpdateGlossaryAttributionSchema),
    booksAPI.bulkUpdateGlossaryAttribution
  );

  router.route("/commons/book/:library/:coverID/glossary-config")
    .get(
      authAPI.verifyRequest,
      authAPI.getUserAttributes,
      middleware.validateZod(GlossaryConfigValidators.getGlossaryConfigSchema),
      booksAPI.getGlossaryConfig
    )
    .put(
      authAPI.verifyRequest,
      authAPI.getUserAttributes,
      middleware.validateZod(GlossaryConfigValidators.saveGlossaryConfigSchema),
      booksAPI.saveGlossaryConfig
    )
    .delete(
      authAPI.verifyRequest,
      authAPI.getUserAttributes,
      middleware.validateZod(GlossaryConfigValidators.deleteGlossaryConfigSchema),
      booksAPI.deleteGlossaryConfig
    );

  router.route("/commons/glossary/usage/:usageID").delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.deleteWithUsageIDParamSchema),
    booksAPI.deleteBookGlossaryUsage
  );
  // delete page from glossary usage
  router.route("/commons/glossary/usage/:usageID/page/:pageID").delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.deleteWithUsageIDParamSchema),
    booksAPI.deleteBookGlossaryUsage
  );
  router.route("/commons/glossary/usage/:usageID/image").get(
    middleware.validateZod(BookValidators.getWithUsageIDParamSchema),
    booksAPI.getGlossaryUsageImage
  );

  router.route("/commons/glossary/page/:pageID/library/:library").post(
    middleware.validateZod(BookValidators.getWithPageIDParamAndLibraryParamSchema),
    booksAPI.getGlossaryPage
  )
  .get(
    middleware.validateZod(BookValidators.getWithPageIDParamAndLibraryParamSchema),
    booksAPI.getGlossaryDetails
  );

router
  .route("/commons/glossary/term-search")
  .get(
    middleware.validateZod(BookValidators.getGlossaryTermSearchSchema),
    booksAPI.getGlossaryTermSearch
  );

router
  .route("/commons/project/:projectID/toc")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectValidators.getWithProjectIDParamSchema),
    projectsAPI.getProjectToc
  );



router
  .route("/commons/book/:bookID/licensereport")
  .get(
    middleware.validateZod(BookValidators.getWithBookIDParamSchema),
    booksAPI.getLicenseReport
  );

router
  .route("/commons/book/:bookID/pages-details")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.getWithBookIDParamSchema),
    booksAPI.getBookPagesDetails
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.bulkUpdatePageTagsSchema),
    booksAPI.bulkUpdatePageTags
  );

router
  .route("/commons/book/:bookID/page-tags")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.bulkUpdatePageTagsSchema),
    booksAPI.bulkUpdatePageTags
  );


router
  .route("/commons/book/:bookID/peerreviews")
  .get(
    middleware.validateZod(BookValidators.getWithBookIDParamSchema),
    booksAPI.getBookPeerReviews
  );

router
  .route("/commons/pages/:pageID")
  .get(
    middleware.validateZod(
      BookValidators.getWithPageIDParamAndCoverPageIDSchema
    ),
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    booksAPI.getPageDetail
  )
  .patch(
    middleware.validateZod(BookValidators.updatePageDetailsSchema),
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    booksAPI.updatePageDetails
  );

router.route("/commons/filters").get(booksAPI.getCatalogFilterOptions);

router
  .route("/commons/catalogs/addresource")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(BookValidators.getWithBookIDBodySchema),
    booksAPI.addBookToCustomCatalog
  );

router
  .route("/commons/catalogs/removeresource")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(BookValidators.getWithBookIDBodySchema),
    booksAPI.removeBookFromCustomCatalog
  );

router
  .route("/commons/catalogs/exclude-auto-match")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(BookValidators.getWithBookIDBodySchema),
    booksAPI.excludeBookFromAutoMatch
  );

/* Homework */
router.route("/commons/homework/all").get(homeworkAPI.getAllHomework);

router.route("/commons/homework/adapt").get(homeworkAPI.getADAPTCatalog);

router
  .route("/commons/homework/sync")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    homeworkAPI.syncHomework
  );

router
  .route("/commons/homework/sync/automated")
  .put(middleware.checkLibreAPIKey, homeworkAPI.runAutomatedHomeworkSync);

/* Coauthor */
router
  .route("/co-author/books/:bookID/ai-metadata-batch")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.batchGenerateAIMetadataSchema),
    coAuthorAPI.batchGenerateAIMetadata
  );

router
  .route("/co-author/books/:bookID/update-metadata-batch")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(BookValidators.batchUpdateBookMetadataSchema),
    coAuthorAPI.batchUpdateBookMetadata
  );

router
  .route("/co-author/pages/:pageID/ai-summary")
  .get(
    middleware.validateZod(
      BookValidators.getWithPageIDParamAndCoverPageIDSchema
    ),
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    coAuthorAPI.getPageAISummary
  );

router
  .route("/co-author/pages/:pageID/ai-tags")
  .get(
    middleware.validateZod(
      BookValidators.getWithPageIDParamAndCoverPageIDSchema
    ),
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    coAuthorAPI.getPageAITags
  );

router
  .route("/co-author/pages/:pageID/ai-alt-text")
  .post(
    middleware.validateZod(
      BookValidators.GeneratePageImagesAltTextSchema
    ),
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    coAuthorAPI.generatePageImagesAltText
  );

/* Search */
router
  .route("/search/autocomplete")
  .get(
    middleware.validateZod(SearchValidators.autocompleteSchema),
    searchAPI.getAutocompleteResults
  );
router
  .route("/search/assets")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.validateZod(SearchValidators.assetSearchSchema),
    searchAPI.assetsSearch
  );
router
  .route("/search/books-v2")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.validateZod(SearchValidators.bookSearchSchema),
    searchAPI.bookSearchV2
  );
router
  .route("/search/homework")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.validateZod(SearchValidators.homeworkSearchSchema),
    searchAPI.homeworkSearch
  );
router
  .route("/search/minirepos")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.validateZod(SearchValidators.miniReposSearchSchema),
    searchAPI.miniReposSearch
  );
router
  .route("/search/projects-v2")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.validateZod(SearchValidators.projectSearchV2Schema),
    searchAPI.projectSearchV2
  );
router
  .route("/search/users")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.validateZod(SearchValidators.userSearchSchema),
    searchAPI.usersSearch
  );
router
  .route("/search/authors")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.validateZod(SearchValidators.authorsSearchSchema),
    searchAPI.authorsSearch
  );
router
  .route("/search/suggestions")
  .get(
    middleware.validateZod(SearchValidators.searchSuggestionsSchema),
    searchAPI.getSearchSuggestions
  );
router
  .route("/search/record")
  .post(
    middleware.validateZod(SearchValidators.recordSearchSchema),
    searchAPI.recordSearch
  );
router.route("/search/asset-filters").get(searchAPI.getAssetFilterOptions);
router.route("/search/author-filters").get(searchAPI.getAuthorFilterOptions);
router.route("/search/project-filters").get(searchAPI.getProjectFilterOptions);

/* Users */
router
  .route("/user/basicinfo")
  .get(authAPI.verifyRequest, usersAPI.getBasicUserInfo);

router
  .route("/user/accountinfo")
  .get(authAPI.verifyRequest, usersAPI.getBasicAccountInfo);

router
  .route("/user/admininfo")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    usersAPI.validate("getUserInfoAdmin"),
    middleware.checkValidationErrors,
    usersAPI.getUserInfoAdmin
  );

router
  .route("/user/authorizedapps")
  .get(authAPI.verifyRequest, usersAPI.getAuthorizedApplications);

router
  .route("/user/authorizedapps/:clientID")
  .delete(
    authAPI.verifyRequest,
    usersAPI.validate("removeAuthorizedApplication"),
    middleware.checkValidationErrors,
    usersAPI.removeUserAuthorizedApplication
  );

router
  .route("/user/:uuid/central-id")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    usersAPI.validate("getCentralID"),
    middleware.checkValidationErrors,
    usersAPI.getCentralID
  )

router
  .route("/user/from-central-id/:centralID")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    usersAPI.validate("getUserFromCentralID"),
    middleware.checkValidationErrors,
    usersAPI.getUserFromCentralID
  );

router
  .route("/user/roles")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    usersAPI.validate("getUserRoles"),
    middleware.checkValidationErrors,
    usersAPI.getUserRoles
  );

router
  .route("/user/role/update")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"), // Only superadmins can update roles
    usersAPI.validate("updateUserRole"),
    middleware.checkValidationErrors,
    usersAPI.updateUserRole
  );

router
  .route("/user/role/delete")
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"), // Only superadmins can delete roles
    usersAPI.validate("deleteUserRole"),
    middleware.checkValidationErrors,
    usersAPI.deleteUserRole
  );

router
  .route("/user/instructorprofile")
  .get(authAPI.verifyRequest, usersAPI.getInstructorProfile)
  .put(
    authAPI.verifyRequest,
    usersAPI.validate("updateInstructorProfile"),
    middleware.checkValidationErrors,
    usersAPI.updateUserInstructorProfile
  );

router
  .route("/user/projects")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    projectsAPI.validate("getUserProjectsAdmin"),
    middleware.checkValidationErrors,
    projectsAPI.getUserProjectsAdmin
  );

// A user's H5P activities, owned or collaborating, for the LibreOne user page.
router
  .route("/user/activities")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "support"),
    middleware.validateZod(activityValidators.getUserActivitiesAdminSchema),
    activitiesAPI.getUserActivitiesAdmin
  );

router
  .route("/user/projects/pinned")
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(UserValidators.UpdateUserPinnedProjectsSchema),
    usersAPI.updateUserPinnedProjects
  )

// Per-user UX record-keeping (dismissible banners, welcome dialogs, tours).
// Current-user only, no role check — verifyRequest alone.
router
  .route("/user/ux-acknowledgments")
  .get(
    authAPI.verifyRequest,
    middleware.validateZod(UserValidators.GetUserUXAcknowledgmentsSchema),
    uxAcknowledgmentsAPI.getUserUXAcknowledgments
  );

router
  .route("/user/ux-acknowledgments/:key")
  .post(
    authAPI.verifyRequest,
    middleware.validateZod(UserValidators.RecordUserUXAcknowledgmentSchema),
    uxAcknowledgmentsAPI.recordUserUXAcknowledgment
  )
  .delete(
    authAPI.verifyRequest,
    middleware.validateZod(UserValidators.DeleteUserUXAcknowledgmentSchema),
    uxAcknowledgmentsAPI.deleteUserUXAcknowledgment
  );

router
  .route("/users")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    middleware.validateZod(UserValidators.GetUsersSchema),
    usersAPI.getUsersList
  );

router
  .route("/users/basic")
  .get(authAPI.verifyRequest, usersAPI.getBasicUsersList);

/* Announcements */
router
  .route("/announcement")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    announcementAPI.validate("postAnnouncement"),
    middleware.checkValidationErrors,
    announcementAPI.postAnnouncement
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    announcementAPI.validate("deleteAnnouncement"),
    middleware.checkValidationErrors,
    announcementAPI.deleteAnnouncement
  );

router
  .route("/announcements/all")
  .get(authAPI.verifyRequest, announcementAPI.getAllAnnouncements);

router
  .route("/announcements/recent")
  .get(authAPI.verifyRequest, announcementAPI.getRecentAnnouncement);

router
  .route("/announcements/support")
  .get(announcementAPI.getSupportAnnouncement);

router
  .route("/announcements/system")
  .get(announcementAPI.getSystemAnnouncement);

/* What's New in Conductor */
// The active-entry read is open to any authenticated user. Authoring is
// restricted to the `developer` role in the LibreTexts org: this is a release
// note, not a general-purpose "show a popup to everyone" tool, so holding
// superadmin is deliberately NOT enough. The third argument below is the
// `explicit` flag -- it suppresses the superadmin/campusadmin overrides baked
// into checkHasRoleMiddleware. Removing it silently reopens authoring to every
// superadmin, so do not "simplify" it away.
router
  .route("/whats-new/active")
  .get(authAPI.verifyRequest, whatsNewAPI.getActiveWhatsNew);

router
  .route("/whats-new")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "developer", true),
    middleware.validateZod(WhatsNewValidators.GetWhatsNewEntriesValidator),
    whatsNewAPI.getWhatsNewEntries
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "developer", true),
    middleware.validateZod(WhatsNewValidators.CreateWhatsNewEntryValidator),
    whatsNewAPI.createWhatsNewEntry
  );

router
  .route("/whats-new/:id")
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "developer", true),
    middleware.validateZod(WhatsNewValidators.UpdateWhatsNewEntryValidator),
    whatsNewAPI.updateWhatsNewEntry
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "developer", true),
    middleware.validateZod(WhatsNewValidators.DeleteWhatsNewEntryValidator),
    whatsNewAPI.deleteWhatsNewEntry
  );

/* Alerts */
router
  .route("/alert")
  .get(
    authAPI.verifyRequest,
    alertsAPI.validate("getAlert"),
    middleware.checkValidationErrors,
    alertsAPI.getAlert
  )
  .post(
    authAPI.verifyRequest,
    alertsAPI.validate("createAlert"),
    middleware.checkValidationErrors,
    alertsAPI.createAlert
  )
  .delete(
    authAPI.verifyRequest,
    alertsAPI.validate("deleteAlert"),
    middleware.checkValidationErrors,
    alertsAPI.deleteAlert
  );

router
  .route("/alerts")
  .get(
    authAPI.verifyRequest,
    alertsAPI.validate("getUserAlerts"),
    middleware.checkValidationErrors,
    alertsAPI.getUserAlerts
  );

router
  .route("/alerts/processdaily")
  .put(middleware.checkLibreAPIKey, alertsAPI.processDailyAlerts);

// Analytics
router
  .route("/analytics/accessrequest/:requestID")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    analyticsAPI.validate("completeAnalyticsAccessRequest"),
    middleware.checkValidationErrors,
    analyticsAPI.completeAnalyticsAccessRequest
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    analyticsAPI.validate("deleteAnalyticsAccessRequest"),
    middleware.checkValidationErrors,
    analyticsAPI.deleteAnalyticsAccessRequest
  );

router
  .route("/analytics/accessrequests")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    analyticsAPI.getAnalyticsAccessRequests
  );

router
  .route("/analytics/courses")
  .get(authAPI.verifyRequest, analyticsAPI.getUserAnalyticsCourses)
  .post(
    authAPI.verifyRequest,
    analyticsAPI.validate("createAnalyticsCourse"),
    middleware.checkValidationErrors,
    analyticsAPI.createAnalyticsCourse
  );

router
  .route("/analytics/courses/:courseID")
  .get(
    authAPI.verifyRequest,
    analyticsAPI.validate("getAnalyticsCourse"),
    middleware.checkValidationErrors,
    analyticsAPI.getAnalyticsCourse
  )
  .put(
    authAPI.verifyRequest,
    analyticsAPI.validate("updateAnalyticsCourse"),
    middleware.checkValidationErrors,
    analyticsAPI.updateAnalyticsCourse
  )
  .delete(
    authAPI.verifyRequest,
    analyticsAPI.validate("deleteAnalyticsCourse"),
    middleware.checkValidationErrors,
    analyticsAPI.deleteAnalyticsCourse
  );

router
  .route("/analytics/courses/:courseID/invites")
  .get(
    authAPI.verifyRequest,
    analyticsAPI.validate("getAnalyticsCourseInvites"),
    middleware.checkValidationErrors,
    analyticsAPI.getAnalyticsCourseInvites
  )
  .post(
    authAPI.verifyRequest,
    analyticsAPI.validate("createAnalyticsInvite"),
    middleware.checkValidationErrors,
    analyticsAPI.createAnalyticsInvite
  );

router
  .route("/analytics/courses/:courseID/members")
  .get(
    authAPI.verifyRequest,
    analyticsAPI.validate("getAnalyticsCourseMembers"),
    middleware.checkValidationErrors,
    analyticsAPI.getAnalyticsCourseMembers
  );

router
  .route("/analytics/courses/:courseID/members/:uuid")
  .put(
    authAPI.verifyRequest,
    analyticsAPI.validate("updateAnalyticsCourseMemberAccess"),
    middleware.checkValidationErrors,
    analyticsAPI.updateAnalyticsCourseMemberAccess
  )
  .delete(
    authAPI.verifyRequest,
    analyticsAPI.validate("removeAnalyticsCourseMember"),
    middleware.checkValidationErrors,
    analyticsAPI.removeAnalyticsCourseMember
  );

router
  .route("/analytics/courses/:courseID/roster")
  .get(
    authAPI.verifyRequest,
    analyticsAPI.validate("getAnalyticsCourseRoster"),
    middleware.checkValidationErrors,
    analyticsAPI.getAnalyticsCourseRoster
  )
  .put(
    authAPI.verifyRequest,
    analyticsAPI.validate("updateAnalyticsCourseRoster"),
    middleware.checkValidationErrors,
    analyticsAPI.updateAnalyticsCourseRoster
  );

router
  .route("/analytics/invites")
  .get(authAPI.verifyRequest, analyticsAPI.getUserAnalyticsInvites);

router
  .route("/analytics/invites/:inviteID")
  .put(
    authAPI.verifyRequest,
    analyticsAPI.validate("acceptAnalyticsInvite"),
    middleware.checkValidationErrors,
    analyticsAPI.acceptAnalyticsInvite
  )
  .delete(
    authAPI.verifyRequest,
    analyticsAPI.validate("deleteAnalyticsInvite"),
    middleware.checkValidationErrors,
    analyticsAPI.deleteAnalyticsInvite
  );

router
  .route("/analytics/learning/init")
  .get(
    analyticsAPI.validate("startLearningAnalyticsFlow"),
    middleware.checkValidationErrors,
    analyticsAPI.startLearningAnalyticsFlow
  );

/* Peer Review */
router
  .route("/peerreview")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    peerReviewAPI.validate("getPeerReview"),
    middleware.checkValidationErrors,
    peerReviewAPI.getPeerReview
  )
  .post(
    authAPI.optionalVerifyRequest,
    peerReviewAPI.validate("createPeerReview"),
    middleware.checkValidationErrors,
    peerReviewAPI.createPeerReview
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    peerReviewAPI.validate("deletePeerReview"),
    middleware.checkValidationErrors,
    peerReviewAPI.deletePeerReview
  );

router
  .route("/peerreview/access")
  .get(
    authAPI.optionalVerifyRequest,
    peerReviewAPI.validate("getProjectPeerReviewAccess"),
    middleware.checkValidationErrors,
    peerReviewAPI.getProjectPeerReviewAccess
  );

router
  .route("/peerreview/invite")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    peerReviewAPI.validate("sendPeerReviewInvite"),
    middleware.checkValidationErrors,
    peerReviewAPI.sendPeerReviewInvite
  );

router
  .route("/peerreview/projectrubric")
  .get(
    peerReviewAPI.validate("getProjectPeerReviewRubric"),
    middleware.checkValidationErrors,
    peerReviewAPI.getProjectPeerReviewRubric
  );

router
  .route("/peerreview/rubric")
  .get(
    authAPI.optionalVerifyRequest,
    peerReviewAPI.validate("getPeerReviewRubric"),
    middleware.checkValidationErrors,
    peerReviewAPI.getPeerReviewRubric
  )
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware(process.env.ORG_ID, "campusadmin"),
    peerReviewAPI.validate("updatePeerReviewRubric"),
    middleware.checkValidationErrors,
    peerReviewAPI.updatePeerReviewRubric
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    peerReviewAPI.validate("deletePeerReviewRubric"),
    middleware.checkValidationErrors,
    peerReviewAPI.deletePeerReviewRubric
  );

router
  .route("/peerreview/rubric/orgdefault")
  .get(authAPI.verifyRequest, peerReviewAPI.checkOrgDefaultRubric);

router.route("/peerreview/rubrics").get(peerReviewAPI.getAllPeerReviewRubrics);

router
  .route("/peerreviews")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    peerReviewAPI.validate("getProjectPeerReviews"),
    middleware.checkValidationErrors,
    peerReviewAPI.getProjectPeerReviews
  );

/* Projects */
router
  .route("/projects/all")
  .get(
    authAPI.verifyRequest,
    middleware.validateZod(ProjectValidators.userProjectListSchema),
    projectsAPI.getUserProjects
  );

router
  .route("/projects/flagged")
  .get(authAPI.verifyRequest, projectsAPI.getUserFlaggedProjects);

router
  .route("/projects/pinned")
  .get(
    authAPI.verifyRequest,
    middleware.validateZod(ProjectValidators.userProjectListSchema),
    projectsAPI.getUserPinnedProjects
  );

router
  .route("/projects/recent")
  .get(
    authAPI.verifyRequest,
    middleware.validateZod(ProjectValidators.userProjectListSchema),
    projectsAPI.getRecentProjects
  );

router
  .route("/projects/available")
  .get(authAPI.verifyRequest, projectsAPI.getAvailableProjects);

router
  .route("/projects/completed")
  .get(authAPI.verifyRequest, projectsAPI.getCompletedProjects);

router
  .route("/projects/public")
  .get(
    middleware.validateZod(ProjectValidators.getPublicProjectsSchema),
    projectsAPI.getPublicProjects
  );

router
  .route("/projects/tags/org")
  .get(authAPI.verifyRequest, projectsAPI.getOrgTags);

router
  .route("/projects/files/public")
  .get(
    middleware.validateZod(ProjectFileValidators.getPublicProjectFilesSchema),
    projectfilesAPI.getPublicProjectFiles
  );

router
  .route("/project/flag")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("flagProject"),
    middleware.checkValidationErrors,
    projectsAPI.flagProject
  );

router
  .route("/project/flag/clear")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("clearProjectFlag"),
    middleware.checkValidationErrors,
    projectsAPI.clearProjectFlag
  );

router
  .route("/project/:projectID/team")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectValidators.getProjectTeamSchema),
    projectsAPI.getProjectTeam
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("addMemberToProject"),
    middleware.checkValidationErrors,
    projectsAPI.addMemberToProject
  );

router
  .route("/project/:projectID/team/addable")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectValidators.GetAddableTeamMembersSchema),
    projectsAPI.getAddableMembers
  );

router
  .route("/project/:projectID/team/library-access")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectValidators.CheckTeamLibraryAccessSchema),
    projectsAPI.checkTeamLibraryAccess
  );

router.route("/project/:projectID/team/re-sync").put(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ProjectValidators.ReSyncProjectTeamBookAccessSchema),
  projectsAPI.reSyncProjectTeamBookAccess
)

router
  .route("/project/:projectID/team/:uuid/role")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("changeMemberRole"),
    middleware.checkValidationErrors,
    projectsAPI.changeMemberRole
  );

router
  .route("/project/:projectID/team/:uuid")
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("removeMemberFromProject"),
    middleware.checkValidationErrors,
    projectsAPI.removeMemberFromProject
  );

router
  .route("/project/threads")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    msgAPI.validate("getProjectThreads"),
    middleware.checkValidationErrors,
    msgAPI.getProjectThreads
  );

router
  .route("/project/thread")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    msgAPI.validate("createDiscussionThread"),
    middleware.checkValidationErrors,
    msgAPI.createDiscussionThread
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    msgAPI.validate("deleteDiscussionThread"),
    middleware.checkValidationErrors,
    msgAPI.deleteDiscussionThread
  );

router
  .route("/project/thread/messages")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    msgAPI.validate("getThreadMessages"),
    middleware.checkValidationErrors,
    msgAPI.getThreadMessages
  );

router
  .route("/project/thread/:threadID/message")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    msgAPI.validate("createThreadMessage"),
    middleware.checkValidationErrors,
    msgAPI.createThreadMessage
  );

router
  .route("/project/thread/message")
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    msgAPI.validate("deleteMessage"),
    middleware.checkValidationErrors,
    msgAPI.deleteMessage
  );

router
  .route("/project/tasks")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    tasksAPI.validate("getProjectTasks"),
    middleware.checkValidationErrors,
    tasksAPI.getProjectTasks
  );

router
  .route("/user/tasks")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    tasksAPI.validate("getUserTasks"),
    middleware.checkValidationErrors,
    tasksAPI.getUserTasks
  );

router
  .route("/project/task")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    tasksAPI.validate("getTask"),
    middleware.checkValidationErrors,
    tasksAPI.getTask
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    tasksAPI.validate("createTask"),
    middleware.checkValidationErrors,
    tasksAPI.createTask
  )
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    tasksAPI.validate("updateTask"),
    middleware.checkValidationErrors,
    tasksAPI.updateTask
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    tasksAPI.validate("deleteTask"),
    middleware.checkValidationErrors,
    tasksAPI.deleteTask
  );

router
  .route("/project/task/batchadd")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    tasksAPI.validate("batchCreateTask"),
    middleware.checkValidationErrors,
    tasksAPI.batchCreateTask
  );

router
  .route("/project/task/assignees/add")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    tasksAPI.validate("addTaskAssignee"),
    middleware.checkValidationErrors,
    tasksAPI.addTaskAssignee
  );

router
  .route("/project/task/assignees/add-all")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    tasksAPI.validate("assignAllToTask"),
    middleware.checkValidationErrors,
    tasksAPI.assignAllMembersToTask
  );

router
  .route("/project/task/assignees/remove")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    tasksAPI.validate("removeTaskAssignee"),
    middleware.checkValidationErrors,
    tasksAPI.removeTaskAssignee
  );

router
  .route("/project/task/messages")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    msgAPI.validate("getTaskMessages"),
    middleware.checkValidationErrors,
    msgAPI.getTaskMessages
  );

router
  .route("/project/task/:taskID/message")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    msgAPI.validate("createTaskMessage"),
    middleware.checkValidationErrors,
    msgAPI.createTaskMessage
  );

router
  .route("/project/task/message")
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    msgAPI.validate("deleteMessage"),
    middleware.checkValidationErrors,
    msgAPI.deleteMessage
  );

router
  .route("/project/publishing")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("requestProjectPublishing"),
    middleware.checkValidationErrors,
    projectsAPI.requestProjectPublishing
  );

router
  .route("/project/accessibility/importsections")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("importA11YSectionsFromTOC"),
    middleware.checkValidationErrors,
    projectsAPI.importA11YSectionsFromTOC
  );

router
  .route("/project/accessibility/sections")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("getA11YReviewSections"),
    middleware.checkValidationErrors,
    projectsAPI.getA11YReviewSections
  );

router
  .route("/project/accessibility/section")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("createA11YReviewSection"),
    middleware.checkValidationErrors,
    projectsAPI.createA11YReviewSection
  );

router
  .route("/project/accessibility/section/item")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("updateA11YReviewSectionItem"),
    middleware.checkValidationErrors,
    projectsAPI.updateA11YReviewSectionItem
  );

router
  .route("/project/:projectID/thumbnail")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("uploadProjectThumbnail"),
    middleware.checkValidationErrors,
    projectsAPI.thumbnailUploadHandler,
    projectsAPI.uploadProjectThumbnail
  );

router
  .route("/project/find-by-book/:bookID")
  .get(
    middleware.validateZod(ProjectValidators.findByBookSchema),
    projectsAPI.findByBook
  );

router.route("/project/text").patch(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  validateUpdateProjectText(),
  middleware.checkValidationErrors,
  keepValidatedProjectText,
  projectsAPI.updateProject
);

router
  .route("/project/:projectID?")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.validateZod(ProjectValidators.getProjectSchema),
    projectsAPI.getProject
  )
  .post(
    authAPI.verifyRequest,
    validateCreateProject(),
    middleware.checkValidationErrors,
    projectsAPI.createProject
  )
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("updateProject"),
    middleware.checkValidationErrors,
    projectsAPI.updateProject
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("deleteProject"),
    middleware.checkValidationErrors,
    projectsAPI.deleteProject
  );

router
  .route("/project/:projectID/batch-update-jobs")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("getProjectBatchUpdateJobs"),
    middleware.checkValidationErrors,
    projectsAPI.getProjectBatchUpdateJobs
  );

router
  .route("/project/:projectID/files/bulk")
  .get(
    authAPI.optionalVerifyRequest,
    authAPI.optionalGetUserAttributes,
    middleware.validateZod(
      ProjectFileValidators.bulkDownloadProjectFilesSchema
    ),
    projectfilesAPI.bulkDownloadProjectFiles
  )
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectFileValidators.bulkUpdateProjectFilesSchema),
    projectfilesAPI.bulkUpdateProjectFiles
  )

router
  .route("/project/:projectID/files/bulk/metadata")
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(
      ProjectFileValidators.bulkUpdateProjectFileMetadataSchema
    ),
    projectfilesAPI.bulkUpdateProjectFileMetadata
  );

router
  .route("/project/:projectID/files/:fileID/access")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectFileValidators.updateProjectFileAccessSchema),
    projectfilesAPI.updateProjectFileAccess
  );

router
  .route("/project/:projectID/files/:fileID/download")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.validateZod(
      ProjectFileValidators.getProjectFileDownloadURLSchema
    ),
    projectfilesAPI.getProjectFileDownloadURL
  );

router
  .route("/project/:projectID/files/:fileID/permanent")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(
      ProjectFileValidators.getProjectFileSchema
    ),
    projectfilesAPI.getPermanentLink
  );

router
  .route("/project/:projectID/files/:fileID/redirect")
  .get(
    middleware.validateZod(
      ProjectFileValidators.getProjectFileSchema
    ),
    projectfilesAPI.redirectPermanentLink
  );

router
  .route("/project/:projectID/files/:fileID/move")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectFileValidators.moveProjectFileSchema),
    projectfilesAPI.moveProjectFile
  );

router
  .route("/project/:projectID/files/content/:folderID?")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.validateZod(
      ProjectFileValidators.getProjectFolderContentsSchema
    ),
    projectfilesAPI.getProjectFolderContents
  );

router
  .route("/project/:projectID/files/stream-upload-url")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(
      ProjectFileValidators.createProjectFileStreamUploadURLSchema
    ),
    projectfilesAPI.createProjectFileStreamUploadURL
  );

router
  .route("/project/:projectID/files/folder")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectFileValidators.addProjectFileFolderSchema),
    projectfilesAPI.addProjectFileFolder
  );

router
  .route("/project/:projectID/files/:fileID?")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectFileValidators.addProjectFileSchema),
    projectfilesAPI.fileUploadHandler,
    projectfilesAPI.addProjectFile
  )
  .get(
    authAPI.optionalVerifyRequest,
    authAPI.optionalGetUserAttributes,
    middleware.validateZod(ProjectFileValidators.getProjectFileSchema),
    projectfilesAPI.getProjectFile
  )
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectFileValidators.updateProjectFileSchema),
    projectfilesAPI.fileUploadHandler,
    projectfilesAPI.updateProjectFile
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(ProjectFileValidators.removeProjectFileSchema),
    projectfilesAPI.removeProjectFile
  );

router
  .route("/project/:projectID/files/:fileID/captions")
  .get(
    middleware.validateZod(ProjectFileValidators.getProjectFileCaptionsSchema),
    projectfilesAPI.getProjectFileCaptions // GET is public endpoint
  )
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    // middleware.validateZod(ProjectFileValidators.updateProjectFileCaptionsSchema), TODO: figure out why zfd is not reading form data
    projectfilesAPI.fileUploadHandler,
    projectfilesAPI.updateProjectFileCaptions
  );

router
  .route("/project/:projectID/files/:fileID/embed")
  .get(
    middleware.validateZod(ProjectFileValidators.getProjectFileEmbedHTMLSchema),
    projectfilesAPI.getProjectFileEmbedHTML
  );

router
  .route("/project/:projectID/book/readerresources")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("getProjectBookReaderResources"), // this is plural
    middleware.checkValidationErrors,
    projectsAPI.getProjectBookReaderResources
  )
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    projectsAPI.validate("updateProjectBookReaderResources"),
    middleware.checkValidationErrors,
    projectsAPI.updateProjectBookReaderResources
    // No DELETE ENDPOINT - Reader Resources are only PUT with the new data, even if empty
  );

router.route('/project/:projectID/book/traffic-analytics/aggregated-metrics-by-page').get(
  authAPI.optionalVerifyRequest,
  authAPI.optionalGetUserAttributes,
  middleware.validateZod(ProjectValidators.getTrafficAnalyticsDataBaseSchema),
  catchInternal((req, res) => projectsAPI.getTrafficAnalyticsData(req, res, 'getAggregatedMetricsByPage')),
);

router.route('/project/:projectID/book/traffic-analytics/page-views').get(
  authAPI.optionalVerifyRequest,
  authAPI.optionalGetUserAttributes,
  middleware.validateZod(ProjectValidators.getTrafficAnalyticsDataBaseSchema),
  catchInternal((req, res) => projectsAPI.getTrafficAnalyticsData(req, res, 'getPageViews')),
);

router.route('/project/:projectID/book/traffic-analytics/unique-visitors').get(
  authAPI.optionalVerifyRequest,
  authAPI.optionalGetUserAttributes,
  middleware.validateZod(ProjectValidators.getTrafficAnalyticsDataBaseSchema),
  catchInternal((req, res) => projectsAPI.getTrafficAnalyticsData(req, res, 'getUniqueVisitors')),
);

router.route('/project/:projectID/book/traffic-analytics/visitor-countries').get(
  authAPI.optionalVerifyRequest,
  authAPI.optionalGetUserAttributes,
  middleware.validateZod(ProjectValidators.getTrafficAnalyticsDataBaseSchema),
  catchInternal((req, res) => projectsAPI.getTrafficAnalyticsData(req, res, 'getVisitorCountries')),
);

router.route("/orgevents").get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  orgEventsAPI.getOrgEvents // this is plural
);

router
  .route("/orgevents/:eventID?")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.getOrgEvent
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.validate("createOrgEvent"),
    middleware.checkValidationErrors,
    orgEventsAPI.createOrgEvent
  )
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.validate("updateOrgEvent"),
    middleware.checkValidationErrors,
    orgEventsAPI.updateOrgEvent
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.validate("cancelOrgEvent"),
    middleware.checkValidationErrors,
    orgEventsAPI.cancelOrgEvent
  );

router
  .route("/orgevents/:eventID/participants")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.getOrgEventParticipants
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.validate("unregisterParticipants"),
    middleware.checkValidationErrors,
    orgEventsAPI.unregisterParticipants
  );

router
  .route("/orgevents/:eventID/participants/download")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.downloadParticipantData
  );

router
  .route("/orgevents/:eventID/register")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.validate("submitRegistration"),
    middleware.checkValidationErrors,
    orgEventsAPI.submitRegistration
  );

router
  .route("/orgevents/:eventID/feewaivers")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.checkValidationErrors,
    orgEventsAPI.getOrgEventFeeWaivers
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.validate("createFeeWaiver"),
    middleware.checkValidationErrors,
    orgEventsAPI.createFeeWaiver
  );

router
  .route("/orgevents/:eventID/feewaivers/:feeWaiverCode")
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.validate("updateFeeWaiver"),
    middleware.checkValidationErrors,
    orgEventsAPI.updateFeeWaiver
  );

router
  .route("/orgevents/:eventID/configure-sync/:projectID")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    orgEventsAPI.validate("configureAutoSync"),
    middleware.checkValidationErrors,
    orgEventsAPI.configureAutoSync
  );

router
  .route("/apiclients/:clientID")
  .get(
    authAPI.verifyRequest,
    apiClientsAPI.validate("getAPIClient"),
    middleware.checkValidationErrors,
    apiClientsAPI.getAPIClient
  );

router
  .route("/c-ids")
  .get(
    CIDDescriptorsAPI.validate("getCIDDescriptors"),
    middleware.checkValidationErrors,
    CIDDescriptorsAPI.getCIDDescriptors
  );

router
  .route("/c-ids/sync/automated")
  .put(
    middleware.checkLibreAPIKey,
    CIDDescriptorsAPI.runAutomatedSyncCIDDescriptors
  );

router
  .route("/payments/webhook")
  .post(
    express.raw({ type: "application/json" }),
    paymentsAPI.processStripeWebhookEvent
  );

router
  .route("/central-identity/webhooks/new-user")
  .post(
    express.raw({ type: "application/json" }),
    middleware.authLibreOneRequest,
    middleware.validateZod(centralIdentityValidators.NewUserWebhookValidator),
    centralIdentityAPI.processNewUserWebhookEvent
  );

router
  .route("/central-identity/webhooks/user-library-access")
  .post(
    express.raw({ type: "application/json" }),
    middleware.authLibreOneRequest,
    middleware.validateZod(
      centralIdentityValidators.LibraryAccessWebhookValidator
    ),
    centralIdentityAPI.processLibraryAccessWebhookEvent
  );

router
  .route("/central-identity/webhooks/verify-status")
  .post(
    express.raw({ type: "application/json" }),
    middleware.authLibreOneRequest,
    middleware.validateZod(
      centralIdentityValidators.VerificationStatusUpdateWebhookValidator
    ),
    centralIdentityAPI.processVerificationStatusUpdateWebook
  );

router
  .route("/central-identity/webhooks/lifecycle/user")
  .post(
    express.raw({ type: "application/json" }),
    middleware.authLibreOneLifecycleWebhook,
    middleware.validateZod(centralIdentityValidators.LifecycleEventWebhookValidator),
    centralIdentityAPI.processUserLifecycleEventWebhook
  );

router
  .route("/kb/search")
  .get(
    authAPI.optionalVerifyRequest,
    authAPI.optionalGetUserAttributes,
    middleware.validateZod(kbValidators.SearchKBValidator),
    kbAPI.searchKB
  );

router.route("/kb/tree").get(authAPI.optionalVerifyRequest, kbAPI.getKBTree);

router.route("/kb/doc-links").get(kbAPI.getKBDocLinks);

router
  .route("/kb/page")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "kbeditor"),
    middleware.validateZod(kbValidators.CreateKBPageValidator),
    kbAPI.createKBPage
  );

router
  .route("/kb/page/slug/:slug")
  .get(
    authAPI.optionalVerifyRequest,
    authAPI.optionalGetUserAttributes,
    middleware.validateZod(kbValidators.GetKBPageValidator),
    kbAPI.getKBPage
  );

router
  .route("/kb/page/slug/:slug/embeddings")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(kbValidators.GetKBPageValidator),
    kbAPI.generateKBPageEmbeddings
  );

router
  .route("/kb/page/:uuid")
  .get(
    authAPI.optionalVerifyRequest,
    authAPI.optionalGetUserAttributes,
    middleware.validateZod(kbValidators.GetKBPageValidator),
    kbAPI.getKBPage
  )
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "kbeditor"),
    middleware.validateZod(kbValidators.UpdateKBPageValidator),
    kbAPI.updateKBPage
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "kbeditor"),
    middleware.validateZod(kbValidators.DeleteKBPageValidator),
    kbAPI.deleteKBPage
  );

router
  .route("/kb/page/:uuid/subpages")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "kbeditor"),
    middleware.validateZod(kbValidators.GetKBPageSubpagesValidator),
    kbAPI.getKBPageSubpages
  );

router
  .route("/kb/page/:uuid/files")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(kbValidators.AddKbImageValidator),
    kbAPI.imageUploadHandler,
    kbAPI.addKBImage
  );

router
  .route("/kb/featured")
  .get(
    authAPI.optionalVerifyRequest,
    authAPI.optionalGetUserAttributes,
    kbAPI.getKBFeaturedContent
  );

router
  .route("/kb/featured/page")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "kbeditor"),
    middleware.validateZod(kbValidators.CreateKBFeaturedPageValidator),
    kbAPI.createKBFeaturedPage
  );

router
  .route("/kb/featured/page/:uuid")
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "kbeditor"),
    middleware.validateZod(kbValidators.DeleteKBFeaturedPageValidator),
    kbAPI.deleteKBFeaturedPage
  );

router
  .route("/kb/featured/video")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "kbeditor"),
    middleware.validateZod(kbValidators.CreateKBFeaturedVideoValidator),
    kbAPI.createKBFeaturedVideo
  );

router
  .route("/kb/featured/video/:uuid")
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "kbeditor"),
    middleware.validateZod(kbValidators.DeleteKBFeaturedVideoValidator),
    kbAPI.deleteKBFeaturedVideo
  );

router
  .route("/kb/oembed")
  .get(
    middleware.validateZod(kbValidators.GetOEmbedValidator),
    kbAPI.getOEmbed
  );

router
  .route("/support-queues")
  .get(
    authAPI.optionalVerifyRequest,
    authAPI.optionalGetUserAttributes,
    middleware.validateZod(supportQueueValidators.getSupportQueuesSchema),
    supportQueuesAPI.getSupportQueues
  );

router
  .route("/support-queues/auto-assign-config")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["superadmin"]),
    supportQueuesAPI.getAutoAssignConfig
  );

router
  .route("/support-queues/:id/auto-assign-config")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["superadmin"]),
    middleware.validateZod(supportQueueValidators.updateAutoAssignConfigSchema),
    supportQueuesAPI.updateAutoAssignConfig
  );

router
  .route("/support-queues/:slug/metrics")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportQueueValidators.getMetricsSchema),
    supportQueuesAPI.getSupportQueueMetrics
  );

router
  .route("/support/ticket/open")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportValidators.GetOpenTicketsValidator),
    supportAPI.getOpenInProgressTickets
  );

router
  .route("/support/ticket/closed")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportValidators.GetClosedTicketsValidator),
    supportAPI.getClosedTickets
  );

router.route("/support/user/:uuid/tickets").get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(supportValidators.GetUserTicketsValidator),
  middleware.isSelfOrSupport,
  supportAPI.getUserTickets
);

router.route("/support/ticket/requestor-other-tickets").get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
  middleware.validateZod(supportValidators.GetRequestorOtherTicketsValidator),
  supportAPI.getRequestorOtherTickets
)


router
  .route("/support/ticket/filters")
  .get(
    authAPI.optionalVerifyRequest,
    authAPI.optionalGetUserAttributes,
    supportAPI.getTicketFilters
  );

router
  .route("/support/assignable-users")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    supportAPI.getAssignableUsers
  );

router
  .route("/support/ticket/bulk-update")
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportValidators.BulkUpdateTicketsValidator),
    supportAPI.bulkUpdateTickets
  );

router
  .route("/support/ticket/:uuid/assign")
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportValidators.AssignTicketValidator),
    middleware.restrictPrivacyTicket(false),
    supportAPI.assignTicket
  );

router
  .route("/support/ticket/:uuid/cc")
  .post(
    authAPI.optionalVerifyRequest,
    middleware.canAccessSupportTicket,
    middleware.validateZod(supportValidators.AddTicketCCValidator),
    middleware.restrictPrivacyTicket(true),
    supportAPI.addTicketCC
  )
  .delete(
    authAPI.optionalVerifyRequest,
    middleware.canAccessSupportTicket,
    middleware.validateZod(supportValidators.RemoveTicketCCValidator),
    middleware.restrictPrivacyTicket(true),
    supportAPI.removeTicketCC
  );

router
  .route("/support/ticket/:uuid/create-project-from-harvesting-request")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportValidators.TicketUUIDParams),
    middleware.restrictPrivacyTicket(false),
    supportAPI.createAndAttachProjectFromHarvestingRequest
  );

router
  .route("/support/ticket/:uuid/msg")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.canAccessSupportTicket,
    middleware.validateZod(supportValidators.GetTicketValidator),
    middleware.restrictPrivacyTicket(true),
    supportAPI.getGeneralMessages
  )
  .post(
    authAPI.optionalVerifyRequest,
    middleware.canAccessSupportTicket,
    middleware.validateZod(supportValidators.SendTicketMessageValidator),
    middleware.restrictPrivacyTicket(true),
    supportAPI.createGeneralMessage
  );

router
  .route("/support/ticket/:uuid/internal-msg")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportValidators.GetTicketValidator),
    middleware.restrictPrivacyTicket(false),
    supportAPI.getInternalMessages
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportValidators.SendTicketMessageValidator),
    middleware.restrictPrivacyTicket(false),
    supportAPI.createInternalMessage
  );

router
  .route("/support/ticket/:uuid/attachments")
  .post(
    authAPI.optionalVerifyRequest,
    middleware.canAccessSupportTicket,
    middleware.validateZod(supportValidators.AddTicketAttachementsValidator),
    middleware.restrictPrivacyTicket(true),
    supportAPI.ticketAttachmentUploadHandler,
    supportAPI.addTicketAttachments
  );

router
  .route("/support/ticket/:uuid/attachments/:attachmentUUID")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.canAccessSupportTicket,
    middleware.validateZod(supportValidators.GetTicketAttachmentValidator),
    middleware.restrictPrivacyTicket(true),
    supportAPI.getTicketAttachmentURL
  );

router
  .route("/support/ticket/:uuid/ai-answer")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportValidators.TicketUUIDParams),
    supportAPI.answerTicketWithAI
  );

router
  .route("/support/vector/sync-closed")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["superadmin"]),
    supportAPI.syncClosedTicketVectors
  );

router
  .route("/support/ticket/:uuid")
  .get(
    authAPI.optionalVerifyRequest,
    middleware.canAccessSupportTicket,
    middleware.validateZod(supportValidators.GetTicketValidator),
    middleware.restrictPrivacyTicket(true),
    supportAPI.getTicket
  )
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportValidators.UpdateTicketValidator),
    middleware.restrictPrivacyTicket(false),
    supportAPI.updateTicket
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "harvester"]),
    middleware.validateZod(supportValidators.DeleteTicketValidator),
    middleware.restrictPrivacyTicket(false),
    supportAPI.deleteTicket
  );

router
  .route("/support/ticket")
  .post(
    authAPI.optionalVerifyRequest,
    authAPI.optionalGetUserAttributes,
    middleware.validateZod(supportValidators.CreateTicketValidator),
    supportAPI.createTicket
  );

router
  .route("/support/init-autoclose")
  .post(
    middleware.checkEventBridgeAPIKey,
    supportAPI.findTicketsToInitAutoClose
  );

router
  .route("/support/run-autoclose")
  .post(middleware.checkEventBridgeAPIKey, supportAPI.autoCloseTickets);

router
  .route("/support/privacy/deadline-reminders")
  .post(middleware.checkEventBridgeAPIKey, supportAPI.sendPrivacyDeadlineReminders);

router
  .route("/support/privacy/retention-purge")
  .post(middleware.checkEventBridgeAPIKey, supportAPI.purgeExpiredPrivacyTickets);

router.route("/support/sync-with-search-index").post(
  middleware.checkLibreAPIKey,
  supportAPI.syncWithSearchIndex
)

router
  .route("/cloudflare/cleanup-orphaned-videos")
  .post(
    middleware.checkEventBridgeAPIKey,
    projectfilesAPI.cleanupOrphanedStreamVideos
  );

router
  .route("/project-invitations/:projectID")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(
      ProjectInvitationValidators.createProjectInvitationSchema
    ),
    projectInvitationsAPI.createProjectInvitation
  );

router
  .route("/project-invitations/:inviteID")
  .get(
    middleware.validateZod(
      ProjectInvitationValidators.getProjectInvitationSchema
    ),
    projectInvitationsAPI.getProjectInvitation
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(
      ProjectInvitationValidators.deleteProjectInvitationSchema
    ),
    projectInvitationsAPI.deleteProjectInvitation
  );

router
  .route("/project-invitations/project/:projectID")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(
      ProjectInvitationValidators.getAllProjectInvitationsSchema
    ),
    projectInvitationsAPI.getAllInvitationsForProject
  );

router
  .route("/project-invitation/:inviteID/accept")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(
      ProjectInvitationValidators.acceptProjectInvitationSchema
    ),
    projectInvitationsAPI.acceptProjectInvitation
  );

router
  .route("/project-invitations/:inviteID/update")
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(
      ProjectInvitationValidators.updateProjectInvitationSchema
    ),
    projectInvitationsAPI.updateProjectInvitation
  );

router
  .route("/kb/migrate-to-qdrant")
  .post(
    middleware.checkLibreAPIKey,
    middleware.validateZod(kbValidators.MigrateToQdrantValidator),
    kbAPI.migrateKBPagesToQdrant
  );

router
  .route("/kb/create-single-page-embedding/:uuid")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
    middleware.validateZod(kbValidators.KBUUIDParams),
    kbAPI.createSinglePageEmbedding
  );

router
  .route("/agent/create-session")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    kbAPI.requireVerifiedInstructor,
    requireBennyAccess,
    kbAPI.createSessionHandler
  );

router
  .route("/agent/sessions")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    kbAPI.requireVerifiedInstructor,
    kbAPI.getUserAgentSessionsHandler
  );

router
  .route("/agent/session/:sessionId")
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    kbAPI.requireVerifiedInstructor,
    middleware.validateZod(kbValidators.AgentDeleteSessionValidator),
    kbAPI.deleteAgentSessionHandler
  );

router
  .route("/agent/session/:sessionId/feedback")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    kbAPI.requireVerifiedInstructor,
    middleware.validateZod(kbValidators.AgentMessageFeedbackValidator),
    kbAPI.recordAgentMessageFeedbackHandler
  );

// File bytes bypass the model. Each adapter retains its service's validation,
// permissions and storage handler. Add other transports without changing chat.
const attachmentTransports = {
  project_assets: [
    middleware.validateZod(ProjectFileValidators.addProjectFileSchema),
    projectfilesAPI.fileUploadHandler,
    projectfilesAPI.addProjectFile,
  ],
};
router.route("/agent/attachments/:actionId").post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  kbAPI.requireVerifiedInstructor,
  requireBennyAccess,
  requireAttachmentBeta,
  requireAttachmentMultipart,
  resolveAttachmentTransport,
  (req, res, next) => {
    const handlers = Object.hasOwn(attachmentTransports, req.params.actionId)
      ? attachmentTransports[req.params.actionId] : undefined;
    if (!handlers) return res.status(400).send({ err: true, errMsg: "File action not connected." });
    let index = 0;
    const run = err => {
      if (err) return next(err);
      const handler = handlers[index++];
      if (!handler) return next();
      try { Promise.resolve(handler(req, res, run)).catch(next); }
      catch (error) { next(error); }
    };
    run();
  }
);

router
  .route("/agent/query-langgraph")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    kbAPI.requireVerifiedInstructor,
    requireBennyAccess,
    middleware.validateZod(kbValidators.AgentQueryLangGraphValidator),
    kbAPI.agentQueryLangGraph
  );

router
  .route("/agent/transcribe")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    kbAPI.requireVerifiedInstructor,
    requireBennyAccess,
    kbAPI.agentAudioUploadHandler,
    kbAPI.agentTranscribeAudio
  );

router
  .route("/agent/speak")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    kbAPI.requireVerifiedInstructor,
    requireBennyAccess,
    middleware.validateZod(kbValidators.AgentSpeakValidator),
    kbAPI.agentSpeakText
  );

router.route("/agent/approval/:approvalId").post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  kbAPI.requireVerifiedInstructor,
  requireBennyAccess,
  middleware.validateZod(kbValidators.AgentApprovalValidator),
  kbAPI.resolveAgentApprovalHandler
);

router
  .route("/agent/capabilities")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    kbAPI.requireVerifiedInstructor,
    requireBennyAccess,
    kbAPI.getAgentCapabilitiesHandler
  );

router
  .route("/agent/network")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin", true),
    kbAPI.getAgentNetworkHandler
  );

router
  .route("/agent/analytics")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin", true),
    kbAPI.getAgentAnalyticsHandler
  );

router
  .route("/agent/network/server")
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin", true),
    middleware.validateZod(kbValidators.AgentToggleServerValidator),
    kbAPI.toggleAgentNetworkServerHandler
  );

router
  .route("/agent/network/tool")
  .patch(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", "superadmin", true),
    middleware.validateZod(kbValidators.AgentToggleToolValidator),
    kbAPI.toggleAgentNetworkToolHandler
  );

router.route('/shapeshift/jobs').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(ShapeshiftValidators.GetJobsValidator),
  catchInternal((req, res) => shapeshiftAPI.getJobs(req, res)),
);

router.route('/shapeshift/job').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(ShapeshiftValidators.CreateJobValidator),
  catchInternal((req, res) => shapeshiftAPI.createJob(req, res)),
);

// Book-scoped compile routes. Unlike the admin console routes above, these are
// authorized per-project inside the handler: any project member may compile.
router.route('/shapeshift/book/:bookID/exports').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ShapeshiftValidators.BookScopedValidator),
  catchInternal((req, res) => shapeshiftAPI.getBookExports(req, res)),
);

router.route('/shapeshift/book/:bookID/exports/download-all').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ShapeshiftValidators.BookScopedValidator),
  catchInternal((req, res) => shapeshiftAPI.downloadAllBookExports(req, res)),
);

router.route('/shapeshift/book/:bookID/job').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ShapeshiftValidators.BookScopedValidator),
  catchInternal((req, res) => shapeshiftAPI.getBookCompileJob(req, res)),
);

router.route('/shapeshift/book/:bookID/compile').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ShapeshiftValidators.BookScopedValidator),
  catchInternal((req, res) => shapeshiftAPI.compileBook(req, res)),
);

router.route('/shapeshift/book/:bookID/custom-cover-config').get(
  middleware.validateZod(ShapeshiftValidators.BookScopedValidator),
  catchInternal((req, res) => shapeshiftAPI.getBookCustomCoverConfig(req, res))
);

router.route("/shapeshift/webhook").post(
  middleware.checkShapeshiftWebhookKey,
  middleware.validateZod(ShapeshiftValidators.WebhookValidator),
  catchInternal((req, res) => shapeshiftAPI.handleWebhook(req, res))
);

/* Book Publishing */
router.route('/project/:projectID/publish').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(PublishValidators.PublishStatusValidator),
  catchInternal((req, res) => publishAPI.getPublishStatus(req, res)),
);

router.route('/project/:projectID/publish/destinations').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(PublishValidators.ListDestinationsValidator),
  catchInternal((req, res) => publishAPI.listPublishDestinations(req, res)),
);

router.route('/project/:projectID/publish/preprocess').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(PublishValidators.PublishStepValidator),
  catchInternal((req, res) => publishAPI.submitPublishPreprocess(req, res)),
);

router.route('/project/:projectID/publish/security').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(PublishValidators.PublishStepValidator),
  catchInternal((req, res) => publishAPI.setPublishBookSecurity(req, res)),
);

// PUT rather than POST: this replaces one value on the coverpage and is
// idempotent, mirroring the CXOne tags call underneath it.
router.route('/project/:projectID/publish/lulu-tag').put(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(PublishValidators.LuluTagValidator),
  catchInternal((req, res) => publishAPI.setPublishLuluTag(req, res)),
);

router.route('/project/:projectID/publish/move').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(PublishValidators.MoveBookValidator),
  catchInternal((req, res) => publishAPI.movePublishedBook(req, res)),
);

router.route('/project/:projectID/publish/visibility').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(PublishValidators.PublishStepValidator),
  catchInternal((req, res) => publishAPI.setPublishVisibility(req, res)),
);

router.route('/project/:projectID/publish/compile').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(PublishValidators.PublishStepValidator),
  catchInternal((req, res) => publishAPI.submitPublishCompile(req, res)),
);

router.route('/book-bots/editor-preprocess').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(BookBotsValidators.SubmitEditorPreprocessValidator),
  catchInternal((req, res) => bookBotsAPI.submitEditorPreprocessJob(req, res)),
);

router.route('/book-bots/runs').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(BookBotsValidators.ListBookBotRunsValidator),
  catchInternal((req, res) => bookBotsAPI.listBookBotRuns(req, res)),
);

router.route('/book-bots/runs/:jobID').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin"),
  middleware.validateZod(BookBotsValidators.GetBookBotRunValidator),
  catchInternal((req, res) => bookBotsAPI.getBookBotRun(req, res)),
);

router.route('/bot-jobs/:jobID').post(
  bookBotsAPI.verifyRunnerCallback,
  middleware.validateZod(BookBotsValidators.RunnerCallbackValidator),
  catchInternal((req, res) => bookBotsAPI.handleRunnerCallback(req, res)),
);

router
  .route("/commons/import-pressbooks")
  .post(
    authAPI.verifyRequest,
    middleware.validateZod(BookValidators.importPressBooksBookSchema),
    booksAPI.importPressBooksBook
  );

  router
  .route("/commons/import-pressbooks/active")
  .get(
    authAPI.verifyRequest,
    middleware.validateZod(BookValidators.getActivePressbooksImportJobSchema),
    booksAPI.getActivePressBooksImportJob
  );

router
  .route("/commons/import-pressbooks/:jobID")
  .get(
    authAPI.verifyRequest,
    middleware.validateZod(BookValidators.getPressbooksImportJobStatusSchema),
    booksAPI.getPressBooksImportJobStatus
  );

router
  .route("/remixer/:id/create-matter")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    authAPI.checkHasRoleMiddleware("libretexts", ["support", "superadmin"]),
    // Need to parse JSON body before validation because remixer paths are excluded from automatic JSON parsing
    express.json({ limit: "2mb" }),
    middleware.validateZod(RemixerValidators.CreateMatterSchema),
    remixerAPI.createMatter
  );

router
  .route("/remixer/:id/project")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    remixerAPI.getRemixerProject
  )
  .put(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.streamJsonBody,
    middleware.validateZod(RemixerValidators.SaveRemixerProjectStateSchema),
    remixerAPI.saveRemixerProjectState
  )
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes ,
    express.json({ limit: "2mb" }),
    middleware.validateZod(RemixerValidators.GetRemixerProjectStateSchema),
    remixerAPI.getRemixerProjectState
  )
  .delete(
    authAPI.verifyRequest,
    authAPI.getUserAttributes ,
    middleware.validateZod(RemixerValidators.GetRemixerProjectStateSchema),
    remixerAPI.deleteRemixerProjectState
  );

router
  .route("/remixer/:id/page")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes ,
    express.json({ limit: "2mb" }),
    middleware.validateZod(RemixerValidators.GetRemixerPageSchema),
    remixerAPI.fetchPage
  );

router.route('/remixer/:id/page/tree').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  express.json({ limit: "2mb" }),
  middleware.validateZod(RemixerValidators.GetRemixerPageTreeSchema),
  remixerAPI.getRemixerPageTree
);

router
  .route("/remixer/:id/publish")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.streamJsonBody,
    middleware.validateZod(RemixerValidators.SaveRemixerProjectStateSchema),
    remixerAPI.publishRemixerProject
  )
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    remixerAPI.getRemixerJobStatus
  );

router.route('/projects/:projectID/restacker/toc').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes ,
  middleware.validateZod(RestackerValidators.GetRestackerPageSchema),
  restackerAPI.getRestackerToc
)
.post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes ,
  middleware.validateZod(RestackerValidators.RestackerReloadSchema),
  restackerAPI.restackerReload
);

router.route('/projects/:projectID/restacker').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes ,
  middleware.validateZod(RestackerValidators.GetRestackerPageSchema),
  restackerAPI.getRestacker
);

router.route('/projects/:projectID/restacker/status').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes ,
  middleware.validateZod(RestackerValidators.GetRestackerPageSchema),
  restackerAPI.getRestackerProgress
);

router.route('/projects/:projectID/restacker/license').patch(
  authAPI.verifyRequest,
  authAPI.getUserAttributes ,
  middleware.validateZod(RestackerValidators.UpdateRestackerLicenseSchema),
  restackerAPI.updateRestackerLicense
);

router.route('/projects/:projectID/restacker/license/bulk').patch(
  authAPI.verifyRequest,
  authAPI.getUserAttributes ,
  middleware.validateZod(RestackerValidators.BulkUpdateRestackerLicenseSchema),
  restackerAPI.bulkUpdateRestackerLicense
);

// Project Content Sources: where the project's book takes its content from,
// who reuses it, and what changed (provenance graph, read-only).
router
  .route("/project/:projectID/content-sources")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(contentSourcesValidators.GetContentSourcesSchema),
    contentSourcesAPI.getContentSources,
  );

router
  .route("/project/:projectID/content-sources/pages")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(contentSourcesValidators.GetContentPagesSchema),
    contentSourcesAPI.getContentPages,
  );

router
  .route("/project/:projectID/content-sources/pages/:pageID/lineage")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(contentSourcesValidators.GetContentPageLineageSchema),
    contentSourcesAPI.getContentPageLineage,
  );

router
  .route("/project/:projectID/content-sources/changes/:eventID/revisions")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(contentSourcesValidators.GetSourceChangeRevisionsSchema),
    contentSourcesAPI.getChangeRevisions,
  );

router
  .route("/project/:projectID/content-sources/changes/:eventID/revisions/:revision")
  .get(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(contentSourcesValidators.GetSourceRevisionSchema),
    contentSourcesAPI.getChangeRevision,
  );

router
  .route("/project/:projectID/content-sources/changes/:eventID/review")
  .post(
    authAPI.verifyRequest,
    authAPI.getUserAttributes,
    middleware.validateZod(contentSourcesValidators.ReviewSourceChangeSchema),
    contentSourcesAPI.reviewSourceChange,
  );

/* Authorship */
router.route('/projects/:projectID/authorship/toc').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(AuthorshipValidators.GetAuthorshipSchema),
  authorshipAPI.getAuthorshipToc
)
.post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(AuthorshipValidators.AuthorshipReloadSchema),
  authorshipAPI.reloadAuthorship
);

router.route('/projects/:projectID/authorship').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(AuthorshipValidators.GetAuthorshipSchema),
  authorshipAPI.getAuthorship
);

router.route('/projects/:projectID/authorship/status').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(AuthorshipValidators.GetAuthorshipSchema),
  authorshipAPI.getAuthorshipStatus
);

router.route('/projects/:projectID/authorship/author').patch(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(AuthorshipValidators.UpdateAuthorshipAuthorSchema),
  authorshipAPI.updateAuthorshipAuthor
);

router.route('/projects/:projectID/authorship/author/bulk').patch(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(AuthorshipValidators.BulkUpdateAuthorshipAuthorSchema),
  authorshipAPI.bulkUpdateAuthorshipAuthor
);

router.route('/projects/:projectID/authorship/author/assign').patch(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  // Excluded from the global parser (see above): up to 10,000 items exceed its 100kb limit.
  express.json({ limit: "2mb" }),
  middleware.validateZod(AuthorshipValidators.AssignAuthorshipAuthorsSchema),
  authorshipAPI.assignAuthorshipAuthors
);

router.route('/projects/:projectID/authorship/book-credit').patch(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(AuthorshipValidators.UpdateBookCreditSchema),
  authorshipAPI.updateBookCredit
);

router.route('/projects/:projectID/authorship/book-credits/compile').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(AuthorshipValidators.CompileBookCreditsSchema),
  authorshipAPI.compileBookCredits
);

router.route('/projects/:projectID/reference')
.get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.GetReferencePageSchema),
  referenceAPI.getReferenceDetails
)
.post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.UpdateReferenceFormatSchema),
  referenceAPI.updateReferenceFormat
).put(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.UpdateReferenceEntrySchema),
  referenceAPI.updateReferenceEntry
).delete(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.DeleteReferenceEntrySchema),
  referenceAPI.deleteReferenceEntry
)
.patch(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.AddReferenceEntrySchema),
  referenceAPI.addReferenceEntry
);



router.route('/projects/:projectID/reference/bulk-delete').post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.BulkDeleteReferenceEntriesSchema),
  referenceAPI.deleteReferenceEntries
);

router.route('/projects/:projectID/reference/scope')
.put(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.SaveReferenceScopeSchema),
  referenceAPI.saveReferenceScope
)
.delete(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.DeleteReferenceScopeSchema),
  referenceAPI.deleteReferenceScope
);

router.route('/projects/:projectID/reference/search').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.SearchReferencesValidator),
  referenceAPI.searchReferences
);

router.route('/projects/:projectID/reference/book').get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.tocValidator),
  referenceAPI.getBookToc
).post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.BookAsReferenceValidator),
  referenceAPI.addBookPageAsReference
);



router.route("/reference/projects/:projectID/populate").post(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.PopulateReferenceSchema),
  referenceAPI.startReferencePopulateJob
).get(
  authAPI.verifyRequest,
  authAPI.getUserAttributes,
  middleware.validateZod(ReferenceValidators.PopulateReferenceSchema),
  referenceAPI.populateReferenceDetails
);

router.route("/reference/page/:pageID/library/:library").get(
  middleware.validateZod(ReferenceValidators.GetReferencePageByPageIDAndLibrarySchema),
  referenceAPI.getReferencePageDetails
);

router.route("/reference/projects/:projectID").get(
  middleware.validateZod(ReferenceValidators.GetReferenceProjectsSchema),
  referenceAPI.getReferenceItems
);


const insightsAdminAuth = [authAPI.verifyRequest, authAPI.getUserAttributes, authAPI.checkHasRoleMiddleware("libretexts", "superadmin", true)];
router.route("/agent/admin/users/search").get(...insightsAdminAuth, middleware.validateZod(insightsAdmin.userSearchInput), insightsAdmin.searchUsers);
router.route("/agent/admin/session").get(...insightsAdminAuth, middleware.validateZod(insightsAdmin.adminSessionInput), insightsAdmin.session);
router.route("/agent/admin/chat").post(...insightsAdminAuth, express.json({ limit: "9mb" }), middleware.validateZod(insightsAdmin.adminChatInput), insightsAdmin.chat);
router.route("/agent/admin/proposals/:proposalId/decision").post(...insightsAdminAuth, middleware.validateZod(insightsAdmin.adminDecisionInput), insightsAdmin.decision);
router.route("/agent/admin/endpoints").get(...insightsAdminAuth, insightsAdmin.inventory);
router.route("/agent/admin/endpoints/reindex").post(...insightsAdminAuth, insightsAdmin.reindex);


router.route("/agent/users/:userId/access").patch(
  authAPI.verifyRequest, authAPI.getUserAttributes,
  authAPI.checkHasRoleMiddleware("libretexts", "superadmin", true),
  middleware.validateZod(accessInput), updateBennyAccess
);

router.route("/agent/billing").get(...insightsAdminAuth, async (_req, res) => {
  try { res.send({ err: false, billing: await getAgentBilling() }); }
  catch { res.status(503).send({ err: true, errMsg: "Provider billing is temporarily unavailable." }); }
});

registerApiRouter(router);
export default router;
