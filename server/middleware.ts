import { withEndpointValidator } from "./mcp/endpoint-metadata.js";
//
// LibreTexts Conductor
// middleware.js
//

"use strict";
import logger from "./logger.js";
import express, { NextFunction, Request, Response } from "express";
import { validationResult } from "express-validator";
import conductorErrors from "./conductor-errors.js";
import { ZodObject } from "zod";
import authAPI, { COOKIE_NAMES } from "./api/auth.js";
import {
  TypedReqBodyWithUser,
  TypedReqParamsAndBodyWithUser,
  TypedReqParamsAndQueryWithUser,
  TypedReqParamsWithUser,
  TypedReqQueryWithUser,
  TypedReqUser,
  TypedReqWithUser,
} from "./types/Express.js";
import SupportTicket from "./models/supporticket.js";
import User from "./models/user.js";
import { extractZodErrorMessages } from "./api/validators/misc.js";
import { jwtVerify } from "jose";
import CentralIdentityService from "./api/services/central-identity-service.js";

/**
 * Checks the results of the validation stage for an API route.
 * If there are no errors, the chain continues; otherwise, return an
 * error and the array of validation errors.
 * @param {Object} req    - the route request object
 * @param {Object} res    - the route response object
 * @param {function} next - the route's next middleware function to be ran
 */
const checkValidationErrors = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const validationErrors = validationResult(req);
  if (validationErrors.isEmpty()) {
    next();
  } else {
    return res.status(400).send({
      err: true,
      errMsg: conductorErrors.err2,
      errors: validationErrors.array(),
    });
  }
};

/**
 * Checks that the route is being run on a LibreCommons server,
 * verified via an environment variable.
 * @param {object} req - The Express.js request object.
 * @param {object} res - The Express.js response object.
 * @param {function} next - The next function in the middleware chain.
 */
const checkLibreCommons = (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  if (process.env.ORG_ID === "libretexts") return next();
  else {
    return res.status(403).send({
      err: true,
      msg: conductorErrors.err4,
    });
  }
};

/**
 * Verifies that a request has provided a valid key from the LibreTexts API.
 * @param {object} req - The Express.js request object.
 * @param {object} res - The Express.js response object.
 * @param {function} next - The next function in the middleware chain.
 */
const checkLibreAPIKey = (req: Request, res: Response, next: NextFunction) => {
  if (typeof req.headers?.authorization === "string") {
    const foundToken = req.headers.authorization.replace("Bearer ", "");
    if (!process.env.LIBRE_API_KEY || process.env.LIBRE_API_KEY.length === 0) {
      return res.status(500).send({ errMsg: conductorErrors.err6 });
    }
    if (process.env.LIBRE_API_KEY === foundToken) return next();
  }
  return res.status(401).send({ errMsg: conductorErrors.err5 });
};

/**
 * Verifies that a request has provided a valid key from an EventBridge event.
 * @param {object} req - The Express.js request object.
 * @param {object} res - The Express.js response object.
 * @param {function} next - The next function in the middleware chain.
 */
const checkEventBridgeAPIKey = (req: Request, res: Response, next: NextFunction) => {
  if (typeof req.headers?.authorization === "string") {
    const foundToken = req.headers.authorization.replace("Bearer ", "");
    if (!process.env.EVENT_BRIDGE_API_KEY || process.env.EVENT_BRIDGE_API_KEY.length === 0) {
      return res.status(500).send({ errMsg: conductorErrors.err6 });
    }
    if (process.env.EVENT_BRIDGE_API_KEY === foundToken) return next();
  }
  return res.status(401).send({ errMsg: conductorErrors.err5 });
};

/**
 * Verifies that a request has provided a valid key from a Shapeshift webhook.
 * @param {object} req - The Express.js request object.
 * @param {object} res - The Express.js response object.
 * @param {function} next - The next function in the middleware chain.
 */
