// Build browser SPA into web/dist. No secrets are read or embedded.
import { build } from "esbuild";
import { cp, mkdir, rm, readdir, copyFile } from "fs/promises";
import { existsSync } from "fs";
import path from "path";

const root = process.cwd();
const out = path.join(root, "web/dist");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await build({
  entryPoints: [path.join(root, "web/src/main.js")],
  outdir: out,
  bundle: true,
  format: "esm",
  splitting: true,
  platform: "browser",
  loader: { ".wasm": "file" },
  external: ["node:*"],
  logLevel: "warning",
  minify: false,
  sourcemap: false,
});

await copyFile(path.join(root, "web/index.html"), path.join(out, "index.html"));
await copyFile(path.join(root, "web/style.css"), path.join(out, "style.css"));
await copyFile(
  path.join(root, "node_modules/@terminal3/t3n-sdk/dist/wasm/generated/session.core.wasm"),
  path.join(out, "session.core.wasm"),
);
if (existsSync(path.join(root, "web/public"))) {
  await cp(path.join(root, "web/public"), out, { recursive: true });
}
const files = (await readdir(out)).sort();
console.log(JSON.stringify({ built: "web/dist", files }));
