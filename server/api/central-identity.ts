import logger, { childLogger } from "../logger.js";
import conductorErrors from "../conductor-errors.js";
import { Request, Response } from "express";
import { query, param, body, oneOf } from "express-validator";
import {
  CentralIdentityOrg,
  CentralIdentityService as CentralIdentityServiceType,
  CentralIdentitySystem,
  CentralIdentityUser,
  TypedReqBody,
  TypedReqParams,
  TypedReqParamsAndBody,
  TypedReqParamsAndQuery,
  TypedReqQuery,
  Note,
} from "../types/index.js";
import { getPaginationOffset } from "../util/helpers.js";
import {
  conductor400Err,
  conductor404Err,
  conductor409Err,
  conductor500Err,
  conductorErr,
} from "../util/errorutils.js";
import {
  CentralIdentityApp,
  CentralIdentityVerificationRequest,
  CentralIdentityVerificationRequestStatus,
} from "../types";
import {
  CENTRAL_IDENTITY_SORT_ORDERS,
  CENTRAL_IDENTITY_USER_SORT_FIELDS,
  CentralIdentityAppLicense,
  CentralIdentityLicense,
  CentralIdentitySortOrder,
  CentralIdentityUpdateVerificationRequestBody,
  CentralIdentityUserLicenseResult,
  CentralIdentityUserLifecycleEventParsedPayload,
  CentralIdentityUserSort,
} from "../types/CentralIdentity.js";
import User from "../models/user.js";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";
import {
  LibraryAccessWebhookValidator,
  NewUserWebhookValidator,
  CheckUserApplicationAccessValidator,
  VerificationStatusUpdateWebhookValidator,
  GetVerificationRequestsSchema,
  CheckUsersApplicationAccessValidator,
  DeleteUserValidator,
  ChangeUserPasswordValidator,
  LifecycleEventWebhookValidator
} from "./validators/central-identity.js";
import Project, { ProjectInterface } from "../models/project.js";
import { getSubdomainFromLibrary } from "../util/librariesclient.js";
import { updateTeamWorkbenchPermissions } from "../util/projectutils.js";
import fse from "fs-extra";
import { ZodReqWithUser } from "../types/Express.js";
import CentralIdentityService from "./services/central-identity-service.js";
import { createStandardWorkBook, generateWorkSheetColumnDefinitions } from "../util/exports.js";
import { GetUserNotesSchema } from "./validators/user.js";
import { upsertUserToSearchIndex, removeUserFromSearchIndex } from "./services/user-search-service.js";
import { isCentralIdentityUserLifecycleEvent } from "../util/typeHelpers.js";
const centralIdentityLog = childLogger("central-identity");

const centralIdentityService = new CentralIdentityService();

const MAX_USERS_PAGE_SIZE = 100;
const DEFAULT_AVATAR_URL = "https://cdn.libretexts.net/DefaultImages/avatar.png";

async function getUsers(
  req: TypedReqQuery<{
    page?: number;
    limit?: number;
    query?: string;
    sort?: CentralIdentityUserSort;
    order?: CentralIdentitySortOrder;
    academy_online?: number[];
    admin_role?: string[];
  }>,
  res: Response<{
    err: boolean;
    users: CentralIdentityUser[];
    total: number;
  }>
) {
  try {
    let page = 1;
    if (
      req.query.page &&
      Number.isInteger(parseInt(req.query.page.toString()))
    ) {
      page = req.query.page;
    }

    const requestedLimit = Number(req.query.limit) || 10;
    const limit = Math.min(Math.max(requestedLimit, 1), MAX_USERS_PAGE_SIZE);
    const offset = getPaginationOffset(page, limit);

    // Sorting is delegated entirely to LibreOne so it applies across the whole
    // result set, not just the current page. Omitting `sort` lets LibreOne fall
    // back to relevance ranking when a search query is present.
    const usersRes = await centralIdentityService.getUsers({
      offset,
      limit,
      query: req.query.query ? req.query.query : undefined,
      academy_online: req.query.academy_online
        ? req.query.academy_online
        : undefined,
      admin_role: req.query.admin_role ? req.query.admin_role : undefined,
      sort: req.query.sort ? req.query.sort : undefined,
      order: req.query.order ? req.query.order : undefined,
    });

    if (!usersRes.data || !usersRes.data.data || !usersRes.data.meta) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      users: usersRes.data.data,
      total: usersRes.data.meta.total ?? 0,
    });
  } catch (err) {
    logger.error({ err }, "getUsers failed");
    return conductor500Err(res);
  }
}

async function getUser(
  req: TypedReqParams<{ id?: string }>,
  res: Response<{ err: boolean; user: CentralIdentityUser }>
) {
  try {
    if (!req.params.id) {
      return conductor400Err(res);
    }

    const userRes = await centralIdentityService.getUser(req.params.id);
    if (!userRes.data || !userRes.data.data) {
      return conductor500Err(res);
    }
    return res.send({
      err: false,
      user: userRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "getUser failed");
    return conductor500Err(res);
  }
}

async function updateUser(
  req: TypedReqParamsAndBody<{ id?: string }, CentralIdentityUser>,
  res: Response<{ err: boolean; user: CentralIdentityUser }>
) {
  try {
    if (!req.params.id) {
      return conductor400Err(res);
    }

    const userRes = await centralIdentityService.updateUser(req.params.id, req.body);
    if (!userRes.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      user: userRes.data,
    });
  } catch (err) {
    logger.error({ err }, "updateUser failed");
    return conductor500Err(res);
  }
}

async function updateUserAdminRole(
  req: TypedReqParamsAndBody<{ id: string; orgId: string }, { admin_role: string }>,
  res: Response
) {
  try {
    const { id, orgId } = req.params;
    const { admin_role } = req.body;

    if (!id || !orgId || !admin_role) {
      return conductor400Err(res);
    }

    const userRes = await centralIdentityService.updateUserAdminRole(id, orgId, admin_role);
    if (!userRes.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      user: userRes.data,
    });
  } catch (err) {
    logger.error({ err }, "updateUserAdminRole failed");
    return conductor500Err(res);
  }
}

async function updateUserAcademyOnlineAccess(
  req: TypedReqParamsAndBody<{ id: string }, { academy_online: number; academy_online_expires_in_days: number }>,
  res: Response<{ err: boolean; user: CentralIdentityUser }>
) {
  try {
    if (!req.params.id) {
      return conductor400Err(res);
    }

    const userRes = await centralIdentityService.updateUserAcademyAccess(
      req.params.id,
      req.body
    );

    if (!userRes.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      user: userRes.data,
    });
  } catch (err) {
    logger.error({ err }, "updateUserAcademyOnlineAccess failed");
    return conductor500Err(res);
  }
}

async function changeUserEmail(
  req: TypedReqParamsAndBody<{ id: string }, { email: string }>,
  res: Response<{ err: boolean; user: CentralIdentityUser }>
) {
  try {
    if (!req.params.id) {
      return conductor400Err(res);
    }

    const userRes = await centralIdentityService.updateUserEmailDirect(req.params.id, req.body.email);
    if (!userRes.data || !userRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      user: userRes.data.data,
    });
  } catch (error: any) {
    if ('status' in error && error.status === 400) {
      return conductor400Err(res);
    }
    logger.error({ err: error }, "changeUserEmail failed");
    return conductor500Err(res);
  }
}

/**
 * Reduces an error thrown by the password-change call to the two fields that cannot carry
 * the plaintext password: the HTTP status and Axios' own transport code (`ECONNABORTED`,
 * `ERR_BAD_RESPONSE`, and friends).
 *
 * Deliberately narrow. The raw Axios error is never logged - it carries `config.data`, which
 * is the request body, which is the password, and Pino's `err` serializer would walk straight
 * into it. Neither is `error.message` or any upstream response text: LibreOne's validator may
 * quote the value it rejected. Correlate against LibreOne's own logs for detail.
 */
function passwordChangeErrorFields(error: any) {
  const status = error?.response?.status ?? error?.status;
  return {
    status: typeof status === "number" ? status : undefined,
    code: typeof error?.code === "string" ? error.code : undefined,
  };
}

/**
 * Sets a LibreOne user's password on behalf of an administrator. The plaintext password is
 * never logged or echoed back: LibreOne is the only place it comes to rest, and the admin
 * already holds the value they submitted.
 */
