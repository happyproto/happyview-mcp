import { z } from "zod";
import { AdminError, seg } from "../admin.ts";
import { tool } from "../tool.ts";
import { asObject, cursor, limit, listed, nsid, page } from "./common.ts";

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
  run: async ({ admin }, { resolved, ...query }) => {
    const p = page(
      await admin.send({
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
  run: async ({ admin }, args) => {
    const letter = asObject(
      await admin.send({ method: "GET", path: `/dead-letters/${seg(args.id)}` }),
    );
    return { summary: `Dead letter ${args.id}.`, data: { dead_letter: letter } };
  },
});

export const deadLettersRetry = tool({
  name: "dead_letters_retry",
  title: "Retry dead letters",
  description:
    "Runs the script again for dead letters: one by id, or every unresolved one, optionally in one collection. With reindex, fetches the record fresh from its PDS first (record events only). Fix the script before retrying.",
  tier: "write",
  input: {
    id: id.optional().describe("One dead letter. Leave it out to retry every unresolved one."),
    collection: nsid.optional().describe("With no id: only this collection's dead letters."),
    reindex: z
      .boolean()
      .default(false)
      .describe("Fetch the record fresh from its PDS before running the script."),
  },
  run: async ({ admin }, { id: one, collection, reindex }) => {
    const verb = reindex ? "reindex" : "retry";
    if (one) {
      if (collection) {
        throw new AdminError(
          "InvalidRequest",
          "Give either id or collection, not both.",
          undefined,
          false,
        );
      }
      const answer = await admin.send({
        method: "POST",
        path: `/dead-letters/${seg(one)}/${verb}`,
      });
      return { summary: `Asked to ${verb} dead letter ${one}.`, data: { id: one, answer } };
    }
    const answer = asObject(
      await admin.send({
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
  preview: async ({ admin }, args) => {
    let what = "";
    try {
      const d = asObject(
        await admin.send({ method: "GET", path: `/dead-letters/${seg(args.id)}` }),
      );
      const trigger = d.trigger_id ?? d.lexicon_id ?? d.collection;
      what = trigger ? ` (${String(trigger)})` : "";
    } catch {}
    return `Dismisses dead letter ${args.id}${what}; its event won't be processed.`;
  },
  run: async ({ admin }, args) => {
    await admin.send({ method: "POST", path: `/dead-letters/${seg(args.id)}/dismiss` });
    return { summary: `Dismissed dead letter ${args.id}.`, data: { id: args.id } };
  },
});
