import { createHash, randomBytes } from "node:crypto";

const LIFETIME_MS = 5 * 60_000;

/** One-use tokens that let a destructive call run once a person has seen its preview. */
export class Confirmations {
  readonly #pending = new Map<string, { binding: string; expires: number; pin: unknown }>();

  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** `pin` is what the preview showed that the action must still match, such as a build's hash. */
  issue(binding: unknown, pin?: unknown): string {
    this.#sweep();
    const token = randomBytes(16).toString("base64url");
    this.#pending.set(token, { binding: digest(binding), expires: this.#now() + LIFETIME_MS, pin });
    return token;
  }

  /** Spends the token. Only an unexpired token issued for this exact call redeems. */
  redeem(token: string, binding: unknown): { pin: unknown } | undefined {
    this.#sweep();
    const held = this.#pending.get(token);
    if (!held) return undefined;
    this.#pending.delete(token);
    return held.binding === digest(binding) ? { pin: held.pin } : undefined;
  }

  #sweep() {
    const now = this.#now();
    for (const [token, held] of this.#pending) if (held.expires <= now) this.#pending.delete(token);
  }
}

function digest(value: unknown): string {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
