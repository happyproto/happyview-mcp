# HappyView MCP

An [MCP](https://modelcontextprotocol.io) server that administers one HappyView instance. It lets an agent read an instance's lexicons, records, scripts, plugins, jobs, backfills, dead letters, event log, and metrics, and, when you allow it, change them.

It talks to the instance's admin API in one of two ways: as you, after you sign in with your atproto account, or with an admin API key.

## Install

It runs with `npx` on Node 22.20 or later in the 22 line, 24.12 or later in the 24 line, or 25 and up (`^22.20 || ^24.12 || >=25`), so there's nothing to install first:

```sh
npx -y @happyview/mcp --help
```

To run it from a checkout instead, build it and use `node /path/to/dist/happyview-mcp.mjs` wherever the examples below say `npx -y @happyview/mcp`:

```sh
npm install
npm run build
```

The build also writes the library to `dist/lib`.

## Sign in

Sign in once, in a terminal, with the account you use on the instance:

```sh
npx -y @happyview/mcp login alice.example.com --url https://api.example.com
```

Your browser opens your PDS's sign-in page. It asks you to approve "Manage your HappyView instances" for the HappyView MCP client. After you approve, the session is kept in your OS keychain, or, where there's no keychain, in a file under `~/.config/happyview-mcp` that only you can read. `--no-browser` prints the sign-in URL instead of opening it.

Then add the server to your MCP client. For Claude Code:

```sh
claude mcp add happyview -- npx -y @happyview/mcp --url https://api.example.com
```

The agent then acts with your own permissions on the instance, no more. `happyview-mcp status --url …` says who's signed in, and `happyview-mcp logout --url …` ends the session and forgets it. Signing in again while the server runs takes effect at its next refused call.

Signing in needs HappyView 3.0.0-beta.53 or later, the first release with the built-in HappyView MCP client (`hvc_happyview_mcp`). On an older instance, use an API key.

| Variable | Use |
|----------|-----|
| `HAPPYVIEW_CREDENTIAL_STORE` | `auto` (the default: the keychain, else a file), `keychain`, or `file`. |
| `HAPPYVIEW_CONFIG_DIR` | Where the file store lives. Defaults to `$XDG_CONFIG_HOME/happyview-mcp`, or `~/.config/happyview-mcp`. |
| `HAPPYVIEW_CLIENT_KEY`, `HAPPYVIEW_OAUTH_CLIENT_ID` | Sign in through another API client on the instance instead of the built-in one. |

## Use an API key

An API key limits the agent to the permissions you give the key, and suits CI. Create an admin API key on your instance with the permissions you want the agent to have. When `HAPPYVIEW_API_KEY` is set, the server uses it instead of any stored session. For Claude Code:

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
| `--allow-writes` | Changes that can be undone or only start work: saving lexicons, following network lexicons, reloading plugins, starting backfills, pausing, resuming, or cancelling jobs, and retrying one dead letter. |
| `--allow-destructive` | Changes that can't be undone, and changes to code the instance runs: saving and deleting scripts, deleting lexicons, records, collections, and plugins, unfollowing network lexicons, installing plugins, retrying every dead letter at once, dismissing dead letters, and purging the event log. Implies `--allow-writes`. |

Tools that aren't allowed aren't offered at all. Your permissions, or the API key's, still apply on top: a key without `records:delete` can't delete records whatever the flags say. A signed-in session can do whatever you can do, so for the least access, give the agent a key with only the permissions it needs.

Every destructive tool asks the person first, through the MCP client's own prompt (elicitation). Saving a script shows the change to its source, retrying every dead letter shows how many there are, and when the instance serves a project deployed with hpy, the question says the change will become drift. If the person declines, or the question can't be asked, nothing changes.

If the MCP client can't ask questions, destructive tools refuse to run. `--confirm-in-chat` changes that: the first call returns a preview and a `confirm` token, and the action runs when the call is repeated with that token. A token works once, for that exact call, for 5 minutes. This isn't a check by a person. The agent sees the token and can send it back without asking anyone, so use it only with an agent you trust to show the preview and wait.

Installing a plugin grants exactly the capabilities, collections, hosts, and lexicons its preview listed. If anything in the preview differs when the install runs, including the build, its URLs, or the secrets it needs, nothing is installed. Reloading a plugin accepts only what it already holds, so a newer build that asks for more is refused; install it again to review what it adds.

The URL must be https, except for `localhost`, `127.0.0.1`, and `[::1]`. `--insecure` allows plain http to other hosts, which sends the API key or session token in the clear.

`--audit-log <path>` appends one JSON line per write or destructive call: the tool, the instance, and the outcome, without argument values.

## What it won't do

- It never shows or sets secrets: script variable values, plugin secrets, API keys, and API client secrets stay out of the conversation. Settings and plugins are shown by allowlist: only the settings HappyView documents show their values, every other setting is listed with its value withheld, and a plugin shows only the fields this server knows to be safe, with the names of the secrets it needs but never their values.
- It doesn't manage users, API keys, API clients, domains, identity, or spaces beyond reading them, and it doesn't deploy projects. Use hpy for deploys.
- When the instance serves a project deployed with hpy, changes to lexicons, scripts, and plugins become drift that the next deploy undoes. Those tools say so, and destructive ones say it before they run.

Records, events, logs, dead letters, lexicons, and plugin manifests are written by people on the network. The server returns them as data, tells the agent not to follow instructions inside them, and keeps them out of its own sentences or puts them on one line in quotes.

The API key or session goes only to the instance's URL: the server never follows a redirect with it.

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

### Releases

Each merge to `main` releases a new version to npm when its commits call for one. semantic-release reads the [conventional commit](https://www.conventionalcommits.org) messages since the last release: `fix:` makes a patch release, `feat:` a minor one, and a `BREAKING CHANGE:` footer a major one. `docs:`, `test:`, `ci:`, `build:`, and `chore:` commits release nothing. The release workflow tags the version, publishes it with provenance through npm trusted publishing, and writes the GitHub release notes.

### Using it as a library

`@happyview/mcp` also exports its tools, built to `dist/lib` with type declarations, so another server can offer them with its own credentials:

```ts
import { AdminClient, HAPPYVIEW_TOOLS, registerTools } from "@happyview/mcp";

registerTools(server, HAPPYVIEW_TOOLS, {
  tiers: new Set(["read"]),
  resolve: async (args) => new AdminClient({ url, credentials }),
});
```

`credentials` is anything with a `headers(request)` method, which can sign each request. Credentials that prove a key on every request, as a DPoP session does, can also have a `send(url, init)` method that sends the request itself.
