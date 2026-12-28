import { ConfidentialClientApplication } from "@azure/msal-node";
import type { AppConfig } from "../config.js";
import { EngageError } from "../engage/client.js";
import type { TokenProvider } from "../engage/restClient.js";
import type { UserIdentity } from "./tokenValidator.js";

/**
 * Exchanges the caller's access token for downstream (Viva Engage / Graph) tokens using the
 * OAuth 2.0 On-Behalf-Of flow. One MSAL app per tenant; MSAL caches OBO results in memory.
 */
export class OboTokenService {
  private readonly apps = new Map<string, ConfidentialClientApplication>();

  constructor(private readonly cfg: AppConfig) {}

  private app(tenantId: string): ConfidentialClientApplication {
    let app = this.apps.get(tenantId);
    if (!app) {
      app = new ConfidentialClientApplication({
        auth: {
          clientId: this.cfg.auth.clientId,
          clientSecret: this.cfg.auth.clientSecret,
          authority: `${this.cfg.auth.authorityHost}/${tenantId}`,
        },
      });
      this.apps.set(tenantId, app);
    }
    return app;
  }

  providerFor(user: UserIdentity): TokenProvider {
    return async (resource) => {
      const scope = resource === "graph" ? this.cfg.engage.graphScope : this.cfg.engage.yammerScope;
      try {
        const result = await this.app(user.tenantId).acquireTokenOnBehalfOf({
          oboAssertion: user.token,
          scopes: [scope],
        });
        if (!result?.accessToken) throw new Error("empty token response");
        return result.accessToken;
      } catch (err: any) {
        const code: string = err?.errorCode ?? "";
        if (/consent|interaction_required|invalid_grant/i.test(`${code} ${err?.message}`)) {
          throw new EngageError(
            `Permission to access ${resource === "graph" ? "Microsoft Graph" : "Viva Engage"} has not been granted. An administrator must grant consent for the app's delegated permissions.`,
            401,
            "consent_required",
          );
        }
        throw new EngageError(`Could not obtain a ${resource} token: ${err?.message ?? err}`, 502, "obo_failed");
      }
    };
  }
}
