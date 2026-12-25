import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AdminClient, AdminError, Limiter } from "../src/admin.ts";
import { DEFAULT_CLIENT_KEY, HappyViewMcpClient, SCOPES } from "../src/oauth/client.ts";
import { browserCommand, login } from "../src/oauth/login.ts";
import { SignIn, sessionCredentials } from "../src/oauth/session.ts";
import { fileStore, type SecretStore, SessionStorage } from "../src/oauth/store.ts";

const INSTANCE = "https://hv.example.test";
const PDS = "https://pds.example.test";
const HANDLE = "fixture-hvmcp.example.com";
const DID = "did:plc:fixtureuseraaaaaaaaaaaaa";

function memoryStore(): SecretStore & { held: Map<string, string> } {
  const held = new Map<string, string>();
  return {
    held,
    where: "memory",
    get: async (k) => held.get(k) ?? null,
    set: async (k, v) => void held.set(k, v),
    delete: async (k) => void held.delete(k),
  };
}

async function privateJwk(): Promise<JsonWebKey> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  return crypto.subtle.exportKey("jwk", pair.privateKey);
}

/** A PDS, its authorization server, and a HappyView instance, for one sign-in. */
async function network(iss = PDS, sub = DID) {
  const provisioned = await privateJwk();
  const realFetch = globalThis.fetch;
  const seen: {
    registration?: Record<string, unknown>;
    par?: URLSearchParams;
    page?: Promise<string>;
    stray?: Promise<number>;
  } = {};
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const fetchFn = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === "127.0.0.1") return realFetch(input, init);
    const body = init?.body === undefined ? "" : String(init.body);
    switch (`${url.origin}${decodeURIComponent(url.pathname)}`) {
      case "https://dns.google/resolve":
        return json({
          Status: 0,
          Answer: [{ name: `_atproto.${HANDLE}.`, type: 16, TTL: 300, data: `"did=${DID}"` }],
        });
      case `https://${HANDLE}/.well-known/atproto-did`:
        return new Response(DID);
      case `https://plc.directory/${DID}`:
        return json({
          "@context": ["https://www.w3.org/ns/did/v1"],
          id: DID,
          alsoKnownAs: [`at://${HANDLE}`],
          verificationMethod: [],
          service: [
            { id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS },
          ],
        });
      case `${PDS}/.well-known/oauth-protected-resource`:
        return json({ resource: PDS, authorization_servers: [PDS] });
      case `${PDS}/.well-known/oauth-authorization-server`:
        return json({
          issuer: PDS,
          authorization_endpoint: `${PDS}/oauth/authorize`,
          token_endpoint: `${PDS}/oauth/token`,
          pushed_authorization_request_endpoint: `${PDS}/oauth/par`,
        });
      case `${INSTANCE}/oauth/dpop-keys`:
        return json({ provision_id: "prov-1", dpop_key: provisioned, confidential: false });
      case `${PDS}/oauth/par`:
        seen.par = new URLSearchParams(body);
        return json({ request_uri: "urn:request:1" }, 201);
      case `${PDS}/oauth/token`:
        return json({
          access_token: "at-1",
          refresh_token: "rt-1",
          scope: SCOPES,
          sub,
          token_type: "DPoP",
        });
      case `${INSTANCE}/oauth/sessions`:
        seen.registration = JSON.parse(body);
        return json({ session_id: "s1", did: DID, scopes: SCOPES.split(" ") });
    }
    return json({ error: "NotFound", message: `${url}` }, 404);
  }) as typeof fetch;

  const store = memoryStore();
  const client = new HappyViewMcpClient({
    instanceUrl: INSTANCE,
    clientKey: DEFAULT_CLIENT_KEY,
    clientId: "https://client.example.test/metadata.json",
    storage: new SessionStorage(store, INSTANCE),
    fetch: fetchFn,
  });
  const browser = (shown: string) => {
    expect(shown).toContain(`${PDS}/oauth/authorize?`);
    const back = new URL(seen.par!.get("redirect_uri")!);
    back.searchParams.set("code", "code-1");
    back.searchParams.set("state", seen.par!.get("state")!);
    back.searchParams.set("iss", iss);
    const stray = new URL(back);
    stray.searchParams.set("state", "not-this-sign-in");
    seen.stray = realFetch(stray).then((r) => r.status);
    seen.page = seen.stray.then(() => realFetch(back).then((r) => r.text()));
  };
  return { client, store, seen, browser };
}

/** What `happyview-mcp login` leaves in storage, written the way another process would. */
async function signInAs(storage: SessionStorage, token: string) {
  await storage.set(
    `happyview:session:${DID}`,
    JSON.stringify({
      did: DID,
      dpopKey: await privateJwk(),
      accessToken: token,
      clientKey: DEFAULT_CLIENT_KEY,
      instanceUrl: INSTANCE,
    }),
  );
  await storage.set("happyview-mcp:did", DID);
}