const checkShapeshiftWebhookKey = (req: Request, res: Response, next: NextFunction) => {
  if (typeof req.headers?.authorization === "string") {
    const foundToken = req.headers.authorization.replace("Bearer ", "");
    if (!process.env.SHAPESHIFT_WEBHOOK_KEY || process.env.SHAPESHIFT_WEBHOOK_KEY.length === 0) {
      return res.status(500).send({ errMsg: conductorErrors.err6 });
    }
    if (process.env.SHAPESHIFT_WEBHOOK_KEY === foundToken) return next();
  }
  return res.status(401).send({ errMsg: conductorErrors.err5 });
};

/**
 * Reconstructs the Authorization header from cookies, if not already present.
 *
 * @param {express.Request} req - Incoming request object.
 * @param {express.Response} res - Outgoing response object.
 * @param {express.NextFunction} next - Next middleware function to run.
 * @returns {express.NextFunction|express.Response} Invocation of the next middleware, or
 *  an error response.
 */
function authSanitizer(req: Request, _res: Response, next: NextFunction) {
  if (req.method !== "OPTIONS") {
    const { cookies } = req;
    if (
      !req.header("authorization") &&
      cookies[COOKIE_NAMES.ACCESS] &&
      cookies[COOKIE_NAMES.SIGNED]
    ) {
      req.headers.authorization = `${cookies[COOKIE_NAMES.ACCESS]}.${cookies[COOKIE_NAMES.SIGNED]}`;
    }
  }
  return next();
}

/**
 * Checks if a route is a member of an array of paths to exclude from the given middleware. If so,
 * the route continues its middleware chain, otherwise, the given middleware is activated.
 *
 * @param {string[]} paths - An array of paths to exclude from the middleware
 * @param {function} middleware  - The middleware function to execute if the path is not excluded.
 */
function middlewareFilter(
  paths: string[],
  middleware: (req: Request, res: Response, next: NextFunction) => void
) {
  return (req: any, res: any, next: any) => {
    if (paths.includes(req._parsedUrl.pathname)) {
      return next();
    }
    return middleware(req, res, next);
  };
}

/**
 * Checks if the server has been configured to use the Central Identity service.
 *
 * @param {express.Request} req
 * @param {express.Response} res
 * @param {express.NextFunction} next
 * @returns {express.NextFunction|express.Response} An invocation of the next middleware, or
 *  an error response.
 */
function checkCentralIdentityConfig(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const service = new CentralIdentityService();
  const configured = service.isConfigured();
  if (configured) return next();
  return res.status(500).send({
    err: true,
    errMsg: conductorErrors.err16,
  });
}

/**
 * Checks if a request passes a LibreOne API key check and is from a LibreTexts domain.
 *
 * @param {express.Request} req
 * @param {express.Response} res
 * @param {express.NextFunction} next
 * @returns {express.NextFunction|express.Response}
 */
function authLibreOneRequest(req: Request, res: Response, next: NextFunction) {
  const requestKey = req.get("Authorization")?.replace("Bearer ", "");
  if (!requestKey) return res.status(401).send("Unauthorized");
  const validKey =
    process.env.LIBREONE_API_KEY && requestKey === process.env.LIBREONE_API_KEY;
  if (!validKey) return res.status(401).send("Unauthorized");

  // Must originate from a LibreTexts domain in production
  if (
    process.env.NODE_ENV !== "development" &&
    (!req.get("origin") || !req.get("origin")?.endsWith("libretexts.org"))
  ) {
    return res.status(403).send("Forbidden");
  }
  next();
}

/**
 * Middleware to authenticate incoming webhook payloads for LibreOne lifecycle events.
 * This middleware verifies the bearer token in the Authorization header is a JWT signed
 * with the lifecycle webhook signing key (process.env.LIBREONE_LIFECYCLE_WEBHOOK_SIGNING_KEY).
 * If the verification fails, the middleware responds with a 401 Unauthorized status and does
 * not call the next handler. On successful verification, the middleware adds the verified
 * payload and protected header to the request body as `lifecycleWebhookPayload` and `lifecycleWebhookProtectedHeader`.
 * @param req 
 * @param res 
 * @param next 
 * @returns 
 */
