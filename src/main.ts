import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AdminClient } from "./admin.ts";
import { fileAudit } from "./audit.ts";
import { apiKeyCredentials } from "./credentials.ts";
import { createHappyViewServer, VERSION } from "./server.ts";
import type { Tier } from "./tool.ts";

const HELP = `happyview-mcp ${VERSION}: an MCP server for one HappyView instance, over stdio.

Usage: happyview-mcp [--url <url>] [--allow-writes] [--allow-destructive] [--audit-log <path>]

  --url <url>           The instance's URL. Or HAPPYVIEW_URL (HPY_HV_URL also works).
  --allow-writes        Offer tools that change things but can be undone.
  --allow-destructive   Also offer tools that can't be undone. Each asks the person first.
  --audit-log <path>    Append one JSON line per write or destructive call.
  --confirm-in-chat     When the MCP client can't ask the person to confirm, let
                        destructive tools answer a preview and a confirm token
                        instead of refusing. The agent can send the token back
                        itself: this is a pause, not the person's consent.
  --insecure            Allow an http:// URL other than localhost.

The admin API key comes from HAPPYVIEW_API_KEY (HPY_HV_API_KEY also works).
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

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      "allow-writes": { type: "boolean" },
      "allow-destructive": { type: "boolean" },
      "audit-log": { type: "string" },
      "confirm-in-chat": { type: "boolean" },
      insecure: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean" },
    },
  });
  if (values.help) return void process.stdout.write(HELP);
  if (values.version) return void process.stdout.write(`${VERSION}\n`);

  const env = process.env;
  const url = values.url ?? env.HAPPYVIEW_URL ?? env.HPY_HV_URL;
  const key = env.HAPPYVIEW_API_KEY ?? env.HPY_HV_API_KEY;
  if (!url) throw new Error("Set the instance's URL with --url or HAPPYVIEW_URL.");
  if (!key) throw new Error("Set an admin API key in HAPPYVIEW_API_KEY.");

  const admin = new AdminClient({
    url,
    credentials: apiKeyCredentials(key),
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
  process.stderr.write(
    `happyview-mcp: ${cause instanceof Error ? cause.message : String(cause)}\n`,
  );
  process.exit(1);
});
