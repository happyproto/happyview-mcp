import { z } from "zod";
import { type AdminClient, AdminError, seg } from "../admin.ts";
import { tool } from "../tool.ts";
import { asObject, capped, listed, pick } from "./common.ts";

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
  description?: string;
  collections?: string[];
  hosts?: string[];
}

interface Preview {
  id: string;
  name: string;
  version: string;
  sha256: string;
  allowed_hosts?: string[];
  required_secrets?: { name?: string; key?: string }[];
  capabilities?: { declared?: Entry[] };
  lexicons?: { id: string }[];
  registry?: { version: string };
}

/** What identifies the exact build a preview showed: a registry version, or a URL plugin's hash. */
const buildOf = (p: Preview) =>
  p.registry ? `version ${p.registry.version}` : `sha256 ${p.sha256}`;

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

function grants(p: Preview) {
  const declared = p.capabilities?.declared ?? [];
  const collections: Record<string, string[]> = {};
  for (const c of declared) if (c.collections?.length) collections[c.name] = c.collections;
  return {
    accepted_capabilities: declared.map((c) => c.name),
    accepted_collections: collections,
    accepted_hosts: p.allowed_hosts ?? [],
    accepted_lexicons: (p.lexicons ?? []).map((l) => l.id),
  };
}

function describe(p: Preview): string {
  const declared = p.capabilities?.declared ?? [];
  const caps = declared.length
    ? declared
        .map((c) => {
          const reach = [...(c.collections ?? []), ...(c.hosts ?? [])];
          return `${c.name}${c.risk ? ` (${c.risk} risk)` : ""}${reach.length ? ` on ${reach.join(", ")}` : ""}`;
        })
        .join("; ")
    : "none";
  const secrets = (p.required_secrets ?? []).map((s) => s.name ?? s.key).filter(Boolean);
  const lexicons = (p.lexicons ?? []).map((l) => l.id);
  return [
    `Installs ${p.name} ${p.version} (${p.id}, sha256 ${p.sha256.slice(0, 12)}…).`,
    `Capabilities granted: ${caps}.`,
    p.allowed_hosts?.length ? `Network hosts: ${p.allowed_hosts.join(", ")}.` : "",
    lexicons.length ? `Lexicons it adds: ${lexicons.join(", ")}.` : "",
    secrets.length ? `It needs secrets set afterwards: ${secrets.join(", ")}.` : "",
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
    "Installs a plugin from a manifest URL or the plugin registry. The preview lists every capability, collection, host, and lexicon the plugin would be granted; installing grants exactly those, for exactly the build previewed.",
  tier: "destructive",
  drifts: true,
  input: origin,
  preview: async ({ api }, body) => {
    const seen = await preview(api, body);
    return { text: describe(seen), pin: buildOf(seen) };
  },
  run: async ({ api, pin }, body) => {
    const seen = await preview(api, body);
    if (buildOf(seen) !== pin) {
      throw new AdminError(
        "Conflict",
        "The plugin's build changed since the preview. Call again without confirm to review the new build.",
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
          ...grants(seen),
        },
      }),
    );
    return {
      summary: `Installed ${seen.name} ${seen.version}.`,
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
    const plugin = asObject(await api.send({ method: "POST", path: `/plugins/${seg(id)}/reload` }));
    return {
      summary: `Reloaded ${id}${plugin.version ? ` at ${String(plugin.version)}` : ""}.`,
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
