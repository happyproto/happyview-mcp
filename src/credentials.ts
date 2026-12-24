import type { Credentials } from "./admin.ts";

/** An admin API key (`hv_…`), sent as a bearer token. */
export function apiKeyCredentials(key: string): Credentials {
  const trimmed = key.trim();
  if (!trimmed.startsWith("hv_")) throw new Error("A HappyView API key starts with hv_.");
  return { headers: async () => ({ authorization: `Bearer ${trimmed}` }) };
}
