import { z } from "zod";
import { AdminError, seg } from "../admin.ts";
import { tool } from "../tool.ts";
import { asObject, capped, cursor, limit, listed, page, quoted } from "./common.ts";

const PARTS = {
  stats: "/stats",
  ingest: "/jetstream/status",
  backfills: "/backfill/status",
  dead_letters: "/dead-letters/count",
  release: "/update-status",
} as const;

export const instanceOverview = tool({
  name: "instance_overview",
  title: "Instance overview",
  description:
    "A health summary of the HappyView instance: record counts by collection, whether ingest is connected and how far behind it is, running backfills, unresolved dead letters, and its release and any available update. Start here when asked how an instance is doing.",
  tier: "read",
  untrusted: true,
  input: {},
  run: async ({ api }) => {
    const entries = Object.entries(PARTS);
    const answers = await Promise.allSettled(
      entries.map(([, path]) => api.send({ method: "GET", path })),
    );
    const data: Record<string, unknown> = { url: api.url };
    const missing: string[] = [];
    answers.forEach((answer, i) => {
      const [part] = entries[i]!;
      if (answer.status === "fulfilled") data[part] = answer.value;
      else {
        const e = answer.reason;
        missing.push(
          `${part} (${e instanceof AdminError ? `${e.code}: ${e.message}` : String(e)})`,
        );
      }
    });
    if (missing.length === entries.length)
      throw answers.map((a) => (a as PromiseRejectedResult).reason)[0];
    const stats = asObject(data.stats);
    const release = asObject(data.release);
    const summary = [
      `HappyView ${quoted(release.current ?? "release unknown", 40)} at ${api.url}.`,
      typeof stats.total_records === "number" ? `${stats.total_records} records indexed.` : "",
      missing.length ? `Couldn't read: ${missing.join("; ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    return { summary, data };
  },
});

export const instanceProjectGet = tool({
  name: "instance_project_get",
  title: "Deployed project",
  description:
    "The project this instance serves, if one was deployed with hpy or the dashboard: when and by whom it was last deployed, build problems, and drift (changes made on the instance since the last deploy, which the next `hpy hv deploy` undoes). Needs the project:deploy permission.",
  tier: "read",
  input: {},
  run: async ({ api }) => {
    try {
      const project = asObject(await api.send({ method: "GET", path: "/project" }));
      const drift = Array.isArray(project.drift) ? project.drift.length : 0;
      return {
        summary: `Deployed from ${quoted(project.origin ?? "an unknown origin")} at ${quoted(project.deployed_at ?? "an unknown time")}; ${drift} drifted change${drift === 1 ? "" : "s"}.`,
        data: { project },
      };
    } catch (cause) {
      if (
        cause instanceof AdminError &&
        (cause.code === "NoProject" || cause.details?.reason === "NoProject")
      ) {
        return {
          summary: "No project has been deployed to this instance.",
          data: { project: null },
        };
      }
      throw cause;
    }
  },
});

/** The settings HappyView documents, none of which holds a secret. Every other value is withheld. */
const SHOWN_SETTINGS = new Set([
  "app_name",
  "backfill_concurrent_dids_per_pds",
  "backfill_concurrent_pds",
  "backfill_concurrent_resolution",
  "backfill_rate_limit_domains",
  "backfill_retention_days",
  "client_uri",
  "event_log_retention_days",
  "feature.space_inspector_enabled",
  "feature.spaces_enabled",
  "logo_uri",
  "tos_uri",
  "policy_uri",
  "script_instruction_limit",
  "script_metrics_enabled",
  "script_request_seconds",
  "script_wall_clock_seconds",
  "xrpc_caller_budgets",
  "spaces.managing_app_fragment",
  "space_access_log_retention_days",
  "space_inspector_max_grant_minutes",
  "verbose_event_logging",
  "space_handoff.rotation_keys",
  "space_handoff.plc_operations",
  "space_handoff.key_export",
]);

export const settingsList = tool({
  name: "settings_list",
  title: "Instance settings",
  description:
    "The instance's settings and feature flags. Only the values of settings HappyView documents are shown; any other setting is listed with its value withheld. Needs the settings:manage permission.",
  tier: "read",
  input: {},
  run: async ({ api }) => {
    const [settings, flags] = await Promise.all([
      api.send({ method: "GET", path: "/settings" }),
      api.send({ method: "GET", path: "/feature-flags" }).catch(() => null),
    ]);
    const list = (Array.isArray(settings) ? settings : []).map((entry) => {
      const e = asObject(entry);
      const key = typeof e.key === "string" ? e.key : "";
      return SHOWN_SETTINGS.has(key)
        ? { key, value: e.value, source: e.source }
        : { key, value: "[withheld]", source: e.source };
    });
    return {
      summary: `${list.length} settings.`,
      data: { settings: list, feature_flags: flags },
    };
  },
});

const WINDOW_SECS = { "1h": 3_600, "24h": 86_400, "7d": 604_800, "30d": 2_592_000 } as const;

export const metricsGet = tool({
  name: "metrics_get",
  title: "Metrics",
  description:
    "Time series from the instance. scripts: how each script ran (calls, errors, and durations); name a trigger for one script's series. ingest: what it ingested, by collection and action. xrpc: how its XRPC methods were called. delivered: the records ingest was handed, by origin.",
  tier: "read",
  untrusted: true,
  input: {
    kind: z.enum(["scripts", "ingest", "xrpc", "delivered"]).describe("Which metrics."),
    window: z.enum(["1h", "24h", "7d", "30d"]).default("24h").describe("How far back to look."),
    trigger: z
      .string()
      .optional()
      .describe(
        "For kind=scripts, one script's trigger id, such as xrpc.query:com.example.getPosts.",
      ),
  },
  run: async ({ api }, { kind, window, trigger }) => {
    let path: string = `/metrics/${kind}`;
    let query: Record<string, string> = { window };
    if (kind === "scripts" && trigger) path = `/metrics/scripts/${seg(trigger)}`;
    if (kind === "xrpc" || kind === "delivered") {
      const from = new Date(Date.now() - WINDOW_SECS[window] * 1000).toISOString();
      query = { from, step: window === "1h" || window === "24h" ? "1h" : "1d" };
    }
    const metrics = await api.send({ method: "GET", path, query });
    return { summary: `${kind} metrics over ${window}.`, data: { metrics: asObject(metrics) } };
  },
});

export const eventsList = tool({
  name: "events_list",
  title: "Event log",
  description:
    "The instance's event log, newest first: what admins, scripts, and the instance itself did, with errors and warnings. Filter by type (such as record.deleted or script.error), category, severity, subject (an AT URI, DID, or NSID), or time.",
  tier: "read",
  untrusted: true,
  input: {
    event_type: z.string().optional().describe("An event type, such as script.error."),
    category: z.string().optional().describe("An event category, such as script or lexicon."),
    severity: z.enum(["info", "warn", "error"]).optional(),
    subject: z.string().optional().describe("What the event is about: an AT URI, DID, or NSID."),
    after: z.string().optional().describe("Only events after this RFC 3339 time."),
    before: z.string().optional().describe("Only events before this RFC 3339 time."),
    cursor,
    limit: limit(50),
  },
  run: async ({ api }, args) => {
    const p = page(await api.send({ method: "GET", path: "/events", query: args }), "events");
    return { summary: listed("event", p), data: { ...p } };
  },
});

export const labelersList = tool({
  name: "labelers_list",
  title: "Labelers",
  description: "The labelers this instance subscribes to, with their status.",
  tier: "read",
  untrusted: true,
  input: {},
  run: async ({ api }) => {
    const p = page(await api.send({ method: "GET", path: "/labelers" }), "labelers");
    return { summary: listed("labeler", p), data: { ...p } };
  },
});

export const spacesList = tool({
  name: "spaces_list",
  title: "Spaces",
  description:
    "The atproto spaces this instance holds. Only works when the instance's space inspector is turned on.",
  tier: "read",
  untrusted: true,
  input: { cursor, limit: limit(50) },
  run: async ({ api }, args) => {
    const p = page(await api.send({ method: "GET", path: "/spaces", query: args }), "spaces");
    return { summary: listed("space", p), data: { ...p } };
  },
});

export const spaceGet = tool({
  name: "space_get",
  title: "Space",
  description:
    "One atproto space this instance holds. Only works when the space inspector is turned on.",
  tier: "read",
  untrusted: true,
  input: { id: z.string().min(1).describe("The space's id, from spaces_list.") },
  run: async ({ api }, { id }) => {
    const space = asObject(await api.send({ method: "GET", path: `/spaces/${seg(id)}` }));
    return { summary: `Space ${id}.`, data: { space } };
  },
});

export const scriptVariablesList = tool({
  name: "script_variables_list",
  title: "Script variables",
  description:
    "The names of the variables scripts can read, with when each was set. Values are never shown, and this server can't set them: use `hpy hv env push` or the instance's own tools.",
  tier: "read",
  input: {},
  run: async ({ api }) => {
    const raw = await api.send<unknown[]>({ method: "GET", path: "/script-variables" });
    const variables = (Array.isArray(raw) ? raw : []).map((v) => {
      const o = asObject(v);
      return {
        key: o.key,
        unreadable: o.unreadable ?? false,
        created_at: o.created_at ?? null,
        updated_at: o.updated_at ?? null,
      };
    });
    const p = capped(variables, 500);
    return { summary: listed("script variable", p), data: { ...p } };
  },
});

const eventFilter = {
  event_type: z.string().optional().describe("Only events of this type."),
  category: z.string().optional(),
  severity: z.enum(["info", "warn", "error"]).optional(),
  subject: z.string().optional().describe("Only events about this AT URI, DID, or NSID."),
  after: z.string().optional().describe("Only events after this RFC 3339 time."),
  before: z.string().optional().describe("Only events before this RFC 3339 time."),
};

export const eventsPurge = tool({
  name: "events_purge",
  title: "Purge events",
  description:
    "Starts a job that permanently deletes event log entries matching the filter. With no filter, it deletes the whole event log.",
  tier: "destructive",
  input: eventFilter,
  preview: async ({ api }, filter) => {
    let count: unknown;
    try {
      count = asObject(
        await api.send({ method: "GET", path: "/events/count", query: filter }),
      ).count;
    } catch {}
    const which = Object.values(filter).some((v) => v !== undefined)
      ? "matching the filter"
      : "in the whole event log";
    return `Permanently deletes ${typeof count === "number" ? count : "every"} event${count === 1 ? "" : "s"} ${which}.`;
  },
  run: async ({ api }, filter) => {
    const answer = asObject(
      await api.send({ method: "POST", path: "/events/purge", body: filter }),
    );
    const job = answer.job_id;
    return {
      summary: `Purging events${typeof job === "string" ? ` with job ${job}` : ""}.`,
      data: { ...answer },
    };
  },
});
