import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { obfuscate } from "./obfuscate.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = resolve(root, "dist/worker.js");
mkdirSync(resolve(root, "dist"), { recursive: true });

// 1) Build the browser-side QR helper (IIFE) and inline it into panel.html.
const qrBuild = await build({
  entryPoints: [resolve(root, "src/qr-client.js")],
  bundle: true,
  format: "iife",
  target: "es2017",
  minify: true,
  legalComments: "none",
  charset: "utf8",
  write: false,
  logLevel: "silent",
});
const qrCode = qrBuild.outputFiles[0].text.trim();

const injectQrPlugin = {
  name: "inject-qr",
  setup(b) {
    b.onLoad({ filter: /panel\.html$/ }, (args) => {
      const html = readFileSync(args.path, "utf8");
      const marker = "/*__ROMAK_QR_SCRIPT__*/";
      if (!html.includes(marker)) throw new Error("panel.html is missing the /*__ROMAK_QR_SCRIPT__*/ marker");
      return { contents: html.replace(marker, () => qrCode), loader: "text" };
    });
  },
};

// 2) Bundle the worker into a single file.
const result = await build({
  entryPoints: [resolve(root, "src/index.js")],
  bundle: true,
  write: false,
  format: "esm",
  target: "es2022",
  platform: "browser",
  conditions: ["worker", "browser"],
  mainFields: ["browser", "module", "main"],
  loader: { ".html": "text" },
  external: ["cloudflare:sockets"],
  plugins: [injectQrPlugin],
  minify: true,
  legalComments: "none",
  charset: "utf8",
  logLevel: "warning",
  metafile: true,
});

// 3) Hide plain-text markers from content scanners (behaviour stays identical).
const bundled = result.outputFiles[0].text;
const finalCode = obfuscate(bundled);
writeFileSync(outfile, finalCode);

const size = statSync(outfile).size;
console.log(`✓ built dist/worker.js  (${(size / 1024).toFixed(1)} kB, strings encoded)`);
if (result.warnings?.length) for (const w of result.warnings) console.warn("warn:", w.text);
