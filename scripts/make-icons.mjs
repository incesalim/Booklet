/* Draws Booklet's icons and writes them to build/: the app icon (icon.png,
   icon.ico, icon.icns, plus icon.svg for reference) and the file-type icons
   for PDF, EPUB and Markdown (pdf/epub/md .ico and .icns).

   The art is an open book with one line highlighted, the app's own move:
   select a phrase, have it explained. Small sizes get simpler drawings: at
   16–32 px the text lines turn to noise, so they're dropped and the book and
   highlight grow.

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

const INK_TOP = "#2c4280";      /* the tile: ink blue, not black */
const INK_BOTTOM = "#16214a";
const PAPER = "#fbfaf8";        /* the app's light page colour */
const EDGE = "#2f6fdb";         /* the page block: the app's accent */
const RULE = "#c5cfe2";
const HIGHLIGHT = "#ffd23f";
const HIGHLIGHT_INK = "#24304f";

/* ---------------- drawings (1024 × 1024) ---------------- */

/* The open book, pages curving down to the spine. */
function book({ lines }) {
  const L = [418, 470, 522, 574, 626];
  const rule = (d) => `<path d="${d}" stroke="${RULE}" stroke-width="22" stroke-linecap="round"/>`;
  const text = lines
    ? L.map((y, i) => rule(`M276 ${y - 7} L ${i === 4 ? 398 : 466} ${y + 2}`)).join("")
      + L.map((y, i) => (i === 2 ? "" : rule(`M558 ${y + 2} L ${i === 4 ? 650 : 748} ${y - 7}`))).join("")
    : "";
  const mark = lines
    ? `<path d="M540 497 L 768 486 L 770 548 L 542 557 Z" fill="${HIGHLIGHT}"/>
       <path d="M558 524 L 748 515" stroke="${HIGHLIGHT_INK}" stroke-width="22" stroke-linecap="round"/>`
    : `<path d="M548 470 L 770 458 L 772 566 L 550 576 Z" fill="${HIGHLIGHT}"/>`;
  return `
    <path d="M512 394 C 416 360 300 350 196 360 L 196 734 C 300 726 416 732 512 766 C 608 732 724 726 828 734 L 828 360 C 724 350 608 360 512 394 Z" fill="${EDGE}"/>
    <path d="M512 356 C 426 320 322 308 222 320 L 222 704 C 322 692 426 704 512 740 Z" fill="url(#leftPage)"/>
    <path d="M512 356 C 598 320 702 308 802 320 L 802 704 C 702 692 598 704 512 740 Z" fill="url(#rightPage)"/>
    ${text}${mark}`;
}

const defs = `
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${INK_TOP}"/><stop offset="1" stop-color="${INK_BOTTOM}"/>
    </linearGradient>
    <linearGradient id="leftPage" x1="222" y1="0" x2="512" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${PAPER}"/><stop offset="0.82" stop-color="${PAPER}"/><stop offset="1" stop-color="#dfe3ec"/>
    </linearGradient>
    <linearGradient id="rightPage" x1="802" y1="0" x2="512" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${PAPER}"/><stop offset="0.82" stop-color="${PAPER}"/><stop offset="1" stop-color="#dfe3ec"/>
    </linearGradient>
  </defs>`;

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${defs}${body}</svg>`;

/* The app icon. `small` fills more of the tile with a plainer book. */
function appIcon({ small = false } = {}) {
  const tile = small
    ? `<rect x="24" y="24" width="976" height="976" rx="220" fill="url(#tile)"/>`
    : `<rect x="72" y="72" width="880" height="880" rx="200" fill="url(#tile)"/>`;
  const scale = small ? 1.3 : 1.08;
  return svg(`${tile}<g transform="translate(512 548) scale(${scale}) translate(-512 -548)">${book({ lines: !small })}</g>`);
}

/* A file-type icon: a page with a folded corner, the book in miniature, and
   the type's label. */
const TYPES = {
  pdf: { label: "PDF", color: "#d93a2b" },
  epub: { label: "EPUB", color: "#1e8e3e" },
  md: { label: "MD", color: "#5f6368" },
};
function fileIcon(type, { small = false } = {}) {
  const { label, color } = TYPES[type];
  /* A hairline outline vanishes at 16 px; small sizes get a heavier one. */
  const line = small ? 44 : 16;
  const page = `
    <path d="M192 64 H 664 L 864 264 V 928 C 864 946 850 960 832 960 H 192 C 174 960 160 946 160 928 V 96 C 160 78 174 64 192 64 Z" fill="#ffffff" stroke="#9aa3b2" stroke-opacity="${small ? 1 : 0.7}" stroke-width="${line}"/>
    <path d="M664 64 V 232 C 664 250 678 264 696 264 H 864" fill="#e8ecf2" stroke="#9aa3b2" stroke-opacity="${small ? 1 : 0.7}" stroke-width="${line}" stroke-linejoin="round"/>`;
  if (small) {
    /* Too small for the book or the label: a page, two lines, the type's colour. */
    return svg(`${page}
      <path d="M290 330 H 560 M290 460 H 734" stroke="#c3cad6" stroke-width="64" stroke-linecap="round"/>
      <rect x="182" y="590" width="660" height="348" rx="20" fill="${color}"/>`);
  }
  const size = label.length > 3 ? 172 : 200;
  return svg(`${page}
    <g transform="translate(468 330) scale(0.5) translate(-512 -548)">${book({ lines: true })}</g>
    <rect x="216" y="610" width="592" height="232" rx="40" fill="${color}"/>
    <text x="512" y="726" fill="#ffffff" font-family="'Segoe UI', 'Helvetica Neue', Arial, sans-serif" font-weight="700" font-size="${size}" text-anchor="middle" dominant-baseline="central" letter-spacing="4">${label}</text>`);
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
  const app256 = await writeSet("icon", appIcon);
  await writeFile(path.join(build, "icon.png"), app256[1024]);
  await writeFile(path.join(build, "icon.svg"), appIcon());
  for (const type of Object.keys(TYPES)) await writeSet(type, (o) => fileIcon(type, o));
  console.log("Wrote build/icon.{png,svg,ico,icns} and build/{pdf,epub,md}.{ico,icns}");
} finally {
  await app.close();
  await rm(tmp, { recursive: true, force: true });
}
