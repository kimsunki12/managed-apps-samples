import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import type { AppConfig } from "../config.js";

export interface UserIdentity {
  token: string;
  tenantId: string;
  objectId?: string;
  upn?: string;
  name?: string;
  scopes: string[];
  clientId?: string;
  expiresAt?: number;
}

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly error: "invalid_token" | "insufficient_scope" = "invalid_token",
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export type TokenValidator = (token: string) => Promise<UserIdentity>;

/**
 * Validates Entra ID v1/v2 access tokens issued for this MCP server's app registration.
 * Supports multi-tenant apps: issuer is checked against the token's own `tid` (optionally allow-listed).
 */
export function createTokenValidator(cfg: AppConfig["auth"], keys?: JWTVerifyGetKey): TokenValidator {
  const jwks = keys ?? createRemoteJWKSet(new URL(`${cfg.authorityHost}/common/discovery/v2.0/keys`));
  const stsHost = "https://sts.windows.net";
  return async (token: string) => {
    let payload: JWTPayload & Record<string, any>;
    try {
      ({ payload } = await jwtVerify(token, jwks, { audience: cfg.audiences, clockTolerance: 60 }));
    } catch (err) {
      throw new AuthError(`Invalid access token: ${(err as Error).message}`);
    }
    const tid = payload.tid as string | undefined;
    if (!tid) throw new AuthError("Token has no tenant (tid) claim.");
    const validIssuers = [`${cfg.authorityHost}/${tid}/v2.0`, `${stsHost}/${tid}/`];
    if (!payload.iss || !validIssuers.includes(payload.iss)) throw new AuthError("Token issuer is not trusted.");
    if (cfg.allowedTenantIds.length && !cfg.allowedTenantIds.includes(tid)) {
      throw new AuthError("This tenant is not allowed to use this server.");
    }
    const scopes = typeof payload.scp === "string" ? payload.scp.split(" ") : [];
    if (cfg.requiredScope && !scopes.includes(cfg.requiredScope)) {
      throw new AuthError(`Token is missing the '${cfg.requiredScope}' delegated scope.`, "insufficient_scope");
    }
    return {
      token,
      tenantId: tid,
      objectId: payload.oid,
      upn: payload.preferred_username ?? payload.upn,
      name: payload.name,
      scopes,
      clientId: payload.azp ?? payload.appid,
      expiresAt: payload.exp,
    };
  };
}

export function extractBearer(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m?.[1]?.trim() || undefined;
}
