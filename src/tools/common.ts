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

/**
 * Text from outside the instance's admins (a plugin manifest, a record), made
 * safe to put in a sentence: one line, capped, and in quotes, so it reads as
 * data rather than as part of the message around it.
 */
export function quoted(value: unknown, max = 80): string {
  const line = String(value ?? "")
    .replace(/\p{Cc}|[\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return JSON.stringify(line.length > max ? `${line.slice(0, max - 1)}…` : line);
}

/** Only the named fields of `o`, so a field an instance adds later isn't shown until it's reviewed. */
export function pick(o: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
}

export const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v };
