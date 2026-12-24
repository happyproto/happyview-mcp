import { describe, expect, it } from "vitest";
import { AdminClient, AdminError, errorFrom, Limiter, normalizeUrl, seg } from "../src/admin.ts";
import { apiKeyCredentials } from "../src/credentials.ts";
import { fakeInstance } from "./fake.ts";

describe("errorFrom", () => {
  it("keeps a named error under a 4xx", () => {
    const e = errorFrom(400, JSON.stringify({ error: "InvalidLexicon", message: "bad" }));
    expect(e.code).toBe("InvalidLexicon");
    expect(e.message).toBe("bad");
    expect(e.retryable).toBe(false);
  });

  it("maps a missing permission to Forbidden and keeps the reason", () => {
    const e = errorFrom(
      403,
      JSON.stringify({ error: "InsufficientPermissions", message: "Missing permission: x" }),
    );
    expect(e.code).toBe("Forbidden");
    expect(e.details?.reason).toBe("InsufficientPermissions");
  });

  it("treats a sentence in error as the message", () => {
    const e = errorFrom(400, JSON.stringify({ error: "the lexicon has no defs", issues: [1] }));
    expect(e.code).toBe("InvalidRequest");
    expect(e.message).toBe("the lexicon has no defs");
    expect(e.details?.issues).toEqual([1]);
  });

  it("marks 5xx retryable", () => {
    const e = errorFrom(
      500,
      JSON.stringify({ error: "Internal server error", correlationId: "abc" }),
    );
    expect(e.code).toBe("Unavailable");
    expect(e.retryable).toBe(true);
    expect(e.details?.correlationId).toBe("abc");
  });

  it("copes with a body that isn't JSON", () => {
    expect(errorFrom(502, "<html>bad gateway</html>").message).toBe("<html>bad gateway</html>");
  });
});

describe("AdminClient", () => {
  it("sends the credentials, the query, and a JSON body", async () => {
    const { admin, calls } = fakeInstance({ "POST /lexicons": { body: { id: "a.b.c" } } });
    await admin.send({
      method: "POST",
      path: "/lexicons",
      query: { x: 1, skip: undefined },
      body: { a: 1 },
    });
    expect(calls[0]!.headers.authorization).toBe("Bearer hv_test");
    expect(calls[0]!.headers["content-type"]).toBe("application/json");
    expect(calls[0]!.query).toEqual({ x: "1" });
    expect(calls[0]!.body).toEqual({ a: 1 });
  });

  it("retries a 429 once after Retry-After", async () => {
    let n = 0;
    const { admin } = fakeInstance({
      "GET /stats": () =>
        n++ === 0 ? { status: 429, headers: { "retry-after": "2" } } : { body: { ok: true } },
    });
    expect(await admin.send({ method: "GET", path: "/stats" })).toEqual({ ok: true });
    expect(n).toBe(2);
  });

  it("gives up on a long Retry-After", async () => {
    const { admin } = fakeInstance({
      "GET /stats": {
        status: 429,
        headers: { "retry-after": "60" },
        body: { error: "RateLimited" },
      },
    });
    await expect(admin.send({ method: "GET", path: "/stats" })).rejects.toMatchObject({
      code: "RateLimited",
    });
  });

  it("answers null for an empty body", async () => {
    const { admin } = fakeInstance({ "DELETE /scripts/x": { status: 204 } });
    expect(await admin.send({ method: "DELETE", path: "/scripts/x" })).toBeNull();
  });

  it("turns a network failure into Unavailable", async () => {
    const admin = new AdminClient({
      url: "https://hv.example.test",
      credentials: { headers: async () => ({}) },
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(admin.send({ method: "GET", path: "/stats" })).rejects.toMatchObject({
      code: "Unavailable",
      retryable: true,
    });
  });
});

describe("Limiter", () => {
  it("never runs more than its size at once", async () => {
    const limiter = new Limiter(2);
    let active = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 6 }, () =>
        limiter.run(async () => {
          peak = Math.max(peak, ++active);
          await new Promise((r) => setTimeout(r, 5));
          active--;
        }),
      ),
    );
    expect(peak).toBe(2);
  });
});

describe("normalizeUrl", () => {
  it("drops trailing slashes, queries, and fragments", () => {
    expect(normalizeUrl("https://hv.example.com/base/?x=1#y")).toBe("https://hv.example.com/base");
  });

  it("refuses other schemes", () => {
    expect(() => normalizeUrl("ftp://x")).toThrow();
  });

  it("allows http only to this machine, unless told otherwise", () => {
    expect(normalizeUrl("http://127.0.0.1:5351")).toBe("http://127.0.0.1:5351");
    expect(normalizeUrl("http://localhost:5351")).toBe("http://localhost:5351");
    expect(normalizeUrl("http://[::1]:5351")).toBe("http://[::1]:5351");
    expect(() => normalizeUrl("http://hv.example.com")).toThrow(/--insecure/);
    expect(normalizeUrl("http://hv.example.com", true)).toBe("http://hv.example.com");
  });
});

describe("AdminError", () => {
  it("is recognised across copies of the package", () => {
    const foreign = Object.assign(new Error("x"), {
      [Symbol.for("@happyview/mcp/AdminError")]: true,
    });
    expect(foreign instanceof AdminError).toBe(true);
    expect(new Error("x") instanceof AdminError).toBe(false);
    expect(new AdminError("NotFound", "x", 404, false) instanceof AdminError).toBe(true);
  });
});

describe("seg", () => {
  it("encodes one path segment", () => {
    expect(seg("xrpc.query:a/b")).toBe("xrpc.query%3Aa%2Fb");
  });

  it("refuses ids a URL parser would resolve away", () => {
    for (const id of [".", "..", ""]) expect(() => seg(id), id).toThrow(AdminError);
  });
});

describe("apiKeyCredentials", () => {
  it("refuses something that isn't an API key", () => {
    expect(() => apiKeyCredentials("abc")).toThrow();
  });

  it("sends the key as a bearer token", async () => {
    const headers = await apiKeyCredentials(" hv_abc ").headers({} as never);
    expect(headers).toEqual({ authorization: "Bearer hv_abc" });
  });
});

it("AdminError is an Error", () => {
  expect(new AdminError("X", "m", 400, false)).toBeInstanceOf(Error);
});

it("renews credentials once after a 401", async () => {
  let n = 0;
  let renewed = 0;
  const admin = new AdminClient({
    url: "https://hv.example.test",
    credentials: {
      headers: async () => ({ authorization: `T ${renewed}` }),
      renew: async () => ++renewed > 0,
    },
    fetch: async (_url, init) => {
      n++;
      const auth = ((init?.headers ?? {}) as Record<string, string>).authorization;
      return auth === "T 1"
        ? new Response(JSON.stringify({ ok: true }))
        : new Response(JSON.stringify({ error: "ticket_expired" }), { status: 401 });
    },
  });
  expect(await admin.send({ method: "GET", path: "/stats" })).toEqual({ ok: true });
  expect([n, renewed]).toEqual([2, 1]);
});
