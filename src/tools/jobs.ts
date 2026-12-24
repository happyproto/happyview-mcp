import { z } from "zod";
import { AdminError, seg } from "../admin.ts";
import { tool } from "../tool.ts";
import { asObject, cursor, dir, limit, listed, nsid, page, quoted } from "./common.ts";

const jobId = z.string().min(1).describe("The job's id, from jobs_list.");

export const jobsList = tool({
  name: "jobs_list",
  title: "Jobs",
  description:
    "Background jobs on the instance, backfills included, newest first: scheduled scripts, deletes, backfills, and the like, with their status and progress.",
  tier: "read",
  untrusted: true,
  input: {
    status: z
      .string()
      .optional()
      .describe("pending, running, pausing, paused, cancelling, completed, failed, or cancelled."),
    type: z
      .string()
      .optional()
      .describe("A job type, such as happyview.backfill or a job.run script's NSID."),
    q: z.string().optional().describe("Search job ids, types, and errors."),
    dir,
    cursor,
    limit: limit(25),
  },
  run: async ({ api }, args) => {
    const p = page(
      await api.send({ method: "GET", path: "/jobs", query: { ...args, include: "backfills" } }),
      "jobs",
    );
    return { summary: listed("job", p), data: { ...p } };
  },
});

export const jobGet = tool({
  name: "job_get",
  title: "Job",
  description:
    "One job: its status, progress, error, and, for a backfill, its stage and repo counts.",
  tier: "read",
  untrusted: true,
  input: { id: jobId },
  run: async ({ api }, { id }) => {
    const job = asObject(await api.send({ method: "GET", path: `/jobs/${seg(id)}` }));
    return { summary: `Job ${id}: ${quoted(job.status ?? "status unknown", 40)}.`, data: { job } };
  },
});

export const jobLogs = tool({
  name: "job_logs",
  title: "Job logs",
  description: "What a job logged, oldest first.",
  tier: "read",
  untrusted: true,
  input: { id: jobId, cursor, limit: limit(100) },
  run: async ({ api }, { id, ...query }) => {
    const p = page(await api.send({ method: "GET", path: `/jobs/${seg(id)}/logs`, query }), "logs");
    return { summary: listed("log line", p), data: { ...p } };
  },
});

export const backfillGet = tool({
  name: "backfill_get",
  title: "Backfill failures",
  description:
    "Why a backfill's repos failed: failure counts by kind, a page of failed repos, and which PDSes they were on. Use job_get for the backfill's progress.",
  tier: "read",
  untrusted: true,
  input: {
    id: jobId,
    kind: z.string().optional().describe("Only failures of this kind, such as timeout."),
    cursor,
    limit: limit(25),
  },
  run: async ({ api }, { id, ...query }) => {
    const [errors, pds] = await Promise.all([
      api.send({ method: "GET", path: `/backfill/${seg(id)}/errors`, query }),
      api.send({ method: "GET", path: `/backfill/${seg(id)}/pds-summary` }).catch(() => null),
    ]);
    const e = asObject(errors);
    return {
      summary: `Failures for backfill ${id}.`,
      data: { errors: e, pds_summary: pds },
    };
  },
});

export const backfillStart = tool({
  name: "backfill_start",
  title: "Start a backfill",
  description:
    "Starts a backfill: fetches existing records from the network for one collection, one or more accounts, or both. Follow it with job_get.",
  tier: "write",
  input: {
    collection: nsid.optional().describe("The record collection to backfill."),
    did: z.string().optional().describe("One account to backfill."),
    dids: z.array(z.string()).max(1000).optional().describe("Several accounts to backfill."),
    source: z
      .enum(["auto", "replay", "crawl"])
      .optional()
      .describe("Where to read from; the instance's default when left out."),
  },
  run: async ({ api }, body) => {
    if (!body.collection && !body.did && !body.dids?.length) {
      throw new AdminError(
        "InvalidRequest",
        "Name a collection, a did, or dids to backfill.",
        undefined,
        false,
      );
    }
    const job = asObject(await api.send({ method: "POST", path: "/backfill", body }));
    return {
      summary: `Started backfill ${quoted(job.id ?? "", 64)}. Follow it with job_get.`,
      data: { job },
    };
  },
});

export const jobControl = tool({
  name: "job_control",
  title: "Pause, resume, or cancel a job",
  description:
    "Pauses, resumes, or cancels a job or backfill, or, for a finished backfill, starts a new one for just the repos that failed.",
  tier: "write",
  input: {
    id: jobId,
    action: z.enum(["pause", "resume", "cancel", "retry_failed"]),
    kinds: z
      .array(z.string())
      .optional()
      .describe("For retry_failed: only repos that failed with these kinds."),
  },
  run: async ({ api }, { id, action, kinds }) => {
    if (action === "retry_failed") {
      const job = asObject(
        await api.send({
          method: "POST",
          path: `/backfill/${seg(id)}/retry-failed`,
          body: kinds ? { kinds } : {},
        }),
      );
      return {
        summary: `Started backfill ${quoted(job.id ?? "", 64)} for the failed repos.`,
        data: { job },
      };
    }
    let answer: unknown;
    try {
      answer = await api.send({ method: "POST", path: `/jobs/${seg(id)}/${action}` });
    } catch (cause) {
      if (!(cause instanceof AdminError && cause.code === "NotFound")) throw cause;
      answer = await api.send({ method: "POST", path: `/backfill/${seg(id)}/${action}` });
    }
    return { summary: `Asked job ${id} to ${action}.`, data: { id, action, answer } };
  },
});
