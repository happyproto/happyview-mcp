import { z } from "zod";
import { type AdminClient, AdminError, seg } from "../admin.ts";
import { tool } from "../tool.ts";
import { asObject, cursor, limit, listed, nsid, page, quoted } from "./common.ts";

const id = z.string().min(1).describe("The dead letter's id, from dead_letters_list.");

export const deadLettersList = tool({
  name: "dead_letters_list",
  title: "Dead letters",
  description:
    "Events a script failed on after every retry, unresolved by default: the trigger, the collection, the error, and how many attempts were made.",
  tier: "read",
  untrusted: true,
  input: {
    collection: nsid.optional().describe("Only dead letters for this collection."),
    resolved: z.boolean().default(false).describe("List resolved dead letters instead."),
    cursor,
    limit: limit(25),
  },
  run: async ({ api }, { resolved, ...query }) => {
    const p = page(
      await api.send({
        method: "GET",
        path: "/dead-letters",
        query: { ...query, resolved: String(resolved) },
      }),
      "dead_letters",
    );
    return {
      summary: listed(resolved ? "resolved dead letter" : "unresolved dead letter", p),
      data: { ...p },
    };
  },
});

export const deadLetterGet = tool({
  name: "dead_letter_get",
  title: "Dead letter",
  description: "One dead letter, with the event it failed on and the full error.",
  tier: "read",
  untrusted: true,
  input: { id },
  run: async ({ api }, args) => {
    const letter = asObject(
      await api.send({ method: "GET", path: `/dead-letters/${seg(args.id)}` }),
    );
    return { summary: `Dead letter ${args.id}.`, data: { dead_letter: letter } };
  },
});

const reindex = z
  .boolean()
  .default(false)
  .describe("Fetch the record fresh from its PDS before running the script (record events only).");

export const deadLetterRetry = tool({
  name: "dead_letter_retry",
  title: "Retry a dead letter",
  description:
    "Runs the script again for one dead letter. With reindex, fetches the record fresh from its PDS first. Fix the script before retrying.",
  tier: "write",
  input: { id, reindex },
  run: async ({ api }, { id: one, reindex: fresh }) => {
    const verb = fresh ? "reindex" : "retry";
    const answer = await api.send({ method: "POST", path: `/dead-letters/${seg(one)}/${verb}` });
    return { summary: `Asked to ${verb} dead letter ${one}.`, data: { id: one, answer } };
  },
});

async function unresolved(api: AdminClient, collection: string | undefined) {
  const counted = asObject(
    await api.send({ method: "GET", path: "/dead-letters/count", query: { collection } }),
  );
  return typeof counted.count === "number" ? counted.count : undefined;
}

export const deadLettersRetryAll = tool({
  name: "dead_letters_retry_all",
  title: "Retry every dead letter",
  description:
    "Runs the script again for every unresolved dead letter, optionally in one collection. Each retry runs the script with the instance's variables, so the preview gives the count first. Fix the script before retrying.",
  tier: "destructive",
  input: { collection: nsid.optional().describe("Only this collection's dead letters."), reindex },
  preview: async ({ api }, { collection, reindex: fresh }) => {
    const count = await unresolved(api, collection);
    return {
      text: `${fresh ? "Reindexes and retries" : "Retries"} ${count ?? "every"} unresolved dead letter${count === 1 ? "" : "s"}${collection ? ` in ${collection}` : ""}.`,
      pin: count,
    };
  },
  run: async ({ api, pin }, { collection, reindex: fresh }) => {
    const verb = fresh ? "reindex" : "retry";
    const count = await unresolved(api, collection);
    if (typeof pin === "number" && typeof count === "number" && count > pin) {
      throw new AdminError(
        "Conflict",
        `There are ${count} unresolved dead letters now, more than the ${pin} previewed. Call again without confirm to review.`,
        undefined,
        false,
      );
    }
    const answer = asObject(
      await api.send({
        method: "POST",
        path: `/dead-letters/bulk/${verb}`,
        body: { all: true, ...(collection ? { collection } : {}) },
      }),
    );
    return {
      summary: `Asked to ${verb} every unresolved dead letter${collection ? ` in ${collection}` : ""}.`,
      data: { answer },
    };
  },
});

export const deadLetterDismiss = tool({
  name: "dead_letter_dismiss",
  title: "Dismiss a dead letter",
  description:
    "Marks a dead letter resolved without running its script again. The event it failed on is dropped.",
  tier: "destructive",
  input: { id },
  preview: async ({ api }, args) => {
    let what = "";
    try {
      const d = asObject(await api.send({ method: "GET", path: `/dead-letters/${seg(args.id)}` }));
      const trigger = d.trigger_id ?? d.lexicon_id ?? d.collection;
      what = trigger ? ` (${quoted(trigger)})` : "";
    } catch {}
    return `Dismisses dead letter ${args.id}${what}; its event won't be processed.`;
  },
  run: async ({ api }, args) => {
    await api.send({ method: "POST", path: `/dead-letters/${seg(args.id)}/dismiss` });
    return { summary: `Dismissed dead letter ${args.id}.`, data: { id: args.id } };
  },
});
