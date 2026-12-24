import { AdminClient, Limiter } from "../src/admin.ts";

export interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  headers: Record<string, string>;
}

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
type Route = Reply | ((call: Call) => Reply);

/** An instance that answers from a table of `"METHOD /path"` routes, under `/admin`. */
export function fakeInstance(routes: Record<string, Route>) {
  const calls: Call[] = [];
  const fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    const raw = init?.body ? new TextDecoder().decode(init.body as Uint8Array) : undefined;
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname.replace(/^\/admin/, ""),
      query: Object.fromEntries(url.searchParams),
      body: raw ? JSON.parse(raw) : undefined,
      headers: { ...(init?.headers as Record<string, string>) },
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    const reply = typeof route === "function" ? route(call) : route;
    if (!reply)
      return new Response(JSON.stringify({ error: "NotFound", message: "no route" }), {
        status: 404,
      });
    const status = reply.status ?? 200;
    const body = reply.body === undefined ? null : JSON.stringify(reply.body);
    return new Response(status === 204 ? null : body, { status, headers: reply.headers });
  }) as typeof globalThis.fetch;
  const admin = new AdminClient({
    url: "https://hv.example.test",
    credentials: { headers: async () => ({ authorization: "Bearer hv_test" }) },
    fetch,
    sleep: async () => {},
    limiter: new Limiter(4),
  });
  return { admin, calls };
}
