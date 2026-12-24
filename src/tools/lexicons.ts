import { z } from "zod";
import { type AdminClient, AdminError, seg } from "../admin.ts";
import { tool } from "../tool.ts";
import { asObject, cursor, dir, limit, listed, nsid, page } from "./common.ts";

async function recordCount(api: AdminClient, id: string): Promise<number | null> {
  try {
    const answer = asObject(
      await api.send({ method: "GET", path: `/lexicons/${seg(id)}/record-count` }),
    );
    return typeof answer.count === "number" ? answer.count : null;
  } catch {
    return null;
  }
}

async function stored(api: AdminClient, id: string): Promise<Record<string, unknown> | undefined> {
  try {
    return asObject(await api.send({ method: "GET", path: `/lexicons/${seg(id)}` }));
  } catch (cause) {
    if (cause instanceof AdminError && cause.code === "NotFound") return undefined;
    throw cause;
  }
}

const records = (n: number | null) =>
  n === null ? "an unknown number of records" : `${n} record${n === 1 ? "" : "s"}`;

export const lexiconsList = tool({
  name: "lexicons_list",
  title: "Lexicons",
  description:
    "The lexicons this instance holds: records it indexes, and the queries and procedures it serves. Filter by a search term, type, or whether records are indexed.",
  tier: "read",
  untrusted: true,
  input: {
    q: z.string().optional().describe("Search lexicon ids."),
    type: z.enum(["record", "query", "procedure", "space", "definitions"]).optional(),
    layer: z
      .enum(["project", "manual", "network", "plugin"])
      .optional()
      .describe(
        "Where it came from: a deployed project, uploaded by hand, followed from the network, or a plugin.",
      ),
    indexed: z
      .boolean()
      .optional()
      .describe("Only lexicons whose records are, or aren't, indexed."),
    sort: z.enum(["id", "type", "layer", "created_at", "updated_at", "record_count"]).optional(),
    dir,
    counts: z.boolean().default(false).describe("Include each lexicon's record count. Slower."),
    cursor,
    limit: limit(50),
  },
  run: async ({ api }, args) => {
    const p = page(await api.send({ method: "GET", path: "/lexicons", query: args }), "lexicons");
    return { summary: listed("lexicon", p), data: { ...p } };
  },
});

export const lexiconGet = tool({
  name: "lexicon_get",
  title: "Lexicon",
  description: "One lexicon: its schema, settings, revision, and how many records it holds.",
  tier: "read",
  untrusted: true,
  input: { id: nsid },
  run: async ({ api }, { id }) => {
    const [lexicon, count] = await Promise.all([
      api.send({ method: "GET", path: `/lexicons/${seg(id)}` }),
      recordCount(api, id),
    ]);
    return {
      summary: `${id}, holding ${records(count)}.`,
      data: { lexicon: asObject(lexicon), record_count: count },
    };
  },
});

export const networkLexiconsList = tool({
  name: "network_lexicons_list",
  title: "Network lexicons",
  description:
    "Lexicons this instance follows from the network: schemas published by their authority, rather than uploaded here.",
  tier: "read",
  untrusted: true,
  input: {},
  run: async ({ api }) => {
    const p = page(
      await api.send({ method: "GET", path: "/network-lexicons" }),
      "network_lexicons",
    );
    return { summary: listed("network lexicon", p), data: { ...p } };
  },
});

