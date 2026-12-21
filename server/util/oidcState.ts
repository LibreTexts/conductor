export type OIDCState = {
  state: string;
  orgID?: string;
  redirectURI?: string;
};

function parse(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Checks the OIDC callback's `state` query param against the base64 state cookie set by initLogin.
 * Returns the cookie's state (server-set, so trusted for orgID/redirectURI) on a match, else null.
 */
export function verifyOIDCState(
  stateQuery: unknown,
  stateCookieB64: unknown
): OIDCState | null {
  if (typeof stateQuery !== "string" || typeof stateCookieB64 !== "string") {
    return null;
  }
  const query = parse(stateQuery);
  const cookie = parse(Buffer.from(stateCookieB64, "base64").toString());
  if (
    typeof cookie?.state !== "string" ||
    !cookie.state ||
    query?.state !== cookie.state
  ) {
    return null;
  }
  return cookie as OIDCState;
}
