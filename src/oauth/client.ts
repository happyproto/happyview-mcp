import type { HappyViewSession, RegisterSessionParams } from "@happyview/oauth-client";
import { HappyViewNodeClient, type HappyViewNodeClientOptions } from "@happyview/oauth-client-node";

/** The client every HappyView instance builds in for this server. */
export const DEFAULT_CLIENT_KEY = "hvc_happyview_mcp";
export const DEFAULT_CLIENT_ID = "https://happyview.dev/oauth/mcp/client-metadata.json";
export const SCOPES = "atproto include:dev.happyview.adminFull";

const SIGNED_IN = "happyview-mcp:did";

export type McpClientOptions = Omit<HappyViewNodeClientOptions, "redirectUri" | "scopes">;

/**
 * HappyView's OAuth client, checking that the token the PDS issued names the
 * account that signed in before the session is registered with the instance.
 */
export class HappyViewMcpClient extends HappyViewNodeClient {
  readonly #storage: HappyViewNodeClientOptions["storage"];
  #tokenSub: string | undefined;

  constructor(options: McpClientOptions) {
    const base = options.fetch ?? fetch;
    const watched = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await base(input, init);
      if (
        init?.method === "POST" &&
        response.ok &&
        String(init.body ?? "").includes("grant_type=authorization_code")
      ) {
        const tokens = (await response
          .clone()
          .json()
          .catch(() => ({}))) as { sub?: unknown };
        this.#tokenSub = typeof tokens.sub === "string" ? tokens.sub : undefined;
      }
      return response;
    }) as typeof fetch;
    super({
      ...options,
      redirectUri: "http://127.0.0.1/oauth/callback",
      scopes: SCOPES,
      fetch: watched,
    });
    this.#storage = options.storage;
  }

  override async registerSession(params: RegisterSessionParams): Promise<HappyViewSession> {
    const sub = this.#tokenSub;
    this.#tokenSub = undefined;
    if (sub !== params.did)
      throw new Error(
        `The PDS issued a token for ${sub ?? "no account"} instead of ${params.did}. Nothing was saved.`,
      );
    return super.registerSession(params);
  }

  /** The authorization server a sign-in in progress went to, to check the response's `iss` against. */
  async pendingIssuer(state: string): Promise<string | undefined> {
    const raw = await this.#storage.get(`pending-auth:${state}`);
    if (!raw) return undefined;
    const issuer: unknown = (JSON.parse(raw) as { issuer?: unknown }).issuer;
    return typeof issuer === "string" ? issuer : undefined;
  }

  /** Drops what a sign-in in progress stored, whether or not it finished. */
  async forgetPending(state: string): Promise<void> {
    const raw = await this.#storage.get(`pending-auth:${state}`);
    const authUrl: unknown = raw ? (JSON.parse(raw) as { authUrl?: unknown }).authUrl : undefined;
    if (typeof authUrl === "string") await this.#storage.delete(`pending-auth-url:${authUrl}`);
    await this.#storage.delete(`pending-auth:${state}`);
  }

  /** After `callback`: remembers whose session this server uses. */
  async keep(session: HappyViewSession): Promise<HappyViewSession> {
    await this.#storage.set(SIGNED_IN, session.did);
    return session;
  }

  /** The stored sign-in, or null when there's none. */
  async signedIn(): Promise<HappyViewSession | null> {
    const did = await this.#storage.get(SIGNED_IN);
    return did ? this.restore(did) : null;
  }
}
