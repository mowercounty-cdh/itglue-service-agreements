import { createRemoteJWKSet, jwtVerify } from "jose";

export class HttpError extends Error {
  constructor(status, message, detail) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

const jwksByTenant = new Map();

function jwksFor(tenantId) {
  let set = jwksByTenant.get(tenantId);
  if (!set) {
    set = createRemoteJWKSet(
      new URL(`https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`),
      { cooldownDuration: 30_000, cacheMaxAge: 600_000 }
    );
    jwksByTenant.set(tenantId, set);
  }
  return set;
}

/**
 * Validates the Entra ID bearer token on the request and returns the user.
 * Accepts both v1 and v2 token formats for this app registration.
 */
export async function authenticate(request, env) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new HttpError(401, "Sign-in required", "Missing bearer token");

  const tenant = env.ENTRA_TENANT_ID;
  const clientId = env.ENTRA_CLIENT_ID;
  if (!tenant || !clientId) throw new HttpError(500, "Server misconfigured", "ENTRA_TENANT_ID / ENTRA_CLIENT_ID not set");

  let payload;
  try {
    ({ payload } = await jwtVerify(match[1], jwksFor(tenant), {
      issuer: [
        `https://login.microsoftonline.com/${tenant}/v2.0`,
        `https://sts.windows.net/${tenant}/`,
      ],
      audience: [clientId, `api://${clientId}`],
      clockTolerance: 60,
    }));
  } catch (err) {
    throw new HttpError(401, "Sign-in required", `Token rejected: ${err.code || err.message}`);
  }

  if (payload.tid !== tenant) throw new HttpError(403, "Wrong tenant");

  const scopes = String(payload.scp || "").split(" ").filter(Boolean);
  if (!scopes.includes("access_as_user")) {
    throw new HttpError(403, "Token missing the access_as_user scope");
  }

  const groups = Array.isArray(payload.groups) ? payload.groups : [];
  if (env.ALLOWED_GROUP_ID && !groups.includes(env.ALLOWED_GROUP_ID)) {
    throw new HttpError(403, "You are not in the group allowed to upload service agreements");
  }

  return {
    oid: payload.oid,
    name: payload.name || "",
    upn: payload.preferred_username || payload.upn || payload.unique_name || "",
    groups,
  };
}

/**
 * Departments the user may upload to, or null when unrestricted.
 */
export function allowedDepartments(user, env) {
  if (!env.DEPARTMENT_GROUP_MAP) return null;
  let map;
  try {
    map = JSON.parse(env.DEPARTMENT_GROUP_MAP);
  } catch {
    throw new HttpError(500, "Server misconfigured", "DEPARTMENT_GROUP_MAP is not valid JSON");
  }
  const allowed = new Set();
  for (const groupId of user.groups) {
    const v = map[groupId];
    if (!v) continue;
    for (const d of Array.isArray(v) ? v : [v]) allowed.add(d);
  }
  return [...allowed];
}
