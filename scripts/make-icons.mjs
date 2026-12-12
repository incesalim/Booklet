/* Draws Booklet's icons and writes them to build/: the app icon (icon.png,
   icon.ico, icon.icns, plus icon.svg for reference) and the file-type icons
   for PDF, EPUB and Markdown (pdf/epub/md .ico and .icns).

   The mark is an open book in two shapes on a graphite tile: a white page
   and a yellow one, the highlighter colour of the app's select-to-explain.
   Nothing else, so it holds up from 1024 px down to 16 px; small sizes only
   trim the tile's margin so the book can be bigger.

   Chromium (through Electron) does the drawing, so the output matches what
   the SVG says. Run: node scripts/make-icons.mjs, then commit build/. */
import { createRequire } from "node:module";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { _electron: electron } = require("playwright");
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const build = path.join(root, "build");

const GRAPHITE_TOP = "#2a2d36";
const GRAPHITE_BOTTOM = "#121419";
const PAGE = "#f7f7f9";
const YELLOW = "#ffc93c";

/* ---------------- drawings (1024 × 1024) ---------------- */

/* The two pages, curving down to the spine. Centred on (512, 530). */
const pages = (left, right) => `
  <path d="M496 344 C 408 300 298 288 192 300 L 192 716 C 298 704 408 716 496 760 Z" fill="${left}"/>
  <path d="M528 344 C 616 300 726 288 832 300 L 832 716 C 726 704 616 716 528 760 Z" fill="${right}"/>`;
const at = (x, y, scale, body) => `<g transform="translate(${x} ${y}) scale(${scale}) translate(-512 -530)">${body}</g>`;

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs><linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${GRAPHITE_TOP}"/><stop offset="1" stop-color="${GRAPHITE_BOTTOM}"/>
  </linearGradient></defs>${body}</svg>`;

/* The app icon. Small sizes get a tile with less margin and a bigger book. */
function appIcon({ small = false } = {}) {
  const tile = small
    ? `<rect x="16" y="16" width="992" height="992" rx="232" fill="url(#tile)"/>`
    : `<rect x="64" y="64" width="896" height="896" rx="216" fill="url(#tile)"/>`;
  return svg(tile + at(512, 524, small ? 1.16 : 1, pages(PAGE, YELLOW)));
}

/* A file-type icon: a page with a folded corner, the book on it and the
   type's name. Small sizes keep just the page and the type's colour. */
const TYPES = {
  pdf: { label: "PDF", color: "#d93a2b" },
  epub: { label: "EPUB", color: "#1e8e3e" },
  md: { label: "MD", color: "#5f6368" },
};
function fileIcon(type, { small = false } = {}) {
  const { label, color } = TYPES[type];
  const line = small ? 44 : 18;  /* a hairline outline vanishes at 16 px */
  const page = `
    <path d="M200 64 H 660 L 864 268 V 924 C 864 944 848 960 828 960 H 196 C 176 960 160 944 160 924 V 104 C 160 82 178 64 200 64 Z" fill="#ffffff" stroke="#a7aebb" stroke-width="${line}" stroke-linejoin="round"/>
    <path d="M660 64 V 228 C 660 250 678 268 700 268 H 864" fill="#eceef2" stroke="#a7aebb" stroke-width="${line}" stroke-linejoin="round"/>`;
  if (small) {
    return svg(`${page}<rect x="182" y="560" width="660" height="378" rx="22" fill="${color}"/>`);
  }
  return svg(`${page}
    ${at(512, 440, 0.44, pages(GRAPHITE_TOP, YELLOW))}
    <text x="512" y="760" fill="${color}" font-family="'Segoe UI', 'Helvetica Neue', Arial, sans-serif" font-weight="800" font-size="${label.length > 3 ? 168 : 196}" text-anchor="middle" dominant-baseline="central">${label}</text>`);
}

/* ---------------- rendering ---------------- */

const tmp = await mkdtemp(path.join(os.tmpdir(), "booklet-icons-"));
const main = path.join(tmp, "main.cjs");
await writeFile(main, `const { app, BrowserWindow } = require("electron");
app.whenReady().then(() => new BrowserWindow({ show: false }).loadURL("about:blank"));`);
const app = await electron.launch({ executablePath: require("electron"), args: [main] });
const page = await app.firstWindow();

/* PNG bytes of an SVG drawn at exactly size × size pixels. */
async function png(svgText, size) {
  const url = await page.evaluate(async ({ svgText, size }) => {
    const img = new Image();
    img.src = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svgText)));
    await img.decode();
    const c = document.createElement("canvas");
    c.width = c.height = size;
    c.getContext("2d").drawImage(img, 0, 0, size, size);
    return c.toDataURL("image/png");
  }, { svgText, size });
  return Buffer.from(url.split(",")[1], "base64");
}

/* .ico with PNG entries (Windows Vista and later read these at every size). */
function ico(entries) {
  const head = Buffer.alloc(6 + 16 * entries.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  let offset = head.length;
  entries.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, at);
    head.writeUInt8(size >= 256 ? 0 : size, at + 1);
    head.writeUInt16LE(1, at + 4);   /* colour planes */
    head.writeUInt16LE(32, at + 6);  /* bits per pixel */
    head.writeUInt32LE(data.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...entries.map((e) => e.data)]);
}

/* .icns with PNG entries. */
const ICNS_TYPES = { icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512 };
function icns(byType) {
  const chunks = Object.entries(byType).map(([type, data]) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, "ascii");
    h.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([h, data]);
  });
  const head = Buffer.alloc(8);
  head.write("icns", 0, "ascii");
  head.writeUInt32BE(8 + chunks.reduce((n, c) => n + c.length, 0), 4);
  return Buffer.concat([head, ...chunks]);
}

/* Every size of one icon: plain drawing up to 32 px, full one above. */
async function sizes(draw) {
  const out = {};
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) out[s] = await png(draw({ small: s <= 32 }), s);
  return out;
}

async function writeSet(name, draw) {
  const s = await sizes(draw);
  await writeFile(path.join(build, `${name}.ico`), ico([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, data: s[size] }))));
  await writeFile(path.join(build, `${name}.icns`), icns(Object.fromEntries(Object.entries(ICNS_TYPES).map(([t, size]) => [t, s[size]]))));
  return s;
}

try {
  const all = await writeSet("icon", appIcon);
  await writeFile(path.join(build, "icon.png"), all[1024]);
  await writeFile(path.join(build, "icon.svg"), appIcon());
  for (const type of Object.keys(TYPES)) await writeSet(type, (o) => fileIcon(type, o));
  console.log("Wrote build/icon.{png,svg,ico,icns} and build/{pdf,epub,md}.{ico,icns}");
} finally {
  await app.close();
  await rm(tmp, { recursive: true, force: true });
}
