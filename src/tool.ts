import type { z } from "zod";
import type { AdminClient } from "./admin.ts";

/** read: only reads. write: undone easily, or only starts work. destructive: can't be undone. */
export type Tier = "read" | "write" | "destructive";

export const TIERS: readonly Tier[] = ["read", "write", "destructive"];

export interface ToolContext {
  admin: AdminClient;
  /** For a confirmed destructive call: the pin its preview returned. */
  pin?: unknown;
}

export interface Preview {
  text: string;
  pin?: unknown;
}

export interface ToolOutput {
  summary: string;
  data: Record<string, unknown>;
  warnings?: string[];
}

export interface Tool<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  tier: Tier;
  input: S;
  idempotent?: boolean;
  /** Returns content written by people on the network, not by the instance's admins. */
  untrusted?: boolean;
  /** Changes something an hpy project deploys, which the next deploy would undo. */
  drifts?: boolean;
  /** What a destructive call is about to do, shown to the person before it runs. */
  preview?: (ctx: ToolContext, args: z.infer<z.ZodObject<S>>) => Promise<string | Preview>;
  run: (ctx: ToolContext, args: z.infer<z.ZodObject<S>>) => Promise<ToolOutput>;
}

export const tool = <S extends z.ZodRawShape>(t: Tool<S>): Tool => t as unknown as Tool;
