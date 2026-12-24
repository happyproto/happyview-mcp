import { z } from "zod";
import { seg } from "../admin.ts";
import { tool } from "../tool.ts";
import { asObject, cursor, dir, limit, listed, nsid, page } from "./common.ts";

const atUri = z
  .string()
  .regex(/^at:\/\/[^/]+\/[^/]+\/[^/]+$/, "an AT URI, at://<did>/<collection>/<rkey>")
  .describe("The record's AT URI, at://<did>/<collection>/<rkey>.");

export const recordsList = tool({
  name: "records_list",
  title: "Records",
  description:
    "Records the instance has indexed in one collection, newest first by default. Filter by author DID, indexing time, or one top-level field's value.",
  tier: "read",
  untrusted: true,
  input: {
    collection: nsid.describe("The record lexicon's NSID."),
    did: z.string().optional().describe("Only records by this DID."),
    after: z.string().optional().describe("Only records indexed after this RFC 3339 time."),
    before: z.string().optional().describe("Only records indexed before this RFC 3339 time."),
    field: z.string().optional().describe("A top-level field to match; needs value."),
    value: z.string().optional().describe("The value field must equal."),
    dir,
    cursor,
    limit: limit(25),
  },
  run: async ({ admin }, { dir: direction, ...args }) => {
    const query = { ...args, ...(direction ? { sort: "indexed_at", dir: direction } : {}) };
    const p = page(await admin.send({ method: "GET", path: "/records", query }), "records");
    return { summary: listed("record", p), data: { ...p } };
  },
});

export const recordDelete = tool({
  name: "record_delete",
  title: "Delete a record",
  description:
    "Deletes one record from the instance's index. It stays in its author's repository, so the network can bring it back unless the author deletes it there too.",
  tier: "destructive",
  input: { uri: atUri },
  preview: async (_ctx, { uri }) => `Deletes ${uri} from this instance's index.`,
  run: async ({ admin }, { uri }) => {
    await admin.send({ method: "DELETE", path: "/records", query: { uri } });
    return { summary: `Deleted ${uri}.`, data: { uri } };
  },
});

export const collectionDelete = tool({
  name: "collection_delete",
  title: "Delete every record in a collection",
  description:
    "Starts a job that deletes every record the instance has indexed in one collection. The lexicon itself stays.",
  tier: "destructive",
  input: { collection: nsid.describe("The record lexicon's NSID.") },
  preview: async ({ admin }, { collection }) => {
    let count: unknown;
    try {
      count = asObject(
        await admin.send({ method: "GET", path: `/lexicons/${seg(collection)}/record-count` }),
      ).count;
    } catch {}
    return `Deletes ${typeof count === "number" ? `all ${count}` : "every"} record${count === 1 ? "" : "s"} indexed in ${collection}.`;
  },
  run: async ({ admin }, { collection }) => {
    const answer = asObject(
      await admin.send({ method: "DELETE", path: "/records/collection", query: { collection } }),
    );
    const job = answer.job_id;
    return {
      summary: `Deleting the records in ${collection}${typeof job === "string" ? ` with job ${job}; follow it with job_get` : ""}.`,
      data: { collection, ...answer },
    };
  },
});
