# HappyView MCP

An [MCP](https://modelcontextprotocol.io) server that administers one HappyView instance. It lets an agent read an instance's lexicons, records, scripts, plugins, jobs, backfills, dead letters, event log, and metrics, and, when you allow it, change them.

It talks to the instance's admin API with an admin API key, so it works with any HappyView instance you can make a key on.

## Install

The package isn't published yet. From a checkout:

```sh
npm install
npm run build
```

That writes `dist/happyview-mcp.mjs`, which runs on Node 22.20 or later. The examples below use `npx -y @happyview/mcp`; until it's published, use `node /path/to/dist/happyview-mcp.mjs` instead.

## Use it

Create an admin API key on your instance with the permissions you want the agent to have. Then add the server to your MCP client. For Claude Code:

```sh
claude mcp add happyview \
  --env HAPPYVIEW_URL=https://api.example.com \
  --env HAPPYVIEW_API_KEY=hv_… \
  -- npx -y @happyview/mcp
```

For clients configured with JSON:

```json
{
  "mcpServers": {
    "happyview": {
      "command": "npx",
      "args": ["-y", "@happyview/mcp"],
      "env": { "HAPPYVIEW_URL": "https://api.example.com", "HAPPYVIEW_API_KEY": "hv_…" }
    }
  }
}
```

`HPY_HV_URL` and `HPY_HV_API_KEY`, which hpy reads, work too.

## What the agent may do

By default the server only reads. Two flags add more:

| Flag | Adds |
|------|------|
| `--allow-writes` | Changes that can be undone or only start work: saving lexicons and scripts, following network lexicons, reloading plugins, starting backfills, pausing, resuming, or cancelling jobs, and retrying dead letters. |
| `--allow-destructive` | Changes that can't be undone: deleting lexicons, records, collections, scripts, and plugins, installing plugins, dismissing dead letters, and purging the event log. Implies `--allow-writes`. |

Tools that aren't allowed aren't offered at all. The API key's own permissions still apply on top: a key without `records:delete` can't delete records whatever the flags say. For the least access, give the agent a key with only the permissions it needs.

Every destructive tool asks the person first. If the MCP client can ask questions itself, the server asks there. Otherwise the first call returns a preview and a `confirm` token, and the action runs only when the call is repeated with that token. A token works once, for that exact call, for 5 minutes. Installing a plugin grants exactly the capabilities, hosts, and lexicons its preview listed, for exactly the build previewed; if the plugin changed in between, nothing is installed.

`--audit-log <path>` appends one JSON line per write or destructive call: the tool, the instance, and the outcome, without argument values.

## What it won't do

- It never shows or sets secrets: script variable values, plugin secrets, API keys, and API client secrets stay out of the conversation. Settings and plugins are shown by allowlist: only the settings HappyView documents show their values, every other setting is listed with its value withheld, and a plugin shows only the fields this server knows to be safe, with the names of the secrets it needs but never their values.
- It doesn't manage users, API keys, API clients, domains, identity, or spaces beyond reading them, and it doesn't deploy projects. Use hpy for deploys.
- When the instance serves a project deployed with hpy, changes to lexicons, scripts, and plugins become drift that the next deploy undoes. Those tools say so.

Records, events, logs, and dead letters are written by people on the network. The server returns them as data and tells the agent not to follow instructions inside them.

The API key goes only to the instance's URL: the server never follows a redirect with it.

## Develop

```sh
npm install
npm run check
```

`npm run check` lints, typechecks, builds `dist/happyview-mcp.mjs`, and runs the tests. The integration tests in `test/integration.test.ts` run against a local instance only:

```sh
export HPMCP_DATA=/path/to/an/empty/directory
docker compose -f test/stack/compose.yml up -d
docker compose -f test/stack/compose.yml stop
node test/stack/seed.ts
docker compose -f test/stack/compose.yml start
HPMCP_URL=http://127.0.0.1:5351 HPMCP_KEYS=$HPMCP_DATA/keys.json npm test
```

The seed script writes two API keys into the stopped instance's database: a read-only key and one that can also write. The instance must be stopped while it runs.

### Using it as a library

`@happyview/mcp` also exports its tools, so another server can offer them with its own credentials:

```ts
import { AdminClient, HAPPYVIEW_TOOLS, registerTools } from "@happyview/mcp";

registerTools(server, HAPPYVIEW_TOOLS, {
  tiers: new Set(["read"]),
  resolve: async (args) => new AdminClient({ url, credentials }),
});
```

`credentials` is anything with a `headers(request)` method, which can sign each request.
