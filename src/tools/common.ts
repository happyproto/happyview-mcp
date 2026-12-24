import { z } from "zod";

export const cursor = z
  .string()
  .optional()
  .describe("The cursor from the previous page's answer; leave it out for the first page.");

export const limit = (fallback = 25) =>
  z.number().int().min(1).max(100).default(fallback).describe("How many to return, up to 100.");

export const dir = z.enum(["asc", "desc"]).optional().describe("Sort direction.");

export const nsid = z
  .string()
  .regex(
    /^[a-zA-Z]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/,
    "an NSID, such as com.example.post",
  )
  .describe("An NSID, such as com.example.post.");

export interface Page {
  items: unknown[];
  cursor: string | null;
}

/** A list answer as either a bare array or `{ [key]: [...], cursor }`. */
export function page(raw: unknown, key: string): Page {
  if (Array.isArray(raw)) return { items: raw, cursor: null };
  const obj = (raw ?? {}) as Record<string, unknown>;
  const items = obj[key];
  const next = obj.cursor;
  return {
    items: Array.isArray(items) ? items : [],
    cursor: typeof next === "string" && next !== "" ? next : null,
  };
}

/** Trims a bare array to `limit`, for routes that don't paginate. */
export function capped(items: unknown[], max: number): Page & { total: number } {
  return { items: items.slice(0, max), cursor: null, total: items.length };
}

export function listed(what: string, p: Page): string {
  const n = p.items.length;
  const more = p.cursor ? " More are available: pass the cursor for the next page." : "";
  return `${n} ${what}${n === 1 ? "" : "s"}.${more}`;
}

const SECRET_KEY =
  /^(.*_)?(secrets?|password|passphrase|private_key|api_key|access_token|refresh_token|token|credentials?)$/i;

export const namesSecret = (name: string) => SECRET_KEY.test(name);

/** Masks values under keys that name secrets, for answers that aren't record data. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) && (typeof v === "string" || typeof v === "number")
          ? "[withheld]"
          : redact(v),
      ]),
    );
  }
  return value;
}

export const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v };
