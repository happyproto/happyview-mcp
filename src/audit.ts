import { appendFile } from "node:fs/promises";
import type { Tier } from "./tool.ts";

export interface AuditEntry {
  tool: string;
  tier: Tier;
  target: string;
  outcome: "ok" | "confirmation_required" | "declined" | "error";
  error?: string;
}

export type Audit = (entry: AuditEntry) => Promise<void>;

/** One JSON line per write or destructive call. Argument values are never written. */
export function fileAudit(path: string): Audit {
  return async (entry) => {
    const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
    await appendFile(path, `${line}\n`, { mode: 0o600 });
  };
}
