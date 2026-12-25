import type { HappyViewSession } from "@happyview/oauth-client";
import { AdminError, type Credentials } from "../admin.ts";
import type { HappyViewMcpClient } from "./client.ts";
import type { SessionStorage } from "./store.ts";

/**
 * The running server's sign-in: read once, and read again when a call is
 * refused, so `happyview-mcp login` in another terminal takes effect
 * without a restart.
 */
export class SignIn {
  readonly #client: HappyViewMcpClient;
  readonly #storage: SessionStorage;
  readonly #url: string;
  #signed: Promise<HappyViewSession> | undefined;

  constructor(client: HappyViewMcpClient, storage: SessionStorage, url: string) {
    this.#client = client;
    this.#storage = storage;
    this.#url = url;
  }

  current(): Promise<HappyViewSession> {
    if (!this.#signed) {
      const signed = this.#client.signedIn().then((s) => {
        if (!s)
          throw new AdminError(
            "AuthRequired",
            `Not signed in to ${this.#url}. Run \`happyview-mcp login <handle> --url ${this.#url}\`.`,
            undefined,
            false,
          );
        return s;
      });
      this.#signed = signed;
      signed.catch(() => {
        if (this.#signed === signed) this.#signed = undefined;
      });
    }
    return this.#signed;
  }

  /** Whether a different sign-in is now stored, and if so, switches to it. */
  async renew(): Promise<boolean> {
    if (!(await this.#storage.reload())) return false;
    this.#signed = undefined;
    return (await this.current().catch(() => null)) !== null;
  }
}

/** A signed-in admin's DPoP session, which signs and sends each request itself. */
export function sessionCredentials(signIn: SignIn): Credentials {
  return {
    headers: async () => {
      await signIn.current();
      return {};
    },
    send: async (url, init) => (await signIn.current()).fetchHandler(url.href, init),
    renew: () => signIn.renew(),
  };
}
