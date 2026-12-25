export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type QueryValue = string | number | boolean | null | undefined;

export interface AdminRequest {
  method: Method;
  /** Under `/admin`, with each segment already encoded (see `seg`). */
  path: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
}

/** A request as it goes on the wire, for credentials that sign it. */
export interface OutgoingRequest {
  method: Method;
  url: URL;
  body: Uint8Array | undefined;
  contentType: string | undefined;
}

export interface Credentials {
  headers(request: OutgoingRequest): Promise<Record<string, string>>;
  /** Sends the request itself, for credentials that prove a key on every request (DPoP). */
  send?(url: URL, init: RequestInit): Promise<Response>;
  /**
   * After a 401: whether fresh credentials are now held, so the request is
   * worth sending once more (a short-lived ticket that expired in flight).
   */
  renew?(): Promise<boolean>;
}

export type ErrorCode =
  | "AuthRequired"
  | "Forbidden"
  | "NotFound"
  | "InvalidRequest"
  | "Conflict"
  | "RateLimited"
  | "Unavailable"
  | "NotAvailable"
  | (string & {});

const ADMIN_ERROR = Symbol.for("@happyview/mcp/AdminError");

export class AdminError extends Error {
  /** Matches an AdminError from any copy of this package, as when two are installed. */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return typeof value === "object" && value !== null && ADMIN_ERROR in value;
  }

  readonly [ADMIN_ERROR] = true;
  readonly code: ErrorCode;
  readonly status: number | undefined;
  readonly retryable: boolean;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    status: number | undefined,
    retryable: boolean,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AdminError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.details = details;
  }
}

/** At most `size` tasks at once; the rest wait in order. */
export class Limiter {
  #active = 0;
  readonly #waiting: (() => void)[] = [];
  readonly size: number;

  constructor(size: number) {
    this.size = size;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#active >= this.size) await new Promise<void>((go) => this.#waiting.push(go));
    this.#active++;
    try {
      return await task();
    } finally {
      this.#active--;
      this.#waiting.shift()?.();
    }
  }
}

/** Shared by every client in the process, so no agent loop floods an instance. */
export const everywhere = new Limiter(4);

const MAX_RETRY_AFTER_SECS = 10;
const TIMEOUT_MS = 30_000;

/** One path segment. `.` and `..` are refused: a URL parser would resolve them away. */
export const seg = (s: string) => {
  if (s === "." || s === ".." || s === "") {
    throw new AdminError(
      "InvalidRequest",
      `${JSON.stringify(s)} isn't a valid id.`,
      undefined,
      false,
    );
  }
  return encodeURIComponent(s);
};

export interface AdminClientOptions {
  url: string;
  credentials: Credentials;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  limiter?: Limiter;
  /** Allow http:// to a host other than this machine. */
  insecure?: boolean;
}

export class AdminClient {
  readonly url: string;
  readonly #credentials: Credentials;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #global: Limiter;
  readonly #own = new Limiter(1);

  constructor(options: AdminClientOptions) {
    this.url = normalizeUrl(options.url, options.insecure);
    this.#credentials = options.credentials;
    this.#fetch = options.fetch ?? fetch;
    this.#sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#global = options.limiter ?? everywhere;
  }

  send<T = unknown>(request: AdminRequest): Promise<T> {
    return this.#own.run(() => this.#global.run(() => this.#attempt<T>(request, true, true)));
  }

  async #attempt<T>(request: AdminRequest, mayRetry: boolean, mayRenew: boolean): Promise<T> {
    const url = new URL(`${this.url}/admin${request.path}`);
    for (const [k, v] of Object.entries(request.query ?? {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const body =
      request.body === undefined
        ? undefined
        : new TextEncoder().encode(JSON.stringify(request.body));
    const contentType = body ? "application/json" : undefined;
    const headers = await this.#credentials.headers({
      method: request.method,
      url,
      body,
      contentType,
    });
    if (contentType) headers["content-type"] = contentType;
    headers.accept = "application/json";

    let response: Response;
    try {
      const init: RequestInit = {
        method: request.method,
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      };
      response = await (this.#credentials.send
        ? this.#credentials.send(url, init)
        : this.#fetch(url, init));
    } catch (cause) {
      throw new AdminError(
        "Unavailable",
        `Couldn't reach ${this.url}: ${cause instanceof Error ? cause.message : String(cause)}`,
        undefined,
        true,
      );
    }

    if (response.status === 429 && mayRetry) {
      const wait = retryAfter(response.headers.get("retry-after"));
      if (wait !== null && wait <= MAX_RETRY_AFTER_SECS) {
        await this.#sleep(wait * 1000);
        return this.#attempt<T>(request, false, mayRenew);
      }
    }

    if (response.status === 401 && mayRenew && (await this.#credentials.renew?.())) {
      await response.body?.cancel();
      return this.#attempt<T>(request, mayRetry, false);
    }

    const text = await response.text();
    if (!response.ok) throw errorFrom(response.status, text);
    if (text.trim() === "") return null as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new AdminError(
        "Unavailable",
        "The instance answered with something that isn't JSON.",
        response.status,
        true,
      );
    }
  }
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const isLoopback = (url: URL) => LOOPBACK.has(url.hostname);

export function normalizeUrl(raw: string, insecure = false): string {
  const url = new URL(raw.trim());
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${raw} isn't an http or https URL`);
  }
  if (url.protocol === "http:" && !isLoopback(url) && !insecure) {
    throw new Error(
      `${raw} isn't https. Credentials would cross the network in the clear; pass --insecure if you mean it.`,
    );
  }
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

function retryAfter(header: string | null): number | null {
  if (header === null) return null;
  const secs = Number(header.trim());
  return Number.isFinite(secs) && secs >= 0 ? Math.ceil(secs) : null;
}

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_.]*$/;

export function errorFrom(status: number, text: string): AdminError {
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>;
    }
  } catch {}
  const said = typeof parsed.error === "string" ? parsed.error : undefined;
  const message = typeof parsed.message === "string" ? parsed.message : undefined;
  const named = said !== undefined && IDENTIFIER.test(said) ? said : undefined;
  const { error: _e, message: _m, ...details }: Record<string, unknown> = parsed;
  const explained =
    message ?? (named ? undefined : said) ?? (text.trim().slice(0, 300) || `HTTP ${status}`);
  const code = codeFor(status, named);
  if (named !== undefined && named !== code) details.reason = named;
  return new AdminError(
    code,
    explained,
    status,
    status >= 500 || status === 429,
    Object.keys(details).length > 0 ? details : undefined,
  );
}

function codeFor(status: number, named: string | undefined): ErrorCode {
  if (status === 401) return "AuthRequired";
  if (status === 403) return named === "FeatureDisabled" ? "NotAvailable" : "Forbidden";
  if (status === 404) return named === "FeatureDisabled" ? "NotAvailable" : "NotFound";
  if (status === 409 || status === 412) return "Conflict";
  if (status === 429) return "RateLimited";
  if (status >= 500) return "Unavailable";
  if (status >= 400) return named ?? "InvalidRequest";
  return named ?? "Unavailable";
}
