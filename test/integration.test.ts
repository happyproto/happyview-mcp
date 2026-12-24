import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminClient } from "../src/admin.ts";
import { apiKeyCredentials } from "../src/credentials.ts";
import { createHappyViewServer } from "../src/server.ts";
import type { Tier } from "../src/tool.ts";

// Against a local instance only: test/stack/compose.yml, seeded by test/stack/seed.ts.
const url = process.env.HPMCP_URL;
const keysPath = process.env.HPMCP_KEYS;
const keys = keysPath
  ? (JSON.parse(readFileSync(keysPath, "utf8")) as { read: string; full: string })
  : null;
const live = describe.skipIf(!url || !keys);

const NSID = "test.hpmcp.post";
const QUERY = "test.hpmcp.getPosts";

async function connect(key: string, tiers: Tier[]) {
  const server = createHappyViewServer({
    admin: new AdminClient({ url: url!, credentials: apiKeyCredentials(key) }),
    tiers: new Set(tiers),
    confirmInChat: true,
  });
  const client = new Client({ name: "integration", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

/** Installs the official Lua interpreter through plugin_install, as an agent would. */
async function ensureLua(client: Client) {
  const languages = out(await client.callTool({ name: "script_languages", arguments: {} })).data!
    .languages as string[];
  if (languages.includes("lua")) return;
  const catalogue = out(await client.callTool({ name: "plugins_available", arguments: {} })).data!
    .items as { id: string; publisher_did: string }[];
  const lua = catalogue.find((p) => p.id === "happyview-lua");
  if (!lua) throw new Error("the official catalogue has no happyview-lua");
  const args = { registry: { did: lua.publisher_did, name: lua.id, channel: "beta" } };
  const asked = out(await client.callTool({ name: "plugin_install", arguments: args }));
  expect(asked.status).toBe("confirmation_required");
  expect(asked.preview).toMatch(/^Installs "Lua" /);
  const done = await client.callTool({
    name: "plugin_install",
    arguments: { ...args, confirm: asked.confirm },
  });
  expect(failed(done), text(done)).toBe(false);
}

type Out = { status: string; data?: Record<string, unknown>; confirm?: string; preview?: string };
const out = (r: unknown) => (r as { structuredContent: Out }).structuredContent;
const failed = (r: unknown) => (r as { isError?: boolean }).isError === true;
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;

live("against a local HappyView", { timeout: 60_000 }, () => {
  let full: Client;
  let reader: Client;

  beforeAll(async () => {
    full = await connect(keys!.full, ["read", "write", "destructive"]);
    reader = await connect(keys!.read, ["read", "write", "destructive"]);
  });

  afterAll(async () => {
    for (const id of [`xrpc.query:${QUERY}`]) {
      const first = await full.callTool({ name: "script_delete", arguments: { id } });
      if (!failed(first)) {
        await full.callTool({
          name: "script_delete",
          arguments: { id, confirm: out(first).confirm },
        });
      }
    }
    for (const id of [QUERY, NSID]) {
      const first = await full.callTool({ name: "lexicon_delete", arguments: { id } });
      if (!failed(first)) {
        await full.callTool({
          name: "lexicon_delete",
          arguments: { id, confirm: out(first).confirm },
        });
      }
    }
  });

  it("reads the overview", async () => {
    const r = await reader.callTool({ name: "instance_overview", arguments: {} });
    expect(failed(r), text(r)).toBe(false);
    expect(text(r)).toMatch(/^HappyView \S+ at /);
    expect(out(r).data).toHaveProperty("ingest");
  });

  it("runs every read tool that needs no arguments", async () => {
    const reads = [
      "lexicons_list",
      "network_lexicons_list",
      "scripts_list",
      "script_languages",
      "script_variables_list",
      "plugins_list",
      "plugins_available",
      "jobs_list",
      "dead_letters_list",
      "events_list",
      "labelers_list",
    ];
    for (const name of reads) {
      const r = await reader.callTool({ name, arguments: {} });
      expect(failed(r), `${name}: ${text(r)}`).toBe(false);
    }
    for (const kind of ["scripts", "ingest", "xrpc", "delivered"]) {
      const r = await reader.callTool({ name: "metrics_get", arguments: { kind } });
      expect(failed(r), `metrics ${kind}: ${text(r)}`).toBe(false);
    }
  });

  it("refuses writes to a read-only key with the permission it lacks", async () => {
    const r = await reader.callTool({
      name: "lexicon_put",
      arguments: { lexicon: { lexicon: 1, id: NSID, defs: {} } },
    });
    expect(failed(r)).toBe(true);
    expect(text(r)).toMatch(/^Forbidden: Missing permission: lexicons:create/);
  });

  it("creates a lexicon and a script, reads them back, and deletes them", async () => {
    const lexicon = {
      lexicon: 1,
      id: NSID,
      defs: {
        main: {
          type: "record",
          key: "tid",
          record: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
        },
      },
    };
    const put = await full.callTool({ name: "lexicon_put", arguments: { lexicon, indexed: true } });
    expect(failed(put), text(put)).toBe(false);

    const query = {
      lexicon: 1,
      id: QUERY,
      defs: {
        main: {
          type: "query",
          output: { encoding: "application/json", schema: { type: "object", properties: {} } },
        },
      },
    };
    const putQuery = await full.callTool({ name: "lexicon_put", arguments: { lexicon: query } });
    expect(failed(putQuery), text(putQuery)).toBe(false);

    const got = await full.callTool({ name: "lexicon_get", arguments: { id: NSID } });
    expect(failed(got), text(got)).toBe(false);
    expect(text(got)).toContain(`${NSID}, holding 0 records`);

    const listed = await full.callTool({ name: "lexicons_list", arguments: { q: "hpmcp" } });
    expect(JSON.stringify(out(listed).data)).toContain(NSID);

    await ensureLua(full);
    const source = {
      id: `xrpc.query:${QUERY}`,
      body: "function handle(input, ctx)\n  return {}\nend\n",
      script_type: "lua",
    };
    const shown = out(await full.callTool({ name: "script_put", arguments: source }));
    expect(shown.preview).toContain("Creates the script");
    const script = await full.callTool({
      name: "script_put",
      arguments: { ...source, confirm: shown.confirm },
    });
    expect(failed(script), text(script)).toBe(false);

    const read = await full.callTool({
      name: "script_get",
      arguments: { id: `xrpc.query:${QUERY}` },
    });
    expect(failed(read), text(read)).toBe(false);

    const records = await full.callTool({ name: "records_list", arguments: { collection: NSID } });
    expect(failed(records), text(records)).toBe(false);
    expect(out(records).data).toMatchObject({ items: [] });

    const first = await full.callTool({
      name: "script_delete",
      arguments: { id: `xrpc.query:${QUERY}` },
    });
    expect(out(first).status).toBe("confirmation_required");
    const gone = await full.callTool({
      name: "script_delete",
      arguments: { id: `xrpc.query:${QUERY}`, confirm: out(first).confirm },
    });
    expect(failed(gone), text(gone)).toBe(false);

    const ask = await full.callTool({ name: "lexicon_delete", arguments: { id: NSID } });
    expect(out(ask).preview).toContain("0 records");
    const deleted = await full.callTool({
      name: "lexicon_delete",
      arguments: { id: NSID, confirm: out(ask).confirm },
    });
    expect(failed(deleted), text(deleted)).toBe(false);
    const missing = await full.callTool({ name: "lexicon_get", arguments: { id: NSID } });
    expect(text(missing)).toMatch(/^NotFound/);
  });

  it("previews a plugin with every field the install pin covers", async () => {
    await ensureLua(full);
    const auth = { authorization: `Bearer ${keys!.full}` };
    const listed = (await (await fetch(`${url}/admin/plugins`, { headers: auth })).json()) as {
      plugins: { id: string; registry?: { did: string; name: string } }[];
    };
    const lua = listed.plugins.find((p) => p.id === "happyview-lua")!.registry!;
    const preview = await fetch(`${url}/admin/plugins/preview`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ registry: { did: lua.did, name: lua.name, channel: "beta" } }),
    });
    expect(preview.status).toBe(200);
    const body = (await preview.json()) as Record<string, unknown>;
    for (const field of [
      "sha256",
      "manifest_url",
      "wasm_url",
      "allowed_hosts",
      "required_secrets",
      "capabilities",
      "registry",
    ]) {
      expect(body, field).toHaveProperty(field);
    }
    expect(body.capabilities).toHaveProperty("declared");
  });

  it("reloads an installed plugin with the grants it holds", async () => {
    await ensureLua(full);
    const r = await full.callTool({ name: "plugin_reload", arguments: { id: "happyview-lua" } });
    expect(failed(r), text(r)).toBe(false);
  });

  it("never sends . or .. as an id", async () => {
    expect(new URL(`${url}/admin/dead-letters/..`).pathname).toBe("/admin/");
    for (const id of [".", ".."]) {
      const r = await reader.callTool({ name: "dead_letter_get", arguments: { id } });
      expect(failed(r)).toBe(true);
      expect(text(r)).toContain("isn't a valid id");
    }
  });

  it("reads each list route's items and cursor from the keys the instance answers with", async () => {
    const auth = { authorization: `Bearer ${keys!.full}` };
    const raw = async (path: string) =>
      (await (await fetch(`${url}/admin${path}`, { headers: auth })).json()) as Record<
        string,
        unknown
      >;
    const routes: [string, Record<string, unknown>, string, string][] = [
      ["events_list", { limit: 1 }, "/events?limit=1", "events"],
      ["jobs_list", { limit: 1 }, "/jobs?limit=1&include=backfills", "jobs"],
      ["lexicons_list", { limit: 1 }, "/lexicons?limit=1", "lexicons"],
      ["dead_letters_list", { limit: 1 }, "/dead-letters?limit=1&resolved=false", "dead_letters"],
    ];
    for (const [tool, args, path, key] of routes) {
      const answer = await raw(path);
      expect(answer, tool).toHaveProperty(key);
      const r = await full.callTool({ name: tool, arguments: args });
      expect(failed(r), text(r)).toBe(false);
      const data = out(r).data as { items: unknown[]; cursor: string | null };
      expect(data.items.length, tool).toBe((answer[key] as unknown[]).length);
      expect(data.cursor, tool).toBe(answer.cursor ?? null);
    }

    const first = out(await full.callTool({ name: "events_list", arguments: { limit: 1 } }))
      .data as { items: { id?: unknown }[]; cursor: string | null };
    expect(first.cursor).not.toBeNull();
    const second = out(
      await full.callTool({ name: "events_list", arguments: { limit: 1, cursor: first.cursor } }),
    ).data as { items: { id?: unknown }[] };
    expect(second.items).toHaveLength(1);
    expect(JSON.stringify(second.items[0])).not.toBe(JSON.stringify(first.items[0]));
  });

  it("reads settings with a key that may", async () => {
    const r = await full.callTool({ name: "settings_list", arguments: {} });
    expect(failed(r), text(r)).toBe(false);
  });

  it("runs as a stdio server from the bundle", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["dist/happyview-mcp.mjs"],
      env: { HAPPYVIEW_URL: url!, HAPPYVIEW_API_KEY: keys!.read, PATH: process.env.PATH ?? "" },
    });
    const client = new Client({ name: "stdio", version: "0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.some((t) => t.name === "lexicon_put")).toBe(false);
      const r = await client.callTool({ name: "instance_overview", arguments: {} });
      expect(failed(r), text(r)).toBe(false);
    } finally {
      await client.close();
    }
  });
});
