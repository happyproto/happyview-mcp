import { chmod, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const { version } = JSON.parse(await readFile("package.json", "utf8"));
const versionModule = `export const VERSION = ${JSON.stringify(version)};\n`;
if ((await readFile("src/version.ts", "utf8")) !== versionModule) {
  await writeFile("src/version.ts", versionModule);
}

await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/happyview-mcp.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);",
  },
  external: ["@napi-rs/keyring"],
  legalComments: "none",
  logLevel: "warning",
});

await chmod("dist/happyview-mcp.mjs", 0o755);
