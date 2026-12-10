/* Bundle the page into dist/: one JS file, one CSS file, plus the pdf.js
   worker and the data pdf.js loads at runtime (fonts, cmaps, decoders). */
import { build } from "esbuild";
import { cp, rm, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const pdfjs = path.join(root, "node_modules", "pdfjs-dist");
const watch = process.argv.includes("--watch");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

await build({
  entryPoints: [path.join(root, "src", "app.js")],
  bundle: true,
  format: "esm",
  target: "chrome130",
  outdir: dist,
  sourcemap: watch ? "inline" : false,
  minify: !watch,
  legalComments: "external",
  loader: { ".svg": "file", ".gif": "file", ".png": "file" },
  assetNames: "assets/[name]-[hash]",
  logLevel: "warning",
});

await cp(path.join(root, "src", "index.html"), path.join(dist, "index.html"));
await cp(path.join(pdfjs, "build", "pdf.worker.min.mjs"), path.join(dist, "pdf.worker.min.mjs"));
for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  await cp(path.join(pdfjs, dir), path.join(dist, "pdfjs", dir), { recursive: true });
}

console.log("Built dist/");
