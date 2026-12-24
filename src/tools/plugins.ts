import { createHash } from "node:crypto";
import { z } from "zod";
import { type AdminClient, AdminError, seg } from "../admin.ts";
import { tool } from "../tool.ts";
import { asObject, capped, listed, pick, quoted } from "./common.ts";

const origin = {
  url: z.string().url().optional().describe("The plugin's manifest URL. Give this or registry."),
  registry: z
    .object({
      did: z.string().describe("The publisher's DID."),
      name: z.string().describe("The plugin's name in the registry, such as happyview-lua."),
      channel: z.string().optional(),
      version: z.string().optional(),
    })
    .optional()
    .describe(
      "The plugin in the HappyView plugin registry, as plugins_available lists it (publisher_did and id). Give this or url.",
    ),
};

interface Entry {
  name: string;
  risk?: string;
  collections?: string[];
  hosts?: string[];
}

interface Preview {
  id: string;
  name: string;
  version: string;
  sha256: string;
  manifest_url?: string;
  wasm_url?: string;
  allowed_hosts?: string[];
  required_secrets?: { key?: string; name?: string }[];
  capabilities?: { declared?: Entry[] };
  lexicons?: { id: string }[];
  registry?: { did?: string; name?: string; version: string };
  plugin_type?: string;
  auth_type?: string;
  dependencies?: unknown[];
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").sort() : [];

/**
 * Everything a preview says the plugin is and would be granted, in a stable
 * order. The install goes ahead only if a second preview says exactly this.
 */
function reviewed(p: Preview) {
  return {
    id: p.id,
    version: p.version,
    sha256: p.sha256,
    manifest_url: p.manifest_url ?? null,
    wasm_url: p.wasm_url ?? null,
    registry_version: p.registry?.version ?? null,
    plugin_type: p.plugin_type ?? null,
    auth_type: p.auth_type ?? null,
    dependencies: p.dependencies ?? [],
    allowed_hosts: strings(p.allowed_hosts),
    capabilities: (p.capabilities?.declared ?? [])
      .map((c) => ({
        name: c.name,
        risk: c.risk ?? null,
        collections: strings(c.collections),
        hosts: strings(c.hosts),
      }))
      .sort((x, y) => x.name.localeCompare(y.name)),
    lexicons: strings((p.lexicons ?? []).map((l) => l.id)),
    required_secrets: strings((p.required_secrets ?? []).map((r) => r.key)),
  };
}

const digest = (p: Preview) =>
  createHash("sha256")
    .update(JSON.stringify(reviewed(p)))
    .digest("hex");

interface Pin {
  digest: string;
  grants: ReturnType<typeof grants>;
}

async function preview(api: AdminClient, body: Record<string, unknown>): Promise<Preview> {
  if (!body.url === !body.registry) {
    throw new AdminError(
      "InvalidRequest",
      "Give exactly one of url or registry.",
      undefined,
      false,
    );
  }
  return api.send<Preview>({ method: "POST", path: "/plugins/preview", body });
}

/** What installing grants, built only from the preview's structured fields. */
function grants(p: Preview) {
  const r = reviewed(p);
  const collections: Record<string, string[]> = {};
  for (const c of r.capabilities) if (c.collections.length) collections[c.name] = c.collections;
  return {
    accepted_capabilities: r.capabilities.map((c) => c.name),
    accepted_collections: collections,
    accepted_hosts: r.allowed_hosts,
    accepted_lexicons: r.lexicons,
  };
}

function describe(p: Preview): string {
  const r = reviewed(p);
  const caps = r.capabilities.length
    ? r.capabilities
        .map((c) => {
          const reach = [...c.collections, ...c.hosts].map((x) => quoted(x));
          return `${quoted(c.name)}${c.risk ? ` (${quoted(c.risk, 16)} risk)` : ""}${reach.length ? ` on ${reach.join(", ")}` : ""}`;
        })
        .join("; ")
    : "none";
  return [
    `Installs ${quoted(p.name)} version ${quoted(p.version, 40)} (id ${quoted(p.id)}, sha256 ${quoted(p.sha256.slice(0, 12), 16)}).`,
    `Capabilities granted: ${caps}.`,
    r.allowed_hosts.length
      ? `Network hosts: ${r.allowed_hosts.map((h) => quoted(h)).join(", ")}.`
      : "",
    r.lexicons.length ? `Lexicons it adds: ${r.lexicons.map((l) => quoted(l)).join(", ")}.` : "",
    r.required_secrets.length
      ? `It needs secrets set afterwards: ${r.required_secrets.map((k) => quoted(k)).join(", ")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

const SUMMARY = [
  "id",
  "name",
  "version",
  "description",
  "plugin_type",
  "namespace",
  "source",
  "url",
  "sha256",
  "enabled",
  "loaded",
  "loaded_at",
  "auth_type",
  "secrets_configured",
  "lexicons",
  "dropped_lexicons",
  "beyond_consent",
  "record_scripts",
  "allowed_hosts",
  "capabilities",
  "update_available",
  "latest_version",
  "latest_version_installable",
  "latest_state",
] as const;

const objects = (v: unknown) => (Array.isArray(v) ? v.map(asObject) : []);

/**
 * An installed plugin, by allowlist: what it is, where it came from, what it
 * holds, and the names of the secrets it needs, never their values.
 */
export function pluginSummary(raw: unknown): Record<string, unknown> {
  const o = asObject(raw);
  const registry = asObject(o.registry);
  return {
    ...pick(o, SUMMARY),
    required_secrets: objects(o.required_secrets).map((s) =>
      pick(s, ["key", "name", "description"]),
    ),
    hooks: objects(o.hooks).map((h) => pick(h, ["name", "description"])),
    shipped_lexicons: objects(o.shipped_lexicons).map((l) =>
      pick(l, ["id", "lexicon_type", "status", "indexes"]),
    ),
    dependencies: objects(o.dependencies).map((d) => pick(d, ["id", "version"])),
    ...(o.registry ? { registry: pick(registry, ["did", "name", "channel", "version"]) } : {}),
  };
}

export const pluginsList = tool({
  name: "plugins_list",
  title: "Plugins",
  description:
    "The plugins installed on the instance: version, type, where each came from, and the capabilities it holds.",
  tier: "read",
  untrusted: true,
  input: {},
  run: async ({ api }) => {
    const answer = asObject(await api.send({ method: "GET", path: "/plugins" }));
    const plugins = Array.isArray(answer.plugins) ? answer.plugins : [];
    const p = capped(plugins.map(pluginSummary), 200);
    return { summary: listed("plugin", p), data: { ...p } };
  },
});

export const pluginsAvailable = tool({
  name: "plugins_available",
  title: "Official plugins",
  description:
    "The official plugins this instance can install from the registry, with their type and the versions each channel offers. Interpreters (Lua, JavaScript, TypeScript) are plugins: a script's language needs its interpreter installed.",
  tier: "read",
  untrusted: true,
  input: {},
  run: async ({ api }) => {
    const answer = asObject(await api.send({ method: "GET", path: "/plugins/official" }));
    const plugins = (Array.isArray(answer.plugins) ? answer.plugins : []).map((p) => {
      const o = asObject(p);
      return {
        id: o.id,
        name: o.name,
        description: o.description,
        plugin_type: o.plugin_type,
        publisher_did: o.publisher_did,
        channels: o.channels,
      };
    });
    const p = capped(plugins, 200);
    return { summary: listed("official plugin", p), data: { ...p } };
  },
});

export const pluginInstall = tool({
  name: "plugin_install",
  title: "Install a plugin",
  description:
    "Installs a plugin from a manifest URL or the plugin registry. The preview lists every capability, collection, host, lexicon, and secret the plugin would get; installing grants exactly those, and only if the plugin still matches the preview in every respect.",
  tier: "destructive",
  drifts: true,
  input: origin,
  preview: async ({ api }, body) => {
    const seen = await preview(api, body);
    const pin: Pin = { digest: digest(seen), grants: grants(seen) };
    return { text: describe(seen), pin };
  },
  run: async ({ api, pin }, body) => {
    const shown = pin as Pin;
    const seen = await preview(api, body);
    if (digest(seen) !== shown.digest) {
      throw new AdminError(
        "Conflict",
        "The plugin no longer matches the preview. Call again without confirm to review it as it is now.",
        undefined,
        false,
      );
    }
    const plugin = asObject(
      await api.send({
        method: "POST",
        path: "/plugins",
        body: {
          ...(body.registry
            ? { registry: { ...body.registry, expected_version: seen.registry?.version } }
            : { url: body.url, sha256: seen.sha256 }),
          ...shown.grants,
        },
      }),
    );
    return {
      summary: `Installed plugin ${quoted(seen.id)}.`,
      data: { plugin: pluginSummary(plugin) },
    };
  },
});

export const pluginReload = tool({
  name: "plugin_reload",
  title: "Reload or update a plugin",
  description:
    "Reloads an installed plugin from where it came from, picking up a newer build. A build that asks for more than the installed one holds is refused; install it again to review what it adds.",
  tier: "write",
  input: { id: z.string().min(1).describe("The plugin's id, from plugins_list.") },
  run: async ({ api }, { id }) => {
    const listed = asObject(await api.send({ method: "GET", path: "/plugins" }));
    const installed = (Array.isArray(listed.plugins) ? listed.plugins : [])
      .map(asObject)
      .find((p) => p.id === id);
    if (!installed)
      throw new AdminError("NotFound", `No plugin ${quoted(id)} is installed.`, 404, false);
    const declared = (
      Array.isArray(asObject(installed.capabilities).declared)
        ? (asObject(installed.capabilities).declared as unknown[])
        : []
    ).map(asObject);
    const collections: Record<string, string[]> = {};
    for (const c of declared) {
      const cs = strings(c.collections);
      if (typeof c.name === "string" && cs.length) collections[c.name] = cs;
    }
    const shipped = Array.isArray(installed.shipped_lexicons)
      ? installed.shipped_lexicons
      : Array.isArray(installed.lexicons)
        ? installed.lexicons
        : [];
    const plugin = asObject(
      await api.send({
        method: "POST",
        path: `/plugins/${seg(id)}/reload`,
        body: {
          accepted_capabilities: strings(declared.map((c) => c.name)),
          accepted_collections: collections,
          accepted_hosts: [
            ...new Set([
              ...strings(installed.allowed_hosts),
              ...declared.flatMap((c) => strings(c.hosts)),
            ]),
          ].sort(),
          accepted_lexicons: strings(
            shipped.map((l) => (typeof l === "string" ? l : asObject(l).id)),
          ),
        },
      }),
    );
    return {
      summary: `Reloaded plugin ${quoted(id)}.`,
      data: { plugin: pluginSummary(plugin) },
    };
  },
});

export const pluginRemove = tool({
  name: "plugin_remove",
  title: "Remove a plugin",
  description:
    "Uninstalls a plugin. Scripts on its hooks stop running, and anything it served stops being served.",
  tier: "destructive",
  drifts: true,
  input: { id: z.string().min(1).describe("The plugin's id, from plugins_list.") },
  preview: async (_ctx, { id }) => `Uninstalls plugin ${id}.`,
  run: async ({ api }, { id }) => {
    await api.send({ method: "DELETE", path: `/plugins/${seg(id)}` });
    return { summary: `Removed ${id}.`, data: { id } };
  },
});
