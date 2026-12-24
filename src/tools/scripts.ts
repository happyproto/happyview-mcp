import { z } from "zod";
import { seg } from "../admin.ts";
import { tool } from "../tool.ts";
import { asObject, capped, listed } from "./common.ts";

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
  run: async ({ admin }, { suffix }) => {
    const [scripts, derelict] = await Promise.all([
      admin.send<unknown[]>({ method: "GET", path: "/scripts", query: { suffix } }),
      admin.send<unknown[]>({ method: "GET", path: "/scripts/derelict-hooks" }).catch(() => []),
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
  run: async ({ admin }, { id }) => {
    const script = asObject(await admin.send({ method: "GET", path: `/scripts/${seg(id)}` }));
    return {
      summary: `Script ${id} (${String(script.script_type ?? "unknown language")}).`,
      data: { script },
    };
  },
});

export const scriptPut = tool({
  name: "script_put",
  title: "Create or replace a script",
  description:
    "Creates the script for a trigger, or replaces its source. The instance checks the source with the language's interpreter and refuses it if it doesn't load. Use script_languages to see which languages are installed.",
  tier: "write",
  idempotent: true,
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
  run: async ({ admin }, input) => {
    const script = asObject(await admin.send({ method: "POST", path: "/scripts", body: input }));
    return { summary: `Saved script ${input.id}.`, data: { script: summarize(script) } };
  },
});

export const scriptLanguages = tool({
  name: "script_languages",
  title: "Script languages",
  description: "The languages this instance's installed interpreters run.",
  tier: "read",
  input: {},
  run: async ({ admin }) => {
    const languages = await admin.send<string[]>({ method: "GET", path: "/scripts/languages" });
    return {
      summary: `Installed: ${(languages ?? []).join(", ") || "none"}.`,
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
  run: async ({ admin }, { id }) => {
    await admin.send({ method: "DELETE", path: `/scripts/${seg(id)}` });
    return { summary: `Deleted script ${id}.`, data: { id } };
  },
});