async function changeUserPassword(
  req: ZodReqWithUser<z.infer<typeof ChangeUserPasswordValidator>>,
  res: Response
) {
  try {
    const userId = req.params.id;
    if (!userId) return conductor400Err(res);

    // LibreOne attributes the audit note it writes to the `X-User-ID` header, which must be
    // the acting admin's LibreOne UUID - not their local Conductor uuid.
    const callingUser = await User.findOne({
      uuid: { $eq: req.user.decoded.uuid },
    });
    if (!callingUser?.centralID) return conductor400Err(res);

    const passwordRes = await centralIdentityService.updateUserPasswordDirect(
      userId,
      req.body.new_password,
      callingUser.centralID
    );

    return res.send({
      err: false,
      msg: "Password updated successfully.",
      sessions_invalidated: !!passwordRes.data?.sessions_invalidated,
    });
  } catch (error: any) {
    const status = error?.response?.status ?? error?.status;
    const errFields = {
      ...passwordChangeErrorFields(error),
      userId: req.params.id,
    };

    if (status === 400) {
      logger.debug(errFields, "changeUserPassword failed with 400");
      return res.status(400).send({
        err: true,
        errMsg:
          "Password rejected: it may be too weak, or this user signs in with an external identity provider.",
      });
    }
    if (status === 403) {
      logger.debug(errFields, "changeUserPassword failed with 403");
      return res.status(403).send({
        err: true,
        errMsg: "You are not permitted to reset this user's password.",
      });
    }
    if (status === 404) {
      logger.debug(errFields, "changeUserPassword failed with 404");
      return conductor404Err(res);
    }

    logger.error(errFields, "changeUserPassword failed");
    return conductor500Err(res);
  }
}

async function getUserApplications(
  req: TypedReqParams<{ id: string }>,
  res: Response<{ err: boolean; applications: CentralIdentityApp[] }>
) {
  try {
    if (!req.params.id) return conductor400Err(res);
    const appsRes = await getUserApplicationsInternal(req.params.id);
    if (!appsRes) return conductor500Err(res);

    return res.send({
      err: false,
      applications: appsRes,
    });
  } catch (err) {
    logger.error({ err }, "getUserApplications failed");
    return conductor500Err(res);
  }
}

async function getUserApplicationsInternal(
  userId: string
): Promise<CentralIdentityApp[] | null> {
  try {
    const appsRes = await centralIdentityService.getUserApplications(userId);
    if (!appsRes.data || !appsRes.data.data) {
      return null;
    }

    return appsRes.data.data.applications;
  } catch (err) {
    logger.error({ err }, "getUserApplicationsInternal failed");
    return null;
  }
}

async function checkUserApplicationAccess(
  req: z.infer<typeof CheckUserApplicationAccessValidator>,
  res: Response<{ err: boolean; hasAccess: boolean }>
) {
  try {
    const { id, applicationId } = req.params;

    const user = await User.findOne({ uuid: id });
    if (!user) return conductor404Err(res);

    const hasAccess = await checkUserApplicationAccessInternal(
      user.centralID,
      applicationId
    );

    if (hasAccess === null) return conductor500Err(res);

    return res.send({
      err: false,
      hasAccess,
    });
  } catch (err) {
    logger.error({ err }, "checkUserApplicationAccess failed");
    return conductor500Err(res);
  }
}

async function checkUsersApplicationAccess(
  req: z.infer<typeof CheckUsersApplicationAccessValidator>,
  res: Response<{ err: boolean; accessResults: { id: string; hasAccess: boolean }[] }>
) {
  try {
    const { ids } = req.body;
    const { applicationId } = req.params;

    if (!applicationId || !ids || ids.length === 0) {
      return res.send({
        err: false,
        accessResults: [],
      })
    }

    const users = await User.find({ uuid: { $in: ids } });
    if (!users?.length) return conductor404Err(res);

    const accessResults = await checkUserApplicationAccessInternalBulk(users, applicationId);

    return res.send({
      err: false,
      // Library checks use centralID internally. Only expose the requested access flags.
      accessResults: accessResults.map(({ id, hasAccess }) => ({ id, hasAccess })),
    });
  } catch (err) {
    logger.error({ err }, "checkUsersApplicationAccess failed");
    return conductor500Err(res);
  }
}

export async function checkUserApplicationAccessInternalBulk(
  userIds: ({ uuid: string; centralID?: string })[],
  appId: number | string
): Promise<{ id: string; centralID: string | undefined; hasAccess: boolean }[]> {
  try {
    const accessPromises = userIds.map((u) => {
      return new Promise<{ id: string; centralID: string | undefined; hasAccess: boolean }>((resolve, reject) => {
        if (!u.centralID) {
          resolve({
            id: u.uuid,
            centralID: u.centralID,
            hasAccess: false
          });
        } else {
          checkUserApplicationAccessInternal(u.centralID, appId)
            .then((hasAccess) => {
              resolve({
                id: u.uuid,
                centralID: u.centralID,
                hasAccess: hasAccess ?? false
              });
            })
            .catch((err) => {
              logger.error({ err, uuid: u.uuid }, "accessPromises failed");
              // Resolve, not reject: one user's failed check must not abandon the
              // whole batch. Failing closed here means the caller sees no access.
              resolve({
                id: u.uuid,
                centralID: u.centralID,
                hasAccess: false
              });
            });
        }
      })
    });

    return await Promise.all(accessPromises);
  } catch (err) {
    logger.error({ err }, "checkUserApplicationAccessInternalBulk failed");
    return [];
  }
}


async function checkUserApplicationAccessInternal(
  userId: string,
  appId: number | string
): Promise<boolean | null> {
  try {
    const appsRes = await getUserApplicationsInternal(userId);
    if (!appsRes) return null;

    const hasAccess = appsRes.some(
      (app: CentralIdentityApp) => app.id.toString() === appId.toString() || app.name === appId
    );
    return hasAccess;
  } catch (err) {
    logger.error({ err }, "checkUserApplicationAccessInternal failed");
    return null;
  }
}

async function getUserAppLicenses(
  req: TypedReqParams<{ id: string }>,
  res: Response<{ err: boolean; licenses: CentralIdentityUserLicenseResult[] }>
) {
  try {
    if (!req.params.id) return conductor400Err(res);

    const licensesRes = await centralIdentityService.getUserAppLicenses(req.params.id, {
      includeRevoked: true,
      includeExpired: true,
    });
    if (!licensesRes.data || !licensesRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      licenses: licensesRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "getUserAppLicenses failed");
    return conductor500Err(res);
  }
}

async function grantAppLicense(
  req: TypedReqBody<({ user_id: string } | { org_id: string }) & { application_license_id: string }>,
  res: Response<{ err: boolean; entity_id: string; application_license_id: string }>
) {
  try {
    const grantResponse = await centralIdentityService.manualGrantAppLicense({
      ...('user_id' in req.body ? { user_id: req.body.user_id } : { org_id: req.body.org_id }),
      application_license_id: req.body.application_license_id
    });

    if (!grantResponse.data || !grantResponse.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      entity_id: grantResponse.data.data.id,
      application_license_id: grantResponse.data.data.application_license_id
    });
  } catch (err) {
    logger.error({ err }, "grantAppLicense failed");
    return conductor500Err(res);
  }
}

async function revokeAppLicense(
  req: TypedReqBody<({ user_id: string } | { org_id: string }) & { application_license_id: string }>,
  res: Response<{ err: boolean; entity_id: string; application_license_id: string }>
) {
  try {
    const revokeResponse = await centralIdentityService.revokeAppLicense({
      ...('user_id' in req.body ? { user_id: req.body.user_id } : { org_id: req.body.org_id }),
      application_license_id: req.body.application_license_id,
    });

    if (!revokeResponse.data || !revokeResponse.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      entity_id: revokeResponse.data.data.id,
      application_license_id: revokeResponse.data.data.application_license_id
    });
  } catch (err) {
    logger.error({ err }, "revokeAppLicense failed");
    return conductor500Err(res);
  }
}


async function getAppLicenses(
  req: Request,
  res: Response<{ err: boolean; licenses: CentralIdentityAppLicense[] }>
) {
  try {
    const available = await centralIdentityService.getStoreProducts();
    if (!available.data || !available.data.data) {
      return res.send({ err: false, licenses: [] });
    }

    return res.send({
      err: false,
      licenses: available.data.data
    });
  } catch (err) {
    logger.error({ err }, "getAppLicenses failed");
    return [];
  }
}

