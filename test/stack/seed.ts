import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const READS = [
  "lexicons:read",
  "records:read",
  "script-variables:read",
  "backfill:read",
  "stats:read",
  "events:read",
  "metrics:read",
  "labelers:read",
  "plugins:read",
  "dead-letters:read",
  "spaces:read",
  "scripts:read",
  "jobs:read",
];

const WRITES = [
  "lexicons:create",
  "lexicons:delete",
  "records:delete",
  "records:delete-collection",
  "script-variables:create",
  "script-variables:delete",
  "backfill:create",
  "events:purge",
  "labelers:create",
  "labelers:delete",
  "settings:manage",
  "plugins:create",
  "plugins:delete",
  "dead-letters:manage",
  "scripts:manage",
  "jobs:create",
  "jobs:manage",
];

const data = process.env.HPMCP_DATA;
if (!data) throw new Error("set HPMCP_DATA to the stack's data directory");

const db = new DatabaseSync(join(data, "happyview.db"));
const owner = db.prepare("SELECT id FROM happyview_users WHERE is_super = 1 LIMIT 1").get() as
  | { id: string }
  | undefined;
if (!owner) throw new Error("the instance has no super user yet; start it first");

function key(name: string, permissions: string[]): string {
  const raw = `hv_${randomBytes(16).toString("hex")}`;
  db.prepare(
    "INSERT INTO happyview_api_keys (id, user_id, name, key_hash, key_prefix, permissions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    randomUUID(),
    owner!.id,
    name,
    createHash("sha256").update(raw).digest("hex"),
    raw.slice(0, 11),
    JSON.stringify(permissions),
    new Date().toISOString(),
  );
  return raw;
}

const keys = {
  read: key("hpmcp-read", READS),
  full: key("hpmcp-full", [...READS, ...WRITES]),
};
writeFileSync(join(data, "keys.json"), `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
console.log(`wrote ${join(data, "keys.json")}`);