describe("login", () => {
  it("signs in through the instance, asking for the admin permission set", async () => {
    const { client, store, seen, browser } = await network();
    const session = await login(client, {
      handle: `@${HANDLE}`,
      openBrowser: false,
      showUrl: browser,
    });
    expect(session.did).toBe(DID);
    expect(seen.par!.get("scope")).toBe(SCOPES);
    expect(seen.par!.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
    expect(seen.registration).toMatchObject({ did: DID });

    expect((await client.signedIn())?.did).toBe(DID);
    expect(store.held.size).toBe(1);
    expect(await seen.stray).toBe(404);
    expect(await seen.page).toContain("You're signed in to the HappyView MCP server.");
    const keys = Object.keys(JSON.parse(store.held.get(INSTANCE)!));
    expect(keys.filter((k) => k.startsWith("pending-auth"))).toEqual([]);
  });

  it("refuses a response from another authorization server", async () => {
    const { client, seen, store, browser } = await network("https://evil.example.test");
    await expect(
      login(client, { handle: HANDLE, openBrowser: false, showUrl: browser }),
    ).rejects.toThrow("came from https://evil.example.test, not https://pds.example.test");
    expect(seen.registration).toBeUndefined();
    expect(await seen.page).toContain("Sign-in wasn't completed.");
    const keys = Object.keys(JSON.parse(store.held.get(INSTANCE) ?? "{}"));
    expect(keys.filter((k) => k.startsWith("pending-auth"))).toEqual([]);
  });

  it("refuses a token issued for another account", async () => {
    const { client, seen, browser } = await network(PDS, "did:plc:otheraccountaaaaaaaaaaaa");
    await expect(
      login(client, { handle: HANDLE, openBrowser: false, showUrl: browser }),
    ).rejects.toThrow("issued a token for did:plc:otheraccountaaaaaaaaaaaa instead of");
    expect(seen.registration).toBeUndefined();
  });

  it("opens only https pages, or pages on this machine, and never through a shell", () => {
    const url = "https://pds.example.test/oauth/authorize?a=1&b=2";
    expect(browserCommand(url, "win32")).toEqual([
      "rundll32",
      ["url.dll,FileProtocolHandler", url],
    ]);
    expect(browserCommand(url, "darwin")).toEqual(["open", [url]]);
    expect(browserCommand(url, "linux")).toEqual(["xdg-open", [url]]);
    for (const bad of ["http://pds.example.test/", "file:///etc/passwd", "javascript:alert(1)"])
      expect(() => browserCommand(bad, "win32"), bad).toThrow();
  });
});

describe("the admin API with a session", () => {
  function adminWith(store: SecretStore, fetchFn: typeof fetch) {
    const storage = new SessionStorage(store, INSTANCE);
    const client = new HappyViewMcpClient({
      instanceUrl: INSTANCE,
      clientKey: DEFAULT_CLIENT_KEY,
      clientId: "https://client.example.test/metadata.json",
      storage,
      fetch: fetchFn,
    });
    return new AdminClient({
      url: INSTANCE,
      credentials: sessionCredentials(new SignIn(client, storage, INSTANCE)),
      limiter: new Limiter(1),
    });
  }

  it("sends DPoP-bound requests under the built-in client's key", async () => {
    const store = memoryStore();
    await signInAs(new SessionStorage(store, INSTANCE), "at-1");
    const sent: Headers[] = [];
    const admin = adminWith(store, (async (_input: URL | RequestInfo, init?: RequestInit) => {
      sent.push(new Headers(init?.headers as HeadersInit));
      return Response.json({ ok: true });
    }) as typeof fetch);
    expect(await admin.send({ method: "GET", path: "/stats" })).toEqual({ ok: true });
    expect(sent[0]!.get("authorization")).toBe("DPoP at-1");
    expect(sent[0]!.get("x-client-key")).toBe(DEFAULT_CLIENT_KEY);
    expect(sent[0]!.get("dpop")).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it("says how to sign in when nobody has", async () => {
    const admin = adminWith(memoryStore(), (async () => Response.json({})) as typeof fetch);
    const error = await admin.send({ method: "GET", path: "/stats" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdminError);
    expect((error as AdminError).code).toBe("AuthRequired");
    expect((error as AdminError).message).toContain(
      `happyview-mcp login <handle> --url ${INSTANCE}`,
    );
  });

  it("switches to a sign-in made in another process when a call is refused", async () => {
    const store = memoryStore();
    const other = new SessionStorage(store, INSTANCE);
    await signInAs(other, "old");
    const tokens: string[] = [];
    const admin = adminWith(store, (async (_input: URL | RequestInfo, init?: RequestInit) => {
      const auth = new Headers(init?.headers as HeadersInit).get("authorization") ?? "";
      tokens.push(auth);
      if (auth === "DPoP old") await signInAs(other, "new");
      return auth === "DPoP new"
        ? Response.json({ ok: true })
        : Response.json({ error: "AuthRequired", message: "Session revoked." }, { status: 401 });
    }) as typeof fetch);
    expect(await admin.send({ method: "GET", path: "/stats" })).toEqual({ ok: true });
    expect(tokens).toEqual(["DPoP old", "DPoP new"]);
  });
});

describe("session storage", () => {
  it("keeps entries another process wrote since this one read", async () => {
    const store = memoryStore();
    const mine = new SessionStorage(store, INSTANCE);
    const theirs = new SessionStorage(store, INSTANCE);
    expect(await mine.get("a")).toBeNull();
    await theirs.set("b", "2");
    await mine.set("a", "1");
    expect(JSON.parse(store.held.get(INSTANCE)!)).toEqual({ a: "1", b: "2" });
  });

  it("keeps everything in one secret, in a file only its owner can read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hvmcp-"));
    try {
      const store = fileStore(join(dir, "config"));
      const storage = new SessionStorage(store, INSTANCE);
      await storage.set("a", "1");
      await storage.delete("a");
      await storage.set("b", "2");
      expect(await new SessionStorage(store, INSTANCE).get("b")).toBe("2");
      const file = join(
        dir,
        "config",
        `session-${Buffer.from(INSTANCE).toString("base64url")}.json`,
      );
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(join(dir, "config"))).mode & 0o777).toBe(0o700);
      await storage.clear();
      expect(await new SessionStorage(store, INSTANCE).get("b")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