async function bulkGenerateAccessCodes(
  req: TypedReqParamsAndBody<{ id: string }, { quantity: number }>,
  res: Response
) {
  try {
    const { id } = req.params;
    const { quantity } = req.body;

    if (!id || !quantity) {
      return conductor400Err(res);
    }

    const generateRes = await centralIdentityService.bulkGenerateAccessCodes(id, quantity);
    if (!generateRes.data || !generateRes.data.data) {
      return conductor500Err(res);
    }

    const codes = generateRes.data.data;
    const appLicenseName = generateRes.data?.meta?.application_license?.name || "Unknown";

    const workbook = createStandardWorkBook();
    if (!workbook) {
      throw new Error("Failed to generate workbook");
    }

    const worksheet = workbook.addWorksheet("access_codes");

    worksheet.columns = generateWorkSheetColumnDefinitions([
      "application_license.name",
      "access_code"
    ]);

    for (const code of codes) {
      worksheet.addRow([appLicenseName, code]);
    }

    const filename = `access_codes_${new Date().getTime()}.csv`;
    const csv = await workbook.csv.writeBuffer();
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename=${filename}`);

    return res.send(csv);
  } catch (err) {
    logger.error({ err }, "bulkGenerateAccessCodes failed");
    return conductor500Err(res);
  }
}

async function _getUserOrgsRaw(id: string): Promise<CentralIdentityOrg[]> {
  const orgsRes = await centralIdentityService.getUserOrgs(id);
  if (!orgsRes.data || !orgsRes.data.data) {
    return [];
  }

  return orgsRes.data.data.organizations ?? [];
}

async function getUserOrgs(
  req: TypedReqParams<{ id: string }>,
  res: Response<{ err: boolean; orgs: CentralIdentityOrg[] }>
) {
  try {
    if (!req.params.id) return conductor400Err(res);

    const orgsRes = await _getUserOrgsRaw(req.params.id);
    if (!orgsRes) return conductor500Err(res);

    return res.send({
      err: false,
      orgs: orgsRes,
    });
  } catch (err) {
    logger.error({ err }, "getUserOrgs failed");
    return conductor500Err(res);
  }
}

/**
 * Get multiple users' organizations in a single request.
 * Internal function, API requests should not call this directly.
*/
async function _getMultipleUsersOrgs(uuids: string[]): Promise<Record<string, { name: string }[]>> {
  try {

    if (!uuids || uuids.length === 0) {
      return {};
    }

    const userRes = await centralIdentityService.getMultipleUsersOrgs(uuids);
    if (!userRes.data || !userRes.data.data) {
      return {};
    }

    return userRes.data.data;
  } catch (err) {
    logger.error({ err }, "_getMultipleUsersOrgs failed");
    return {};
  }
}

async function addUserApplications(
  req: TypedReqParamsAndBody<
    { id: string },
    { applications: (string | number)[] }
  >,
  res: Response<{ err: boolean; applications: string[] }>
) {
  try {
    const userId = req.params?.id;
    if (!userId || !req.body.applications || req.body.applications.length === 0) {
      return conductor400Err(res);
    }

    const parsedIds: string[] = req.body.applications.map((id) =>
      id.toString()
    );

    const promiseArr = parsedIds.map((id) =>
      centralIdentityService.addUserApplication(
        userId,
        id
      )
    );

    const results = await Promise.all(promiseArr);

    const parsedResults = results.map(
      (result) => result?.data?.data?.application_id?.toString() ?? ""
    );

    const addedApps = parsedResults
      .filter((id) => id !== "")
      .map((id) => id.toString() as string);

    return res.send({
      err: false,
      applications: addedApps,
    });
  } catch (err) {
    logger.error({ err }, "addUserApplications failed");
    return conductor500Err(res);
  }
}

async function deleteUserApplication(
  req: TypedReqParams<{ id: string; applicationId: string }>,
  res: Response<{ err: boolean }>
) {
  try {
    if (!req.params.id || !req.params.applicationId) {
      return conductor400Err(res);
    }

    const appRes = await centralIdentityService.deleteUserApplication(
      req.params.id,
      req.params.applicationId
    );

    if (appRes.data.err || appRes.data.errMsg) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
    });
  } catch (err) {
    logger.error({ err }, "deleteUserApplication failed");
    return conductor500Err(res);
  }
}

async function addUserOrgs(
  req: TypedReqParamsAndBody<{ id: string }, { orgs: (string | number)[] }>,
  res: Response<{ err: boolean; orgs: string[] }>
) {
  try {
    const uuid = req.params.id;
    if (!uuid) return conductor400Err(res);

    const parsedIds: string[] = req.body.orgs.map((id) => id.toString());
    const promiseArr = parsedIds.map((id) =>
      centralIdentityService.addUserOrg(uuid, id)
    );

    const results = await Promise.all(promiseArr);

    const parsedResults = results.map(
      (result) => result?.data?.data?.organization_id?.toString() ?? ""
    );

    const addedOrgs = parsedResults
      .filter((id) => id !== "")
      .map((id) => id.toString() as string);

    return res.send({
      err: false,
      orgs: addedOrgs,
    });
  } catch (err) {
    logger.error({ err }, "addUserOrgs failed");
    return conductor500Err(res);
  }
}

async function deleteUserOrg(
  req: TypedReqParams<{ id: string; orgId: string }>,
  res: Response<{ err: boolean }>
) {
  try {
    if (!req.params.id || !req.params.orgId) {
      return conductor400Err(res);
    }

    const orgRes = await centralIdentityService.deleteUserOrg(
      req.params.id,
      req.params.orgId
    );

    if (orgRes.data.err || orgRes.data.errMsg) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
    });
  } catch (err) {
    logger.error({ err }, "deleteUserOrg failed");
    return conductor500Err(res);
  }
}

/**
 * Directs LibreOne's API to generate an access code for a product and sends it to the user's email.
 * Note: This function is intended for internal use only and should not be exposed to the API.
 * @param param0 - An object containing the price ID and email address.
 * @returns A boolean indicating whether the access code was successfully generated.
 */
async function _generateAccessCode({ priceId, email }: { priceId: string; email: string }): Promise<boolean> {
  try {
    const res = await centralIdentityService.generateAccessCode(priceId, email);
    if (!res.data || !res.data.data || !res.data.data.code) {
      return false;
    }

    return true;
  } catch (err) {
    logger.error({ err }, "_generateAccessCode failed");
    return false;
  }
}

/**
 * Automatically delivers a digital product to a user's account by applying the license.
 * This function is intended for internal use only and should not be exposed to the API.
 * @param param0 - An object containing the price ID and user ID.
 * @returns A boolean indicating whether the delivery was successful.
 */
async function _autoDeliverDigitalProduct({ priceId, user_id }: { priceId: string; user_id: string }): Promise<boolean> {
  try {
    const res = await centralIdentityService.autoApplyAppLicense(priceId, user_id);
    if (!res.data || !res.data.data || !res.data.data.success) {
      return false;
    }

    return true;
  } catch (err) {
    logger.error({ err }, "_autoDeliverDigitalProduct failed");
    return false;
  }
}

async function getApplicationsPriveledged(
  req: TypedReqQuery<{ activePage?: number }>,
  res: Response<{
    err: boolean;
    applications: CentralIdentityApp[];
    totalCount: number;
  }>
) {
  try {
    let page = 1;
    let limit = 100;
    if (
      req.query.activePage &&
      Number.isInteger(parseInt(req.query.activePage.toString()))
    ) {
      page = req.query.activePage;
    }

    const appsRes = await _getApplicationsPriveledgedInternal(page, limit);
    if (!appsRes) return conductor500Err(res);

    return res.send({
      err: false,
      applications: appsRes.applications,
      totalCount: appsRes.totalCount,
    });
  } catch (err) {
    logger.error({ err }, "getApplicationsPriveledged failed");
    return conductor500Err(res);
  }
}

async function _getApplicationsPriveledgedInternal(
  page: number,
  limit: number
): Promise<{
  applications: CentralIdentityApp[];
  totalCount: number;
} | null> {
  try {
    const offset = getPaginationOffset(page, limit);

    const appsRes = await centralIdentityService.getApplicationsPriveleged({ offset, limit });
    if (!appsRes.data || !appsRes.data.data || !appsRes.data.meta) {
      return null;
    }

    return {
      applications: appsRes.data.data as CentralIdentityApp[],
      totalCount: appsRes.data.meta.total,
    };
  } catch (err) {
    logger.error({ err }, "_getApplicationsPriveledgedInternal failed");
    return null;
  }
}

async function getApplicationsPublic(
  req: TypedReqQuery<{ activePage?: number }>,
  res: Response<{
    err: boolean;
    applications: CentralIdentityApp[];
    totalCount: number;
  }>
) {
  try {
    let page = 1;
    let limit = 25;
    if (
      req.query.activePage &&
      Number.isInteger(parseInt(req.query.activePage.toString()))
    ) {
      page = req.query.activePage;
    }
    const offset = getPaginationOffset(page, limit);

    // TODO: This is a temporary fix until the backend is fixed
    const { readJSON } = fse;
    const jsonData = await readJSON("./util/LibreOneApplications.json");
    const appsRes = jsonData.applications;
    const totalCount = jsonData.applications.length;

    // const appsRes = await useCentralIdentityAxios().get("/applications", {
    //   params: {
    //     offset,
    //     limit,
    //   }
    // });

    // if (!appsRes.data || !appsRes.data.data || !appsRes.data.meta) {
    //   console.log(appsRes.data)
    //   return conductor500Err(res);
    // }

    return res.send({
      err: false,
      applications: appsRes,
      totalCount: totalCount,
    });
  } catch (err) {
    logger.error({ err }, "getApplicationsPublic failed");
    return conductor500Err(res);
  }
}

async function getApplicationById(
  id: number
): Promise<CentralIdentityApp | null> {
  try {
    const appsRes = await _getApplicationsPriveledgedInternal(1, 1000);
    if (!appsRes) return null;
    const found = appsRes.applications.find(
      (app) => app.id.toString() === id.toString()
    );
    return found ?? null;
  } catch (err) {
    logger.error({ err }, "getApplicationById failed");
    return null;
  }
}

async function getOrgs(
  req: TypedReqQuery<{ activePage?: number; limit?: number; query?: string }>,
  res: Response<{
    err: boolean;
    orgs: CentralIdentityOrg[];
    totalCount: number;
  }>
) {
  try {
    let limit = req.query.limit;
    let offset;

    if (req.query.limit !== undefined && Number.isInteger(parseInt(req.query.limit.toString()))) {
      limit = parseInt(req.query.limit.toString());

      const page = req.query.activePage && Number.isInteger(parseInt(req.query.activePage.toString()))
        ? parseInt(req.query.activePage.toString())
        : 1;

      offset = getPaginationOffset(page, limit);
    }

    const orgsRes = await centralIdentityService.getOrgs({ offset, limit, query: req.query.query });
    if (!orgsRes.data || !orgsRes.data.data || !orgsRes.data.meta) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      orgs: orgsRes.data.data,
      totalCount: orgsRes.data.meta.total,
    });
  } catch (err) {
    logger.error({ err }, "getOrgs failed");
    return conductor500Err(res);
  }
}

async function getOrg(
  req: TypedReqParams<{ orgId: string }>,
  res: Response<{ err: boolean; org: CentralIdentityOrg }>
) {
  try {
    if (!req.params.orgId) {
      return conductor400Err(res);
    }

    const orgRes = await centralIdentityService.getOrg(req.params.orgId);
    if (!orgRes.data || !orgRes.data.data) {
      return conductor404Err(res);
    }
    return res.send({
      err: false,
      org: orgRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "getOrg failed");
    return conductor500Err(res);
  }
}

async function updateOrg(
  req: TypedReqParamsAndBody<{ orgId: string }, Partial<CentralIdentityOrg>>,
  res: Response<{ err: boolean; org?: CentralIdentityOrg }>
) {
  try {
    if (!req.params.orgId) {
      return conductor400Err(res);
    }

    const updateRes = await centralIdentityService.updateOrg(req.params.orgId, req.body);
    if (!updateRes.data || !updateRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      org: updateRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "updateOrg failed");
    return conductor500Err(res);
  }
}

async function createOrg(
  req: TypedReqBody<{ name: string; logo?: string; systemId?: number }>,
  res: Response<{ err: boolean; org?: CentralIdentityOrg }>
) {
  try {
    if (!req.body.name) {
      return conductor400Err(res);
    }
    const orgRes = await centralIdentityService.createOrg(
      {
        name: req.body.name,
        logo: req.body.logo || null,
        system_id: req.body.systemId
      }
    );

    if (!orgRes.data || !orgRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      org: orgRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "createOrg failed");
    return conductor500Err(res);
  }
}

async function deleteOrg(
  req: TypedReqParams<{ orgId: string }>,
  res: Response<{ err: boolean }>
) {
  try {
    if (!req.params.orgId) {
      return conductor400Err(res);
    }

    const orgRes = await centralIdentityService.deleteOrg(req.params.orgId);
    if (orgRes.data.err || orgRes.data.errMsg) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
    });
  } catch (err) {
    logger.error({ err }, "deleteOrg failed");
    return conductor500Err(res);
  }
}

async function getOrgAdmins(
  req: TypedReqParams<{ orgId: string }>,
  res: Response
) {
  try {
    if (!req.params.orgId) {
      return conductor400Err(res);
    }

    const adminsRes = await centralIdentityService.getOrgAdmins(req.params.orgId);
    if (!adminsRes.data || !adminsRes.data.data) {
      return conductor404Err(res);
    }

    return res.send({
      err: false,
      admins: adminsRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "getOrgAdmins failed");
    return conductor500Err(res);
  }
}

/**
 * Returns the same list of orgs as ADAPT, for use where live/unclean (ie getOrgs) data is not appropriate.
 */
async function getADAPTOrgs(
  req: TypedReqQuery<{ activePage?: number; limit?: number; query?: string }>,
  res: Response<{
    err: boolean;
    orgs: string[];
    totalCount: number;
  }>
) {
  try {
    let page = 1;
    let limit = req.query.limit || 25;
    if (
      req.query.activePage &&
      Number.isInteger(parseInt(req.query.activePage.toString()))
    ) {
      page = req.query.activePage;
    }
    const offset = getPaginationOffset(page, limit);

    const data = await fse.readJSON(
      process.cwd() + "/util/adapt-schools-list.json"
    );
    if (!data) {
      throw new Error("Failed to read ADAPT schools list");
    }

    const orgs = data.map((org: any) => org.name);
    if (!orgs || !Array.isArray(orgs)) {
      throw new Error("Failed to parse ADAPT schools list");
    }

    const search = (query: string) => {
      return orgs.filter(
        (org) => org.toLowerCase().indexOf(query.toLowerCase()) >= 0
      );
    };

    const searched = req.query.query ? search(req.query.query) : orgs; // If no query, return all orgs
    const paginated = searched.slice(offset, offset + limit);

    return res.send({
      err: false,
      orgs: paginated,
      totalCount: orgs.length,
    });
  } catch (err) {
    logger.error({ err }, "getADAPTOrgs failed");
    return conductor500Err(res);
  }
}

async function getSystems(
  req: TypedReqQuery<{ activePage?: number; limit?: number }>,
  res: Response<{
    err: boolean;
    systems: CentralIdentitySystem[];
    totalCount: number;
  }>
) {
  try {
    let limit = req.query.limit;
    let offset;

    if (req.query.limit !== undefined && Number.isInteger(parseInt(req.query.limit.toString()))) {
      limit = parseInt(req.query.limit.toString());

      const page = req.query.activePage && Number.isInteger(parseInt(req.query.activePage.toString()))
        ? parseInt(req.query.activePage.toString())
        : 1;

      offset = getPaginationOffset(page, limit);
    }

    const orgsRes = await centralIdentityService.getSystems({ offset, limit });
    if (!orgsRes.data || !orgsRes.data.data || !orgsRes.data.meta) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      systems: orgsRes.data.data,
      totalCount: orgsRes.data.meta.total,
    });
  } catch (err) {
    logger.error({ err }, "getSystems failed");
    return conductor500Err(res);
  }
}

async function getSystem(
  req: TypedReqParams<{ systemId?: string }>,
  res: Response<{ err: boolean; system: CentralIdentitySystem }>
) {
  try {
    if (!req.params.systemId) {
      return conductor400Err(res);
    }

    const systemRes = await centralIdentityService.getSystem(req.params.systemId);
    if (!systemRes.data || !systemRes.data.data) {
      return conductor404Err(res);
    }

    return res.send({
      err: false,
      system: systemRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "getSystem failed");
    return conductor500Err(res);
  }
}

async function updateSystem(
  req: TypedReqParamsAndBody<{ systemId?: string }, Partial<CentralIdentitySystem>>,
  res: Response<{ err: boolean; system?: CentralIdentitySystem }>
) {
  try {
    if (!req.params.systemId) {
      return conductor400Err(res);
    }

    const updateRes = await centralIdentityService.updateSystem(req.params.systemId, req.body);
    if (!updateRes.data || !updateRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      system: updateRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "updateSystem failed");
    return conductor500Err(res);
  }
}

async function createSystem(
  req: TypedReqBody<{ name: string, logo: string }>,
  res: Response<{ err: boolean; system?: CentralIdentitySystem }>
) {
  try {
    if (!req.body.name) {
      return conductor400Err(res);
    }

    const systemRes = await centralIdentityService.createSystem(
      {
        name: req.body.name,
        logo: req.body.logo
      }
    );

    if (!systemRes.data || !systemRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      system: systemRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "createSystem failed");
    return conductor500Err(res);
  }
}

async function deleteSystem(
  req: TypedReqParams<{ id: string }>,
  res: Response<{ err: boolean }>
) {
  try {
    if (!req.params.id) {
      return conductor400Err(res);
    }

    const sysRes = await centralIdentityService.deleteSystem(req.params.id);
    if (sysRes.data.err || sysRes.data.errMsg) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
    });
  } catch (err) {
    logger.error({ err }, "deleteSystem failed");
    return conductor500Err(res);
  }
}

async function getServices(
  req: TypedReqQuery<{
    activePage?: number;
    limit?: number;
    query?: string;
    sort?: string;
  }>,
  res: Response<{
    err: boolean;
    services: CentralIdentityServiceType[];
    totalCount: number;
  }>
) {
  try {
    let page = 1;
    let limit = req.query.limit || 10;
    const sortChoice = req.query.sort || "name";
    let searchQuery = '';

    if (
      req.query.activePage &&
      Number.isInteger(parseInt(req.query.activePage.toString()))
    ) {
      page = req.query.activePage;
    }

    if (req.query.query) {
      searchQuery = req.query.query.toString();
    }


    const offset = getPaginationOffset(page, limit);

    const orgsRes = await centralIdentityService.getServices({
      offset,
      limit,
      query: searchQuery
    })
    if (!orgsRes.data || !orgsRes.data.data || !orgsRes.data.meta) {
      return conductor500Err(res);
    }

    const sortData = (data: CentralIdentityServiceType[], sortChoice: string) => {
      switch (sortChoice) {
        case "name":
          return data.sort((a, b) => a.name.localeCompare(b.name));
        case "service_Id":
          return data.sort((a, b) => a.service_Id.localeCompare(b.service_Id));
        default:
          return data;
      }
    };

    if (req.query.sort) {
      orgsRes.data.data = sortData(orgsRes.data.data, sortChoice);
    }

    return res.send({
      err: false,
      services: orgsRes.data.data,
      totalCount: orgsRes.data.meta.total ?? 0,
    });
  } catch (err) {
    logger.error({ err }, "getServices failed");
    return conductor500Err(res);
  }
}

async function updateService(
  req: {
    body: { body: string };
    params: {
      id: string;
    }
  },
  res: Response<{
    err: boolean;
    message: string;
  }>
) {
  try {
    const id = req.params.id;

    const body = req.body;

    const parsedBody: CentralIdentityServiceType = JSON.parse(body.body);

    if (!parsedBody.name) {
      throw new Error("The service name is required");
    }
    if (!parsedBody.service_Id || !parsedBody.service_Id.includes("libretexts.org")) {
      throw new Error("The service URL should have libretexts.org");
    }
    const updateRes = await centralIdentityService.updateService(id, parsedBody);
    if (!updateRes.data || updateRes.status !== 200) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      message: updateRes.data.message
    });
  } catch (err) {
    logger.error({ err }, "updateService failed");
    return conductor500Err(res);
  }
}

async function getVerificationRequests(
  req: z.infer<typeof GetVerificationRequestsSchema>,
  res: Response<{
    err: boolean;
    requests: CentralIdentityVerificationRequest[];
    totalCount: number;
  }>
) {
  try {
    const page = parseInt(req.query.page?.toString()) || 1;
    const limit = parseInt(req.query.limit?.toString()) || 10;
    const status = req.query.status || 'open';

    const offset = getPaginationOffset(page, limit);

    const requestsRes = await centralIdentityService.getVerificationRequests({
      offset,
      limit,
      status
    });
    if (!requestsRes.data || !requestsRes.data.data || !requestsRes.data.meta) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      requests: requestsRes.data.data,
      totalCount: requestsRes.data.meta.total,
    });
  } catch (err) {
    logger.error({ err }, "getVerificationRequests failed");
    return conductor500Err(res);
  }
}

async function getVerificationRequest(
  req: TypedReqParams<{ id: string }>,
  res: Response<{
    err: boolean;
    request: CentralIdentityVerificationRequest;
  }>
) {
  try {
    const requestId = req.params.id;
    if (!requestId) {
      return conductor400Err(res);
    }

    const requestRes = await centralIdentityService.getVerificationRequest(requestId);
    if (!requestRes.data || !requestRes.data.data) {
      return conductor500Err(res);
    }

    // TODO: This is a temporary fix until the backend is updated to return the user object
    requestRes.data.data.user = (
      await centralIdentityService.getUser(requestRes.data.data.user_id)
    ).data.data;

    return res.send({
      err: false,
      request: requestRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "getVerificationRequest failed");
    return conductor500Err(res);
  }
}

async function getLicenses(
  req: Request,
  res: Response<{
    err: boolean;
    licenses: CentralIdentityLicense[];
  }>
) {
  try {
    const licensesRes = await centralIdentityService.getLicenses();
    if (!licensesRes.data || !licensesRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      licenses: licensesRes?.data?.data ?? [],
    });
  } catch (err) {
    logger.error({ err }, "getLicenses failed");
    return res.send({
      err: false,
      licenses: [],
    });
  }
}

async function updateVerificationRequest(
  req: TypedReqParamsAndBody<
    { id: string },
    { request: CentralIdentityUpdateVerificationRequestBody }
  >,
  res: Response<{
    err: boolean;
  }>
) {
  try {
    const requestId = req.params.id;
    if (!requestId) {
      return conductor400Err(res);
    }

    const patch = await centralIdentityService.updateVerificationRequest(
      requestId,
      req.body.request
    );

    if (!patch.data || patch.data.err || patch.data.errMsg) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
    });
  } catch (err) {
    logger.error({ err }, "updateVerificationRequest failed");
    return conductor500Err(res);
  }
}

async function getUserNotes(
  req: z.infer<typeof GetUserNotesSchema>,
  res: Response<{
    err: boolean;
    notes: Note[];
    total: number;
    has_more: boolean;
  }>
) {
  try {
    const page = req.query?.page || 1;
    const limit = req.query?.limit || 25;

    const userId = req.params.userId;
    if (!userId) {
      return conductor400Err(res);
    }

    const noteRes = await centralIdentityService.getUserNotes(userId, { page, limit });
    if (!noteRes.data || !noteRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      notes: noteRes.data.data.notes,
      total: noteRes.data.data.total,
      has_more: noteRes.data.data.has_more,
    });
  } catch (err) {
    logger.error({ err }, "getUserNotes failed");
    return conductor500Err(res);
  }
}

async function createUserNote(
  req: ZodReqWithUser<TypedReqParamsAndBody<{ userId: string }, { content: string }>>,
  res: Response<{
    err: boolean;
    note: Note;
  }>
) {
  try {
    const userId = req.params.userId;
    const callingUserLocalId = req.user.decoded.uuid;
    const callingUser = await User.findOne({ uuid: { $eq: callingUserLocalId } });
    if (!userId || !callingUser || !callingUser.centralID) {
      return conductor400Err(res);
    }

    const noteRes = await centralIdentityService.createUserNote(
      userId,
      req.body.content,
      callingUser.centralID // Needs the Central ID, not our local uuid
    );

    if (!noteRes.data || !noteRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      note: noteRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "createUserNote failed");
    return conductor500Err(res);
  }
}

async function updateUserNote(
  req: ZodReqWithUser<TypedReqParamsAndBody<{ userId: string; noteId: string }, { content: string }>>,
  res: Response<{
    err: boolean;
    note: Note;
  }>
) {
  try {
    const { userId, noteId } = req.params;
    const callingUserId = req.user.decoded.uuid;
    const callingUser = await User.findOne({ uuid: { $eq: callingUserId } });
    if (!userId || !noteId || !callingUser || !callingUser.centralID) {
      return conductor400Err(res);
    }

    const noteRes = await centralIdentityService.updateUserNote(
      userId,
      noteId,
      req.body.content,
      callingUserId
    );

    if (!noteRes.data || !noteRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      note: noteRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "updateUserNote failed");
    return conductor500Err(res);
  }
}

async function deleteUserNote(
  req: ZodReqWithUser<TypedReqParams<{ userId: string; noteId: string }>>,
  res: Response<{
    err: boolean;
    note: Note;
  }>
) {
  try {
    const { userId, noteId } = req.params;
    if (!userId || !noteId) {
      return conductor400Err(res);
    }

    const noteRes = await centralIdentityService.deleteUserNote(
      userId,
      noteId
    );

    if (!noteRes.data || !noteRes.data.data) {
      return conductor500Err(res);
    }

    return res.send({
      err: false,
      note: noteRes.data.data,
    });
  } catch (err) {
    logger.error({ err }, "deleteUserNote failed");
    return conductor500Err(res);
  }
}

async function processNewUserWebhookEvent(
  req: z.infer<typeof NewUserWebhookValidator>,
  res: Response
) {
  try {
    const { central_identity_id, first_name, last_name, email, avatar } =
      req.body;

    const existUser = await User.findOne({
      $or: [{ email }, { centralID: central_identity_id }],
    });
    if (existUser) {
      return res.send({
        err: false,
        msg: "User already exists.",
      });
    }

    // User doesn't exist locally, create them now
    const newUser = new User({
      centralID: central_identity_id,
      uuid: uuidv4(),
      firstName: first_name,
      lastName: last_name,
      email: email,
      authType: "sso",
      avatar: avatar || DEFAULT_AVATAR_URL,
      roles: [],
      // Don't set user verification for now, if they just registered they won't be verified
    });

    await newUser.save();
    // Index the newly provisioned user. Fire-and-forget: never block the webhook response.
    void upsertUserToSearchIndex(newUser.uuid);

    logger.info({ centralID: newUser.centralID }, "New user created from webhook");

    return res.send({
      err: false,
      msg: "User successfully created.",
    });
  } catch (err) {
    logger.error({ err }, "processNewUserWebhookEvent failed");
    return conductor500Err(res);
  }
}

async function processLibraryAccessWebhookEvent(
  req: z.infer<typeof LibraryAccessWebhookValidator>,
  res: Response
) {
  try {
    const { central_identity_id, library } = req.body;
    const user = await User.findOne({ centralID: central_identity_id });
    if (!user) return conductor404Err(res);

    const projects = await Project.find({
      $or: [
        { leads: user.uuid },
        { liaisons: user.uuid },
        { members: user.uuid },
        { auditors: user.uuid },
      ],
      didCreateWorkbench: true,
      libreCoverID: { $exists: true, $ne: "" },
      libreLibrary: library,
    }).lean();

    const withSubdomain = projects.map(async (project) => {
      if (!project.libreLibrary) return null;
      const subdomain = await getSubdomainFromLibrary(project.libreLibrary);
      return {
        projectID: project.projectID,
        subdomain,
        libreCoverID: project.libreCoverID,
      };
    });

    const promises = withSubdomain.map(async (projectPromise) => {
      const project = await projectPromise;

      if (!project) return null;

      const { projectID, subdomain, libreCoverID } = project;
      if (!projectID || !subdomain || !libreCoverID) return null;
      return updateTeamWorkbenchPermissions(projectID, subdomain, libreCoverID);
    });

    const settled = await Promise.allSettled(promises);

    const failed = settled.filter(
      (result) => result.status === "rejected"
    )?.length;
    const fulfilled = settled.filter(
      (result) => result.status === "fulfilled"
    )?.length;

    return res.send({
      err: false,
      msg: "User permissions successfully updated.",
      meta: {
        failed,
        fulfilled,
      },
    });
  } catch (err) {
    logger.error({ err }, "processLibraryAccessWebhookEvent failed");
    return conductor500Err(res);
  }
}

async function processVerificationStatusUpdateWebook(
  req: z.infer<typeof VerificationStatusUpdateWebhookValidator>,
  res: Response
) {
  try {
    const { central_identity_id, verify_status } = req.body;
    const user = await User.findOne({ centralID: central_identity_id });
    if (!user) return conductor404Err(res);

    if (verify_status === "verified") {
      await User.updateOne(
        { centralID: central_identity_id },
        { $set: { verifiedInstructor: true } }
      );
    } else {
      await User.updateOne(
        { centralID: central_identity_id },
        { $set: { verifiedInstructor: false } }
      );
    }

    return res.send({
      err: false,
      msg: "User instructor verification status successfully updated.",
      meta: {},
    });
  } catch (err) {
    logger.error({ err }, "processVerificationStatusUpdateWebook failed");
    return conductor500Err(res);
  }
}

async function disableUser(
  req: ZodReqWithUser<TypedReqParamsAndBody<{ id: string }, { reason: string }>>,
  res: Response
) {
  try {
    const uuid = req.params.id;
    const { reason } = req.body;

    if (!uuid) return conductor400Err(res);

    await centralIdentityService.disableUser(uuid, reason);
    return res.send({
      err: false,
      msg: "User successfully disabled.",
      meta: {},
    });
  } catch (err) {
    logger.error({ err }, "disableUser failed");
    return conductor500Err(res);
  }
}

async function reEnableUser(
  req: ZodReqWithUser<TypedReqParams<{ id: string }>>,
  res: Response
) {
  try {
    if (!req.params?.id) {
      return conductor400Err(res);
    }

    await centralIdentityService.reEnableUser(req.params.id);

    return res.send({
      err: false,
      msg: "User successfully re-enabled.",
      meta: {},
    })
  } catch (err) {
    logger.error({ err }, "reEnableUser failed");
    return conductor500Err(res);
  }
}

async function deleteUser(
  req: ZodReqWithUser<z.infer<typeof DeleteUserValidator>>,
  res: Response
) {
  try {
    if (!req.params.id) {
      return conductor400Err(res);
    }

    logger.info({ userID: req.params.id }, "Deleting user");
    const deleteRes = await centralIdentityService.deleteUser(req.params.id);

    if (deleteRes.data.err || deleteRes.data.errMsg) {
      return conductor500Err(res);
    }

    // The local User document isn't deleted here (deletion is owned by LibreOne), but drop the
    // user from the search index so they stop appearing in lookups. req.params.id is a centralID,
    // so resolve the local uuid first. Fire-and-forget: never block the delete response.
    void User.findOne({ centralID: { $eq: req.params.id } })
      .then((localUser) => {
        if (localUser?.uuid) {
          return removeUserFromSearchIndex(localUser.uuid);
        }
      })
      .catch((err) => centralIdentityLog.error({ err }, "deleteUser search-index cleanup failed"));

    return res.send({
      err: false,
      msg: "User successfully deleted.",
      meta: {},
    });
  } catch (err) {
    logger.error({ err }, "deleteUser failed");
    return conductor500Err(res);
  }
}

type UserLifecycleEventHandlerResult = 'success' | 'conflict' | 'badreq' | 'notfound' | 'error';

/**
 * Case-insensitive collation used for all email lookups in the lifecycle handlers. It matches the
 * collation on the `email_unique_ci` index (see models/user.ts), which is what actually enforces
 * uniqueness — the lookups below are pre-flight checks that exist to turn a would-be duplicate
 * into an explainable 409 rather than an opaque write error. A concurrent writer can still win the
 * race; the index rejects it and _isDuplicateKeyError maps that to the same conflict result.
 */
const EMAIL_COLLATION = { locale: "en", strength: 2 } as const;

/** Normalizes an email for comparison only. Storage keeps the casing LibreOne sent. */
function _normalizeEmail(email?: string | null): string {
  return (email || "").trim().toLowerCase();
}

function _emailsMatch(a?: string | null, b?: string | null): boolean {
  const normalized = _normalizeEmail(a);
  return normalized.length > 0 && normalized === _normalizeEmail(b);
}

/**
 * MongoDB duplicate-key errors (code 11000) mean another request won a race against our
 * pre-flight uniqueness check. Treat them as conflicts so the caller gets an actionable status.
 */
function _isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;
}

async function processUserLifecycleEventWebhook(
  req: z.infer<typeof LifecycleEventWebhookValidator>,
  res: Response
) {
  try {
    // Implement the handling logic for user lifecycle events here.
    const validEvent = isCentralIdentityUserLifecycleEvent(req.body.lifecycleWebhookPayload.event);
    if (!validEvent) {
      return conductor400Err(res);
    }

    // Handle the specific user lifecycle event
    let result: UserLifecycleEventHandlerResult | undefined = undefined;
    switch (req.body.lifecycleWebhookPayload.event) {
      case "user:created":
        // Handle user creation logic here
        result = await _handleUserCreatedEvent(req.body.lifecycleWebhookPayload.payload as CentralIdentityUserLifecycleEventParsedPayload<"user:created">);
        break;
      case "user:updated":
        // Handle user update logic here
        result = await _handleUserUpdatedEvent(req.body.lifecycleWebhookPayload.payload as CentralIdentityUserLifecycleEventParsedPayload<"user:updated">);
        break;
      case "user:delete_requested":
        // Handle user delete requested logic here
        result = 'notfound' // return notfound for now, as deletion handling is not implemented yet
        break;
      case "user:delete_completed":
        // Handle user delete completed logic here
        result = 'notfound' // return notfound for now, as deletion handling is not implemented yet
        break;
      default:
        return conductor400Err(res);
    }

    logger.info({ result, event: req.body.lifecycleWebhookPayload.event }, "User lifecycle event processed");

    switch (result) {
      case 'success':
        return res.send({
          err: false,
          msg: "User lifecycle event processed successfully.",
          meta: {},
        });
      case 'conflict':
        return conductor409Err(res);
      case 'badreq':
        return conductor400Err(res);
      case 'notfound':
        return conductor404Err(res);
      case 'error':
        return conductor500Err(res);
      case undefined:
        return conductor500Err(res);
    }
  } catch (err) {
    logger.error({ err }, "processUserLifecycleEventWebhook failed");
    return conductor500Err(res);
  }
}

async function _handleUserCreatedEvent(payload: CentralIdentityUserLifecycleEventParsedPayload<"user:created">): Promise<UserLifecycleEventHandlerResult> {
  try {
    if (!payload || !payload.uuid) {
      logger.error({ payload }, "_handleUserCreatedEvent failed: missing payload data or UUID");
      return 'badreq';
    }

    const { uuid: central_identity_id, first_name, last_name, avatar, user_type, verify_status } = payload;
    const email = (payload.email || "").trim();

    // A centralID and an email can each land on a *different* existing user, so collect every match.
    const matches = await User.find({
      $or: [{ email: { $eq: email } }, { centralID: { $eq: central_identity_id } }],
    }).collation(EMAIL_COLLATION);

    const byCentralID = matches.find((u) => u.centralID === central_identity_id);
    const byEmail = matches.find((u) => _emailsMatch(u.email, email));

    if (byEmail && byCentralID && byEmail.uuid !== byCentralID.uuid) {
      logger.error(
        {
          central_identity_id,
          emailOwnerUUID: byEmail.uuid,
          centralIDOwnerUUID: byCentralID.uuid,
        },
        "_handleUserCreatedEvent conflict: email and centralID belong to different users"
      );
      return 'conflict';
    }

    if (byEmail && !byCentralID) {
      logger.error(
        { central_identity_id, emailOwnerUUID: byEmail.uuid, emailOwnerCentralID: byEmail.centralID },
        "_handleUserCreatedEvent conflict: email already belongs to a user with a different centralID"
      );
      return 'conflict';
    }

    if (byCentralID) {
      // The account already exists: either a duplicate/delayed delivery, or the login path
      // provisioned it before this webhook arrived. In the latter case fields LibreOne owns
      // (userType, verifiedInstructor, names, avatar) may never have been set, so backfill them.
      //
      // Only ever fill values that are currently absent. A create event can arrive *after* an
      // update event for the same user, so overwriting a populated field risks replacing newer
      // data with the user's initial state. Changes to populated fields belong to user:updated.
      const backfilled: string[] = [];

      if (!byCentralID.userType && user_type) {
        byCentralID.userType = user_type;
        backfilled.push("userType");
      }
      if (byCentralID.verifiedInstructor === undefined) {
        byCentralID.verifiedInstructor = verify_status === 'verified';
        backfilled.push("verifiedInstructor");
      }
      if (!byCentralID.firstName && first_name) {
        byCentralID.firstName = first_name;
        backfilled.push("firstName");
      }
      if (!byCentralID.lastName && last_name) {
        byCentralID.lastName = last_name;
        backfilled.push("lastName");
      }
      if (!byCentralID.avatar && !byCentralID.customAvatar) {
        byCentralID.avatar = avatar || DEFAULT_AVATAR_URL;
        backfilled.push("avatar");
      }
      if (!byCentralID.authType) {
        byCentralID.authType = "sso";
        backfilled.push("authType");
      }

      if (backfilled.length > 0) {
        await byCentralID.save();
        logger.info(
          { central_identity_id, existingUserUUID: byCentralID.uuid, backfilled },
          "_handleUserCreatedEvent: backfilled missing fields on a pre-existing account"
        );
        // Fire-and-forget: never block the webhook response.
        void upsertUserToSearchIndex(byCentralID.uuid);
      }

      if (!_emailsMatch(byCentralID.email, email)) {
        // Left alone deliberately: email changes are the business of user:updated, and this
        // create event may predate the address currently on the account.
        logger.warn(
          { central_identity_id, existingUserUUID: byCentralID.uuid },
          "_handleUserCreatedEvent: existing user for centralID has a different email; email left unchanged"
        );
      }

      return 'success';
    }

    const newUser = new User({
      centralID: central_identity_id,
      uuid: uuidv4(),
      firstName: first_name,
      lastName: last_name,
      email,
      avatar: avatar || DEFAULT_AVATAR_URL,
      userType: user_type,
      verifiedInstructor: verify_status === 'verified' || false,
      authType: "sso",
      roles: [],
    });
    await newUser.save();
    // Index the newly provisioned user. Fire-and-forget: never block the webhook response.
    void upsertUserToSearchIndex(newUser.uuid);

    return 'success';
  } catch (err) {
    if (_isDuplicateKeyError(err)) {
      logger.error({ err, central_identity_id: payload?.uuid }, "_handleUserCreatedEvent failed: duplicate key (email already in use)");
      return 'conflict';
    }
    logger.error({ err }, "_handleUserCreatedEvent failed");
    return 'error';
  }
}

async function _handleUserUpdatedEvent(payload: CentralIdentityUserLifecycleEventParsedPayload<"user:updated">): Promise<UserLifecycleEventHandlerResult> {
  try {
    if (!payload || !payload.uuid) {
      logger.error({ payload }, "_handleUserUpdatedEvent failed: missing payload data or UUID");
      return 'badreq';
    }

    const user = await User.findOne({ centralID: { $eq: payload.uuid } });
    if (!user) {
      // Expected: LibreOne users who never signed in to Conductor have no local record yet.
      logger.info({ central_identity_id: payload.uuid }, "_handleUserUpdatedEvent skipped: user not found");
      return 'notfound';
    }

    const incomingEmail = (payload.email || "").trim();
    if (incomingEmail && !_emailsMatch(incomingEmail, user.email)) {
      // Detect the collision here so the failure is explainable, rather than surfacing only as a
      // duplicate-key error from the `email_unique_ci` index.
      const emailOwner = await User.findOne({
        email: { $eq: incomingEmail },
        uuid: { $ne: user.uuid },
      }).collation(EMAIL_COLLATION);
      if (emailOwner) {
        logger.error(
          {
            central_identity_id: payload.uuid,
            targetUserUUID: user.uuid,
            emailOwnerUUID: emailOwner.uuid,
            emailOwnerCentralID: emailOwner.centralID,
          },
          "_handleUserUpdatedEvent conflict: new email already belongs to another user"
        );
        return 'conflict';
      }
    }

    user.firstName = payload.first_name || user.firstName;
    user.lastName = payload.last_name || user.lastName;
    user.email = incomingEmail || user.email;
    user.userType = payload.user_type || user.userType;
    user.verifiedInstructor = payload.verify_status === 'verified' || false;
    user.avatar = payload.avatar || user.avatar;
    await user.save();

    // Index the updated user. Fire-and-forget: never block the webhook response.
    void upsertUserToSearchIndex(user.uuid);

    return 'success';
  } catch (err) {
    if (_isDuplicateKeyError(err)) {
      logger.error({ err, central_identity_id: payload?.uuid }, "_handleUserUpdatedEvent failed: duplicate key (email already in use)");
      return 'conflict';
    }
    logger.error({ err }, "_handleUserUpdatedEvent failed");
    return 'error';
  }
}

/**
 * Middleware(s) to verify that requests contain necessary and/or valid fields.
 */
function validate(method: string) {
  switch (method) {
    case "getUsers": {
      return [
        query("page", conductorErrors.err1).optional().isInt(),
        query("limit", conductorErrors.err1).optional().isInt(),
        query("query", conductorErrors.err1).optional().isString(),
        query("sort", conductorErrors.err1)
          .optional()
          .isIn([...CENTRAL_IDENTITY_USER_SORT_FIELDS]),
        query("order", conductorErrors.err1)
          .optional()
          .isIn([...CENTRAL_IDENTITY_SORT_ORDERS]),
        query("academy_online").optional().isArray(),
        query("academy_online.*").optional().isInt(),
        query("admin_role").optional().isArray(),
        query("admin_role.*").optional().isIn(["org_admin", "org_sys_admin"]),
      ];
    }
    case "getUser": {
      return [param("id", conductorErrors.err1).exists().isUUID()];
    }
    case "getUserApplications": {
      return [param("id", conductorErrors.err1).exists().isUUID()];
    }
    case "getUserAppLicenses": {
      return [param("id", conductorErrors.err1).exists().isUUID()];
    }
    case "grantAppLicense":
    case "revokeAppLicense": {
      return [
        oneOf([
          // Either user_id or org_id must be present
          body("user_id", conductorErrors.err1).exists().isUUID(),
          body("org_id", conductorErrors.err1).exists().isUUID(),
        ]),
        body("application_license_id", conductorErrors.err1).exists().isUUID(),
      ]
    }
    case "bulkGenerateAccessCodes": {
      return [
        param("id", conductorErrors.err1).exists().isUUID(),
        body("quantity", conductorErrors.err1).exists().isInt({ min: 1, max: 1000 })
      ]
    }
    case "getUserOrgs": {
      return [param("id", conductorErrors.err1).exists().isUUID()];
    }
    case "addUserApplications": {
      return [
        param("id", conductorErrors.err1).exists().isUUID(),
        body("applications", conductorErrors.err1).exists().isArray(),
      ];
    }
    case "deleteUserApplication": {
      return [
        param("id", conductorErrors.err1).exists().isUUID(),
        param("applicationId", conductorErrors.err1).exists().isAlphanumeric(),
      ];
    }
    case "addUserOrgs": {
      return [
        param("id", conductorErrors.err1).exists().isUUID(),
        body("orgs", conductorErrors.err1).exists().isArray(),
        body("admin_role", conductorErrors.err1).optional().isString(),
      ];
    }
    case "deleteUserOrg": {
      return [
        param("id", conductorErrors.err1).exists().isUUID(),
        param("orgId", conductorErrors.err1).exists().isAlphanumeric(),
      ];
    }
    case "updateUser": {
      return [param("id", conductorErrors.err1).exists().isUUID()];
    }
    case "updateUserAdminRole": {
      return [
        param("id", conductorErrors.err1).exists().isUUID(),
        param("orgId", conductorErrors.err1).exists().isInt(),
        body("admin_role", conductorErrors.err1).exists().isString()
      ];
    }
    case "updateUserAcademyOnlineAccess": {
      return [
        param("id", conductorErrors.err1).exists().isUUID(),
        body("academy_online", conductorErrors.err1).exists().isInt({ min: 0, max: 4 }),
        body("academy_online_expires_in_days", conductorErrors.err1).exists().isInt({ min: 0, max: 730 }),
      ];
    }
    case "changeUserEmail": {
      return [
        param("id", conductorErrors.err1).exists().isUUID(),
        body("email", conductorErrors.err1).exists().isEmail(),
      ];
    }
    case "getOrgs": {
      return [
        param("activePage", conductorErrors.err1).optional().isInt(),
        param("limit", conductorErrors.err1).optional().isInt(),
        param("query", conductorErrors.err1).optional().isString(),
      ];
    }
    case "getOrg": {
      return [param("orgId", conductorErrors.err1).exists().isInt()];
    }
    case "updateOrg": {
      return [
        param("orgId", conductorErrors.err1).exists().isInt(),
      ];
    }
    case "deleteOrg": {
      return [param("orgId", conductorErrors.err1).exists().isInt()];
    }
    case "createOrg": {
      return [
        body("name", conductorErrors.err1).exists().isString(),
        body("logo", conductorErrors.err1).optional().isString(),
      ];
    }
    case "getOrgAdmins": {
      return [param("orgId", conductorErrors.err1).exists().isInt()];
    }
    case "createSystem": {
      return [
        body("name", conductorErrors.err1).exists().isString(),
        body("logo", conductorErrors.err1).optional().isString(),
      ];
    }
    case "getSystem": {
      return [param("systemId", conductorErrors.err1).exists().isInt()];
    }
    case "updateSystem": {
      return [
        param("systemId", conductorErrors.err1).exists().isInt(),
        body("name", conductorErrors.err1).optional().isString(),
        body("logo", conductorErrors.err1).optional().isString(),
      ];
    }
    case "disableUser": {
      return [
        param("id", conductorErrors.err1).exists().isUUID(),
        body("reason", conductorErrors.err1).optional().isString(),
      ];
    }
    case "reEnableUser": {
      return [
        param("id", conductorErrors.err1).exists().isUUID(),
      ];
    }
    case "getADAPTOrgs": {
      return [
        param("activePage", conductorErrors.err1).optional().isInt(),
        param("limit", conductorErrors.err1).optional().isInt(),
        param("query", conductorErrors.err1).optional().isString(),
      ];
    }
    case "getVerificationRequest": {
      return [param("id", conductorErrors.err1).exists().isString()];
    }
    case "updateVerificationRequest": {
      return [
        param("id", conductorErrors.err1).exists().isString(),
        body("request", conductorErrors.err1).exists().isObject(),
      ];
    }
  }
}

export default {
  getUsers,
  getUser,
  getUserAppLicenses,
  getUserApplications,
  checkUserApplicationAccess,
  checkUsersApplicationAccess,
  checkUserApplicationAccessInternal,
  _getUserOrgsRaw,
  getUserOrgs,
  _getMultipleUsersOrgs,
  addUserApplications,
  getAppLicenses,
  grantAppLicense,
  revokeAppLicense,
  bulkGenerateAccessCodes,
  deleteUserApplication,
  addUserOrgs,
  deleteUserOrg,
  _generateAccessCode,
  _autoDeliverDigitalProduct,
  getApplicationsPriveledged,
  getApplicationsPublic,
  getApplicationById,
  getOrgs,
  getOrg,
  updateOrg,
  createOrg,
  deleteOrg,
  getOrgAdmins,
  getADAPTOrgs,
  getSystems,
  deleteSystem,
  getSystem,
  updateSystem,
  createSystem,
  getServices,
  updateService,
  getVerificationRequests,
  getVerificationRequest,
  updateVerificationRequest,
  updateUser,
  updateUserAcademyOnlineAccess,
  updateUserAdminRole,
  changeUserEmail,
  changeUserPassword,
  processNewUserWebhookEvent,
  processLibraryAccessWebhookEvent,
  processVerificationStatusUpdateWebook,
  getLicenses,
  validate,
  getUserNotes,
  createUserNote,
  updateUserNote,
  deleteUserNote,
  disableUser,
  reEnableUser,
  deleteUser,
  processUserLifecycleEventWebhook,
};