async function authLibreOneLifecycleWebhook(req: Request, res: Response, next: NextFunction) {
  const bearerToken = req.get("Authorization")?.replace("Bearer ", "");
  if (!bearerToken) return res.status(401).send("Unauthorized");
  
  // Fail-closed if the signing key is not configured.
  const signingKey = process.env.LIBREONE_LIFECYCLE_WEBHOOK_SIGNING_KEY;
  if (!signingKey) return res.status(401).send("Unauthorized");

  // The bearer token is the payload JWT signed with the lifecycle webhook signing key.
  let payload, protectedHeader;
  try {
    const encodedSecret = new TextEncoder().encode(signingKey);
    const verified = await jwtVerify(bearerToken, encodedSecret);
    payload = verified.payload;
    protectedHeader = verified.protectedHeader;
  } catch (err) {
    return res.status(401).send("Unauthorized");
  }

  // Attach the verified payload and protected header to the body for downstream handlers
  req.body = {
    ...req.body,
    lifecycleWebhookPayload: payload,
    lifecycleWebhookProtectedHeader: protectedHeader,
  };

  next();
}


/**
 * Checks if a request is authorized to access a support ticket. The user can be authorized and have sufficient roles (or be the 'owner' of the ticket), or
 * the request can be authorized with a valid guestAccessKey.
 * @param {express.Request} req - The Express.js request object.
 * @param {express.Response} res - The Express.js response object.
 * @param {express.NextFunction} next - The next function in the middleware chain.
 * @returns {express.NextFunction|express.Response} An invocation of the next middleware, or an error response.
 */
const canAccessSupportTicket = async (
  req: TypedReqParamsAndQueryWithUser<{ uuid: string }, { accessKey?: string }>,
  res: Response,
  next: NextFunction
) => {
  try {
    // First check if the request is authorized with a valid accessKey
    // We check this first in case a user is logged in, but was added as a CC to the ticket and is accessing the ticket via the accessKey
    if (req.query && req.query.accessKey && req.params.uuid) {
      const ticket = await SupportTicket.findOne({
        uuid: { $eq: req.params.uuid },
      });

      if (!ticket || !ticket.uuid) {
        return res.status(404).send({
          err: true,
          errMsg: conductorErrors.err3,
        });
      }

      const availableAccessKeys = [
        ticket.guestAccessKey,
        ...(ticket.ccedEmails || []).map((email) => email.accessKey),
      ]

      if (availableAccessKeys.includes(req.query.accessKey)) {
        return next();
      }
    } else if (req.user && req.user.decoded.uuid) {
      const user = await User.findOne({ uuid: { $eq: req.user.decoded.uuid } });
      if (!user || !user.uuid) {
        throw new Error("unauthorized");
      }

      // Expose the loaded roles so downstream handlers (e.g. _isInternalSupportUser) can
      // reuse them instead of issuing another User.findOne for the same caller.
      if (user.roles !== undefined) {
        // @ts-ignore
        req.user.roles = user.roles;
      }

      // if the user object is present, check if the user has the support role (or is superadmin)
      const hasSupportRole = authAPI.checkHasRole(
        user,
        "libretexts",
        ["support", "harvester"],
        true
      );

      // if the user has the support role, allow access
      if (hasSupportRole) {
        return next();
      }

      // if the user does not have the support role, check if the user is the owner of the ticket
      if (req.params && req.params.uuid) {
        const ticket = await SupportTicket.findOne({
          uuid: { $eq: req.params.uuid },
          userUUID: { $eq: user.uuid },
        });

        // if the ticket is found and the user is the owner, allow access
        if (ticket && ticket.uuid) {
          return next();
        }

        throw new Error("unauthorized");
      }
    }

    // if neither the user object nor the accessKey is present, return unauthorized error
    throw new Error("unauthorized");
  } catch (err: any) {
    if (process.env.NODE_ENV === "development") {
      logger.error({ err }, "canAccessSupportTicket failed");
    }
    if (err.message === "unauthorized") {
      return res.status(401).send({
        err: true,
        errMsg: conductorErrors.err8,
      });
    }
    return res.status(400).send({
      err: true,
      errMsg: conductorErrors.err2,
    });
  }
};

