import { createHash } from "node:crypto";
import { z } from "zod";
import { AdminError, seg } from "../admin.ts";
import { tool } from "../tool.ts";
import { asObject, capped, listed, quoted } from "./common.ts";

const trigger = z
  .string()
  .regex(/^[a-z.]+:.+$/, "a trigger id, such as xrpc.query:com.example.getPosts")
  .describe(
    "The script's trigger id: <kind>:<target>, such as xrpc.query:com.example.getPosts, xrpc.procedure:com.example.createPost, record.create:com.example.post, record.index:com.example.post, job.run:com.example.sync, or hook:<plugin>/<name>.",
  );

const summarize = (s: unknown) => {
  const o = asObject(s);
  const { body: _body, ...rest } = o;
  return rest;
};

export const scriptsList = tool({
  name: "scripts_list",
  title: "Scripts",
  description:
    "The scripts this instance runs, by trigger, without their source: language, layer, whether they still need migrating, and whether an interpreter runs them. Also lists scripts on plugin hooks nothing installed reaches.",
  tier: "read",
  input: {
    suffix: z.string().optional().describe("Only scripts whose trigger targets this NSID."),
  },
  run: async ({ api }, { suffix }) => {
    const [scripts, derelict] = await Promise.all([
      api.send<unknown[]>({ method: "GET", path: "/scripts", query: { suffix } }),
      api.send<unknown[]>({ method: "GET", path: "/scripts/derelict-hooks" }).catch(() => []),
    ]);
    const p = capped((Array.isArray(scripts) ? scripts : []).map(summarize), 500);
    return {
      summary: listed("script", p),
      data: { ...p, derelict_hooks: Array.isArray(derelict) ? derelict : [] },
    };
  },
});

export const scriptGet = tool({
  name: "script_get",
  title: "Script",
  description: "One script, with its source.",
  tier: "read",
  input: { id: trigger },
  run: async ({ api }, { id }) => {
    const script = asObject(await api.send({ method: "GET", path: `/scripts/${seg(id)}` }));
    return {
      summary: `Script ${id} (${quoted(script.script_type ?? "unknown language", 40)}).`,
      data: { script },
    };
  },
});

function sourceDiff(before: string | undefined, after: string): string {
  if (before === undefined) return `New script, ${after.split("\n").length} lines.`;
  if (before === after) return "The source is unchanged.";
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const cap = (lines: string[], mark: string) =>
    (lines.length > 40 ? [...lines.slice(0, 40), `… ${lines.length - 40} more`] : lines)
      .map((l) => `${mark} ${l}`)
      .join("\n");
  return [
    `Changes lines ${start + 1}–${endA} of ${a.length}:`,
    cap(a.slice(start, endA), "-"),
    cap(b.slice(start, endB), "+"),
  ]
    .filter(Boolean)
    .join("\n");
}

export const scriptPut = tool({
  name: "script_put",
  title: "Create or replace a script",
  description:
    "Creates the script for a trigger, or replaces its source. Scripts run with the instance's variables and can reach the network, so the preview shows the change to the source. The instance checks the source with the language's interpreter and refuses it if it doesn't load. Use script_languages to see which languages are installed.",
  tier: "destructive",
  drifts: true,
  input: {
    id: trigger,
    body: z.string().min(1).describe("The script's source."),
    script_type: z
      .string()
      .optional()
      .describe(
        "The language, such as lua, javascript, or typescript. The instance's native language when left out.",
      ),
    description: z.string().optional(),
  },
  preview: async ({ api }, input) => {
    let before: string | undefined;
    try {
      const current = asObject(
        await api.send({ method: "GET", path: `/scripts/${seg(input.id)}` }),
      );
      if (typeof current.body === "string") before = current.body;
    } catch (e) {
      if (!(e instanceof AdminError && e.status === 404)) throw e;
    }
    const text = `${before === undefined ? "Creates" : "Replaces"} the script for ${input.id}.\n${sourceDiff(before, input.body)}`;
    return {
      text,
      pin: createHash("sha256")
        .update(before ?? "")
        .digest("hex"),
    };
  },
  run: async ({ api, pin }, input) => {
    let before = "";
    try {
      const current = asObject(
        await api.send({ method: "GET", path: `/scripts/${seg(input.id)}` }),
      );
      if (typeof current.body === "string") before = current.body;
    } catch (e) {
      if (!(e instanceof AdminError && e.status === 404)) throw e;
    }
    if (createHash("sha256").update(before).digest("hex") !== pin) {
      throw new AdminError(
        "Conflict",
        "The script changed since the preview. Call again without confirm to review the change as it is now.",
        undefined,
        false,
      );
    }
    const script = asObject(await api.send({ method: "POST", path: "/scripts", body: input }));
    return { summary: `Saved script ${input.id}.`, data: { script: summarize(script) } };
  },
});

export const scriptLanguages = tool({
  name: "script_languages",
  title: "Script languages",
  description: "The languages this instance's installed interpreters run.",
  tier: "read",
  input: {},
  run: async ({ api }) => {
    const languages = await api.send<string[]>({ method: "GET", path: "/scripts/languages" });
    return {
      summary: `Installed: ${(languages ?? []).map((l) => quoted(l, 40)).join(", ") || "none"}.`,
      data: { languages },
    };
  },
});

export const scriptDelete = tool({
  name: "script_delete",
  title: "Delete a script",
  description:
    "Deletes a script. Whatever triggered it stops running code: a query or procedure without a script stops being served.",
  tier: "destructive",
  drifts: true,
  input: { id: trigger },
  preview: async (_ctx, { id }) => `Deletes the script for ${id}.`,
  run: async ({ api }, { id }) => {
    await api.send({ method: "DELETE", path: `/scripts/${seg(id)}` });
    return { summary: `Deleted script ${id}.`, data: { id } };
  },
});