export const lexiconPut = tool({
  name: "lexicon_put",
  title: "Create or update a lexicon",
  description:
    "Uploads a lexicon document, creating it or replacing the stored schema with the same id. The instance validates it and answers with any issues. Settings left out keep their stored values.",
  tier: "write",
  idempotent: true,
  drifts: true,
  input: {
    lexicon: z
      .looseObject({ lexicon: z.literal(1), id: nsid })
      .describe("The whole lexicon document, with lexicon: 1, id, and defs."),
    indexed: z.boolean().optional().describe("For a record lexicon: whether to index its records."),
    backfill: z
      .boolean()
      .optional()
      .describe("For a record lexicon: whether to backfill existing records from the network."),
    rate_limited: z.boolean().optional(),
    token_cost: z
      .number()
      .int()
      .min(0)
      .nullable()
      .optional()
      .describe("What one call costs against the caller's rate limit."),
  },
  run: async ({ api }, { lexicon, indexed, backfill, rate_limited, token_cost }) => {
    const id = lexicon.id;
    const row = await stored(api, id);
    const keptCost =
      token_cost !== undefined ? token_cost : (row?.token_cost as number | null | undefined);
    const answer = asObject(
      await api.send({
        method: "POST",
        path: "/lexicons",
        body: {
          lexicon_json: lexicon,
          backfill: backfill ?? (row ? Boolean(row.backfill) : false),
          ...(indexed !== undefined ? { indexed } : {}),
          ...(rate_limited !== undefined ? { rate_limited } : {}),
          ...(keptCost != null ? { token_cost: keptCost } : {}),
        },
      }),
    );
    const issues = Array.isArray(answer.issues) ? answer.issues : [];
    return {
      summary: `${row ? "Updated" : "Created"} ${id}${typeof answer.revision === "number" ? ` (revision ${answer.revision})` : ""}.`,
      data: { lexicon: answer },
      ...(issues.length
        ? {
            warnings: [
              `The instance noted ${issues.length} issue${issues.length === 1 ? "" : "s"}; see data.lexicon.issues.`,
            ],
          }
        : {}),
    };
  },
});

export const networkLexiconAdd = tool({
  name: "network_lexicon_add",
  title: "Follow a network lexicon",
  description:
    "Follows a lexicon published on the network by its authority, so this instance can index its records.",
  tier: "write",
  idempotent: true,
  input: {
    nsid,
    indexed: z.boolean().optional().describe("Whether to index its records."),
    backfill: z
      .boolean()
      .default(false)
      .describe("Whether to backfill existing records from the network."),
  },
  run: async ({ api }, body) => {
    const answer = await api.send({ method: "POST", path: "/network-lexicons", body });
    return { summary: `Following ${body.nsid}.`, data: { network_lexicon: asObject(answer) } };
  },
});

export const lexiconDelete = tool({
  name: "lexicon_delete",
  title: "Delete a lexicon",
  description:
    "Deletes a lexicon from the instance. With delete_records, it also starts a job that deletes every record indexed under it, including records a script chose to keep.",
  tier: "destructive",
  drifts: true,
  input: {
    id: nsid,
    delete_records: z
      .boolean()
      .default(false)
      .describe("Also delete every record indexed under it."),
  },
  preview: async ({ api }, { id, delete_records }) => {
    const count = await recordCount(api, id);
    return delete_records
      ? `Deletes lexicon ${id} and the ${records(count)} it holds.`
      : `Deletes lexicon ${id}. It holds ${records(count)}, which aren't deleted with it.`;
  },
  run: async ({ api }, { id, delete_records }) => {
    const answer = await api.send({
      method: "DELETE",
      path: `/lexicons/${seg(id)}`,
      query: delete_records ? { delete_records: true } : {},
    });
    const job = asObject(answer).job_id;
    return {
      summary: `Deleted ${id}.${typeof job === "string" ? ` Its records are being deleted by job ${job}; follow it with job_get.` : ""}`,
      data: { id, delete_records, ...(typeof job === "string" ? { job_id: job } : {}) },
    };
  },
});

export const networkLexiconRemove = tool({
  name: "network_lexicon_remove",
  title: "Stop following a network lexicon",
  description:
    "Stops following a network lexicon, and with delete_records, deletes the records indexed under it.",
  tier: "destructive",
  input: {
    nsid,
    delete_records: z
      .boolean()
      .default(false)
      .describe("Also delete every record indexed under it."),
  },
  preview: async ({ api }, { nsid: id, delete_records }) => {
    const count = await recordCount(api, id);
    return delete_records
      ? `Stops following ${id} and deletes the ${records(count)} indexed under it.`
      : `Stops following ${id}. Its ${records(count)} stay stored.`;
  },
  run: async ({ api }, { nsid: id, delete_records }) => {
    await api.send({
      method: "DELETE",
      path: `/network-lexicons/${seg(id)}`,
      query: delete_records ? { delete_records: true } : {},
    });
    return { summary: `Stopped following ${id}.`, data: { nsid: id, delete_records } };
  },
});
