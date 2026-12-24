import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AdminClient, type Credentials, normalizeUrl } from "./admin.ts";
import { fileAudit } from "./audit.ts";
import { apiKeyCredentials } from "./credentials.ts";
import { DEFAULT_CLIENT_ID, DEFAULT_CLIENT_KEY, HappyViewMcpClient } from "./oauth/client.ts";
import { login } from "./oauth/login.ts";
import { SignIn, sessionCredentials } from "./oauth/session.ts";
import { SessionStorage, type StoreKind, storeFor } from "./oauth/store.ts";
import { createHappyViewServer, VERSION } from "./server.ts";
import type { Tier } from "./tool.ts";

const HELP = `happyview-mcp ${VERSION}: an MCP server for one HappyView instance, over stdio.

Usage:
  happyview-mcp login <handle> [--url <url>]   Sign in, in your browser.
  happyview-mcp logout [--url <url>]           Forget the stored session.
  happyview-mcp status [--url <url>]           Say who's signed in.
  happyview-mcp [--url <url>] [--allow-writes] [--allow-destructive] [--audit-log <path>]
                                               Run the server.

  --url <url>           The instance's URL. Or HAPPYVIEW_URL (HPY_HV_URL also works).
  --allow-writes        Offer tools that change things but can be undone.
  --allow-destructive   Also offer tools that can't be undone. Each asks the person first.
  --audit-log <path>    Append one JSON line per write or destructive call.
  --confirm-in-chat     When the MCP client can't ask the person to confirm, let
                        destructive tools answer a preview and a confirm token
                        instead of refusing. The agent can send the token back
                        itself: this is a pause, not the person's consent.
  --insecure            Allow an http:// URL other than localhost.
  --no-browser          With login: print the sign-in URL without opening it.

With HAPPYVIEW_API_KEY (or HPY_HV_API_KEY) set, the server uses that admin API
key. Without one, it uses the session from \`happyview-mcp login\`.
Without --allow-writes, the server only reads.
`;

export function tiersFor(flags: {
  "allow-writes"?: boolean;
  "allow-destructive"?: boolean;
}): Set<Tier> {
  const tiers = new Set<Tier>(["read"]);
  if (flags["allow-writes"] || flags["allow-destructive"]) tiers.add("write");
  if (flags["allow-destructive"]) tiers.add("destructive");
  return tiers;
}

const say = (line: string) => process.stderr.write(`${line}\n`);

function storeKind(raw: string | undefined): StoreKind {
  const kind = raw?.trim() || "auto";
  if (kind !== "auto" && kind !== "keychain" && kind !== "file")
    throw new Error("HAPPYVIEW_CREDENTIAL_STORE must be auto, keychain, or file");
  return kind;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: "string" },
      "allow-writes": { type: "boolean" },
      "allow-destructive": { type: "boolean" },
      "audit-log": { type: "string" },
      "confirm-in-chat": { type: "boolean" },
      insecure: { type: "boolean" },
      "no-browser": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean" },
    },
  });
  if (values.help) return void process.stdout.write(HELP);
  if (values.version) return void process.stdout.write(`${VERSION}\n`);

  const env = process.env;
  const raw = values.url ?? env.HAPPYVIEW_URL ?? env.HPY_HV_URL;
  if (!raw) throw new Error("Set the instance's URL with --url or HAPPYVIEW_URL.");
  const url = normalizeUrl(raw, values.insecure);
  const key = env.HAPPYVIEW_API_KEY ?? env.HPY_HV_API_KEY;
  const [command, ...rest] = positionals;

  let credentials: Credentials;
  if (command === undefined && key) {
    credentials = apiKeyCredentials(key);
  } else {
    const dir =
      env.HAPPYVIEW_CONFIG_DIR?.trim() ||
      `${env.XDG_CONFIG_HOME?.trim() || `${homedir()}/.config`}/happyview-mcp`;
    const storage = new SessionStorage(
      await storeFor(storeKind(env.HAPPYVIEW_CREDENTIAL_STORE), dir),
      url,
    );
    const client = new HappyViewMcpClient({
      instanceUrl: url,
      clientKey: env.HAPPYVIEW_CLIENT_KEY?.trim() || DEFAULT_CLIENT_KEY,
      clientId: env.HAPPYVIEW_OAUTH_CLIENT_ID?.trim() || DEFAULT_CLIENT_ID,
      storage,
    });

    if (command === "login") {
      const handle = rest[0];
      if (!handle) throw new Error("Usage: happyview-mcp login <handle> --url <url>");
      const session = await login(client, {
        handle,
        openBrowser: !values["no-browser"],
        showUrl: (href) => say(`Sign in at: ${href}`),
      });
      return say(`Signed in to ${url} as ${session.did}. The session is kept in ${storage.where}.`);
    }
    if (command === "logout") {
      await client
        .signedIn()
        .then((s) => s?.signOut())
        .catch(() => {});
      await storage.clear();
      return say(`Signed out of ${url} on this machine.`);
    }
    if (command === "status") {
      const session = await client.signedIn().catch(() => null);
      return say(session ? `Signed in to ${url} as ${session.did}.` : `Not signed in to ${url}.`);
    }
    if (command !== undefined) throw new Error(`Unknown command ${command}. See --help.`);
    credentials = sessionCredentials(new SignIn(client, storage, url));
  }

  const admin = new AdminClient({
    url,
    credentials,
    ...(values.insecure ? { insecure: true } : {}),
  });
  const server = createHappyViewServer({
    admin,
    tiers: tiersFor(values),
    ...(values["confirm-in-chat"] ? { confirmInChat: true } : {}),
    ...(values["audit-log"] ? { audit: fileAudit(values["audit-log"]) } : {}),
  });
  await server.connect(new StdioServerTransport());
}

main().catch((cause: unknown) => {
  say(`happyview-mcp: ${cause instanceof Error ? cause.message : String(cause)}`);
  process.exit(1);
});