/**
 * Privacy inquiries are support/superadmin only. Runs after the route's own auth check and only
 * narrows it, since harvesters pass that check. With allowRequester, the signed-in requester or a
 * valid access key (re-checked here) also passes; staff-only routes leave it off.
 */
const restrictPrivacyTicket = (allowRequester: boolean) => async (
  req: TypedReqParamsAndQueryWithUser<{ uuid: string }, { accessKey?: string }>,
  res: Response,
  next: NextFunction
) => {
  try {
    const ticket = await SupportTicket.findOne(
      { uuid: { $eq: req.params.uuid } },
      { privacy: 1, userUUID: 1, guestAccessKey: 1, ccedEmails: 1 },
    );
    if (!ticket?.privacy) return next();

    const accessKey = req.query?.accessKey;
    const accessKeys = [ticket.guestAccessKey, ...(ticket.ccedEmails ?? []).map((c) => c.accessKey)];
    if (allowRequester && accessKey && accessKeys.includes(accessKey)) return next();

    const callerUUID = req.user?.decoded?.uuid;
    const caller = callerUUID ? await User.findOne({ uuid: { $eq: callerUUID } }) : null;
    if (!caller) return res.status(403).send({ err: true, errMsg: conductorErrors.err8 });
    if (allowRequester && caller.uuid === ticket.userUUID) return next();
    if (authAPI.checkHasRole(caller, "libretexts", ["superadmin", "support"], true)) return next();

    return res.status(403).send({ err: true, errMsg: conductorErrors.err8 });
  } catch (err) {
    logger.error({ err }, "restrictPrivacyTicket failed");
    return res.status(500).send({ err: true, errMsg: conductorErrors.err6 });
  }
};

/**
 * Checks if the uuid in the request parameters is that of the calling user or if the user has the support role.
 * @param {express.Request} req - The Express.js request object.
 * @param {express.Response} res - The Express.js response object.
 * @param {express.NextFunction} next - The next function in the middleware chain.
 * @returns {express.NextFunction|express.Response} An invocation of the next middleware, or an error response.
 */
const isSelfOrSupport = async (
  req: TypedReqParamsWithUser<{ uuid: string }>,
  res: Response,
  next: NextFunction
) => {
  try {
    if (!req.params?.uuid) {
      throw new Error("badreq");
    }
    
    if (!req.user || !req.user.decoded || !req.user.decoded.uuid) {
      throw new Error("unauthorized");
    }

    const user = await User.findOne({ uuid: { $eq: req.user.decoded.uuid } });
    if (!user || !user.uuid) {
      throw new Error("unauthorized");
    }

    // if the user object is present, check if the user has the support role (or is superadmin)
    const hasSupportRole = authAPI.checkHasRole(
      user,
      "libretexts",
      "support",
      true
    );

    // if the user has the support role, allow access
    if (hasSupportRole) {
      return next();
    }

    // if the user does not have the support role, check if the calling user uuid matches the uuid in the request parameters
    if (req.params.uuid === req.user.decoded.uuid) {
      return next();
    }

    throw new Error("unauthorized"); // If the user is not the owner and does not have the support role, throw an error
  } catch (err: any) {
    if (process.env.NODE_ENV === "development") {
      logger.error({ err }, "isSelfOrSupport failed");
    }
    if (err.message === "unauthorized") {
      return res.status(401).send({
        err: true,
        errMsg: conductorErrors.err8,
      });
    }
    return res.status(400).send({
      err: true,
      errMsg: conductorErrors.err2,
    });
  }
};

/**
 * Reads the incoming request body as a Node.js readable stream — no size
 * ceiling — then parses it as JSON and assigns the result to `req.body`.
 *
 * Use this instead of the global `bodyParser.json()` on routes that must
 * accept arbitrarily large JSON payloads (e.g. remixer book-state save and
 * publish). The calling route must be excluded from the global body-parser
 * middleware so the stream is not consumed before this runs.
 */
