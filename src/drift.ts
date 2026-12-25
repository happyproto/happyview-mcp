import { type AdminClient, AdminError } from "./admin.ts";

interface Deployed {
  origin?: string;
  deployed_at?: string | null;
}

/**
 * A warning when the instance serves a project deployed with hpy: a change made
 * here becomes drift, and the next `hpy hv deploy` undoes it.
 */
export async function driftWarning(admin: AdminClient): Promise<string | undefined> {
  let deployed: Deployed | null;
  try {
    deployed = await admin.send<Deployed | null>({ method: "GET", path: "/project" });
  } catch (cause) {
    if (cause instanceof AdminError && cause.code === "Forbidden")
      return "Couldn't check for drift: these credentials can't read the instance's project (project:deploy). If the instance serves a project deployed with hpy, the next `hpy hv deploy` undoes this change.";
    const fromFile =
      cause instanceof AdminError &&
      (cause.code === "ProjectFromFile" || cause.details?.reason === "ProjectFromFile");
    return fromFile
      ? "This instance serves its project from files on disk, so a change made here may not survive a restart. Change the project's files instead."
      : undefined;
  }
  if (deployed?.origin !== "hpy") return undefined;
  const at = Date.parse(deployed.deployed_at ?? "");
  return `This instance serves a project deployed with hpy${Number.isNaN(at) ? "" : ` (last at ${new Date(at).toISOString()})`}. This change is drift: the next \`hpy hv deploy\` undoes it unless the project's files change too. Prefer editing the project and deploying.`;
}
