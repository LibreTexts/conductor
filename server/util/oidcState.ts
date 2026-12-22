import { jwtVerify, SignJWT } from "jose";

export type OIDCState = {
  state: string;
  orgID?: string;
  redirectURI?: string;
};

// Distinct audience so a state token never verifies as a session JWT (or vice versa).
const AUDIENCE = "conductor-oidc-state";

/**
 * Signs the OIDC state for the state cookie. The initiating instance and the callback
 * instance must share the secret, since campus instances route through a shared callback host.
 */
export async function signOIDCState(
  state: OIDCState,
  secret: Uint8Array
): Promise<string> {
  return new SignJWT({ ...state })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(secret);
}

/**
 * Checks the OIDC callback's `state` query param against the signed state cookie set by initLogin.
 * Returns the cookie's state on a match, else null. The signature makes orgID trustworthy.
 * Callers must still validate redirectURI against the redirect allowlist.
 */
export async function verifyOIDCState(
  stateQuery: unknown,
  stateCookie: unknown,
  secret: Uint8Array
): Promise<OIDCState | null> {
  if (typeof stateQuery !== "string" || typeof stateCookie !== "string") {
    return null;
  }
  let query: unknown;
  let cookie: Record<string, unknown>;
  try {
    query = JSON.parse(stateQuery);
    ({ payload: cookie } = await jwtVerify(stateCookie, secret, {
      audience: AUDIENCE,
      algorithms: ["HS256"],
    }));
  } catch {
    return null;
  }
  const { state, orgID, redirectURI } = cookie;
  if (
    typeof state !== "string" ||
    !state ||
    (query as { state?: unknown } | null)?.state !== state ||
    (orgID !== undefined && typeof orgID !== "string") ||
    (redirectURI !== undefined && typeof redirectURI !== "string")
  ) {
    return null;
  }
  return { state, orgID, redirectURI };
}