const STREAM_JSON_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

const streamJsonBody = (req: Request, res: Response, next: NextFunction) => {
  if (!req.headers["content-type"]?.startsWith("application/json")) {
    return next();
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  // Single latch guaranteeing exactly one terminal action (a response OR
  // next()). Without it, `data` can fire multiple times before req.destroy()
  // takes effect, and destroy/end/error can overlap — each path would try to
  // send again on an already-flushed response, throwing ERR_HTTP_HEADERS_SENT
  // inside the event callback and crashing the process.
  let settled = false;

  const onData = (chunk: unknown) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string, "utf-8");
    totalBytes += buf.byteLength;
    if (totalBytes > STREAM_JSON_MAX_BYTES) {
      fail(413, "Request body exceeds the 5 MB limit");
      return;
    }
    chunks.push(buf);
  };

  const onEnd = () => {
    if (settled) return;
    settled = true;
    cleanup();
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
    } catch {
      if (!res.headersSent) {
        res.status(400).json({ err: true, errMsg: "Invalid or malformed JSON body" });
      }
      return;
    }
    req.body = parsed;
    next();
  };

  const onError = () => fail(400, "Error reading request body");

  // Detach only the consumption listeners on settle. The `error` listener must
  // stay attached until the request is fully torn down: fail() keeps `req`
  // alive to flush the response, and next() hands off to async downstream work
  // — in either window an unhandled 'error' (client abort, ECONNRESET) would be
  // rethrown as an uncaught exception and crash the process. onError is
  // idempotent under `settled`, so leaving it bound simply swallows late errors.
  function cleanup() {
    req.removeListener("data", onData);
    req.removeListener("end", onEnd);
  }

  function fail(status: number, errMsg: string) {
    if (settled) return;
    settled = true;
    cleanup();
    if (!res.headersSent) {
      res.status(status).json({ err: true, errMsg });
    }
    // Stop reading now, but defer socket teardown until the response has
    // flushed. req and res share one socket, so destroying it synchronously
    // would reset the connection before the client receives the error body.
    // writableFinished (not writableEnded) is only true once the bytes have
    // actually left for the socket.
    req.pause();
    if (res.writableFinished) {
      req.destroy();
    } else {
      res.once("finish", () => req.destroy());
      res.once("close", () => req.destroy());
    }
  }

  req.on("data", onData);
  req.on("end", onEnd);
  req.on("error", onError);
};

const validateZod = (schema: ZodObject<any>) => {
  return withEndpointValidator(async (req: Request, res: Response, next: NextFunction) => {
    let validationErrors: string[] = [];
    try {
      const validationRes = await schema.safeParseAsync({
        body: req.body,
        query: req.query,
        params: req.params,
      });


      if (!validationRes.success) {
        validationErrors = extractZodErrorMessages(validationRes.error);
        if (process.env.NODE_ENV === "development") {
          logger.error({ err: validationRes.error }, "validateZod failed");
        }
        throw new Error("Validation failed");
      }

      // Assign the validated/transformed data back to req
      req.body = validationRes.data.body;
      req.query = validationRes.data.query as typeof req.query;
      req.params = validationRes.data.params as typeof req.params;

      next();
    } catch (err) {
      return res.status(400).send({
        err: true,
        errMsg: conductorErrors.err2 + ": " + validationErrors.join(", "),
      });
    }
  }, { zodSchema: schema });
};

export default {
  checkValidationErrors,
  checkLibreCommons,
  checkLibreAPIKey,
  checkEventBridgeAPIKey,
  checkShapeshiftWebhookKey,
  authSanitizer,
  middlewareFilter,
  checkCentralIdentityConfig,
  authLibreOneRequest,
  authLibreOneLifecycleWebhook,
  canAccessSupportTicket,
  restrictPrivacyTicket,
  isSelfOrSupport,
  streamJsonBody,
  validateZod,
};
