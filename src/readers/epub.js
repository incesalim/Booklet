/* EPUB — paginated with epub.js. Book content runs in a script-less iframe;
   we theme it, set its type to the reader's taste, listen for selections, and
   forward keys back to the reader. */
import ePub from "epubjs";

const THEMES = {
  light: { color: "#1f1e1c", background: "#fbfaf8", link: "#2f6fdb" },
  sepia: { color: "#3b2f22", background: "#f4ecd8", link: "#9a5b1e" },
  dark: { color: "#e6e4df", background: "#1b1b1d", link: "#7aa7ff" },
};
const FONT_STEPS = [80, 90, 100, 110, 120, 135, 150, 175, 200];
const FONTS = {
  serif: "\"Iowan Old Style\", \"Palatino Linotype\", Palatino, Georgia, serif",
  sans: "system-ui, -apple-system, \"Segoe UI\", Roboto, sans-serif",
};
const LEADING = { compact: 1.5, normal: 1.7, relaxed: 1.95 };
/* Line length in ems of the body text: about 60, 70 and 85 characters. */
const MEASURE = { narrow: 30, normal: 35, wide: 42 };
const GAP = 48;          /* between the two pages of a spread, and inside each edge */
const SIDE = 56;         /* room for the page-turn arrows */

export async function openEpub(view, book, ctx) {
  const host = document.createElement("div");
  host.className = "epub-host";
  view.appendChild(host);

  let fontIdx = FONT_STEPS.indexOf(book.position?.font) >= 0 ? FONT_STEPS.indexOf(book.position.font) : 2;
  let reading = { ...ctx.reading() };
  let spread = placeHost()?.two ?? true;

  const epub = ePub(book.data.buffer.slice(book.data.byteOffset, book.data.byteOffset + book.data.byteLength));
  const rendition = epub.renderTo(host, {
    width: "100%",
    height: "100%",
    flow: "paginated",
    spread: spread ? "auto" : "none",
    minSpreadWidth: 0,
    gap: GAP,
    allowScriptedContent: false,
  });

  for (const [name, t] of Object.entries(THEMES)) {
    rendition.themes.register(name, {
      "html, body": { color: `${t.color} !important`, background: `${t.background} !important` },
      body: { "font-family": FONTS.serif },
      a: { color: `${t.link} !important` },
      "::selection": { background: "rgba(47, 111, 219, 0.28)" },
    });
  }
  rendition.themes.select(ctx.theme());

  rendition.themes.fontSize(FONT_STEPS[fontIdx] + "%");

  let destroyed = false;
  let lastCfi = null;
  let lastHref = null;
  let percentage = null;
  let chapter = "";

  /* ---------- layout: a readable line, one page or two ---------- */

  /* Size the host so each column holds about MEASURE ems of text, and show two
     pages only when two full-length columns fit. epub.js pads each column by
     GAP/2 on both sides, so a page is the text plus one GAP. */
  function placeHost() {
    const avail = view.clientWidth - 2 * SIDE;
    if (avail <= 0) return null;
    const em = 16 * FONT_STEPS[fontIdx] / 100;
    const column = MEASURE[reading.width] * em;
    const two = avail >= 2 * (column * 0.85 + GAP);
    const width = Math.floor(Math.min(avail, two ? 2 * (column + GAP) : column + GAP));
    host.style.left = Math.round((view.clientWidth - width) / 2) + "px";
    host.style.right = "auto";
    host.style.width = width + "px";
    return { width, two };
  }

  let layoutTimer = 0;
  function relayout() {
    const placed = placeHost();
    if (!placed || destroyed) return;
    if (placed.two !== spread) {
      spread = placed.two;
      rendition.spread(spread ? "auto" : "none", 0);
    }
    rendition.resize(placed.width, host.clientHeight);
  }
  /* epub.js only re-flows on window resize; the side panels also change our
     width, so watch the view itself. */
  const ro = new ResizeObserver(() => {
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(relayout, 60);
  });

  /* ---------- the reader's type settings, inside each chapter ---------- */

  function readingCss() {
    const lines = [];
    if (reading.font !== "original") {
      lines.push(`body, p, div, span, li, blockquote, td, th, dd, dt, a, em, i, strong, b, h1, h2, h3, h4, h5, h6, small, sup, sub, cite { font-family: ${FONTS[reading.font]} !important; }`);
    }
    lines.push(`body, p, li, blockquote, dd, dt, div { line-height: ${LEADING[reading.spacing]} !important; }`);
    lines.push(reading.justify
      ? "[data-bk-body] { text-align: justify !important; hyphens: auto !important; }"
      : "[data-bk-body] { text-align: left !important; hyphens: manual !important; }");
    return lines.join("\n");
  }

  function styleContents(contents) {
    const doc = contents.document;
    if (!doc?.head) return;
    let style = doc.getElementById("booklet-reading");
    if (!style) {
      /* Mark running text once, before our rules apply: alignment changes
         only touch paragraphs the book set left or justified, never a centred
         title or a right-aligned signature. */
      const win = doc.defaultView;
      for (const el of doc.querySelectorAll("p, li, dd, blockquote")) {
        const a = win.getComputedStyle(el).textAlign;
        if (a === "justify" || a === "left" || a === "start") el.setAttribute("data-bk-body", "");
      }
      style = doc.createElement("style");
      style.id = "booklet-reading";
      doc.head.appendChild(style);
    }
    style.textContent = readingCss();
  }

  rendition.hooks.content.register((contents) => styleContents(contents));

  /* ---------- position ---------- */

  rendition.on("relocated", (loc) => {
    if (destroyed) return;
    lastCfi = loc.start.cfi;
    lastHref = loc.start.href;
    chapter = chapterAt(loc.start.index) || chapter;
    ctx.onClearSelection();
    if (epub.locations.length()) {
      percentage = epub.locations.percentageFromCfi(lastCfi);
      ctx.onStatus(`${Math.round(percentage * 100)}%`);
    } else {
      ctx.onStatus("");
    }
    ctx.onPosition();
  });

  /* Selection → explain. The range lives in the chapter iframe; shift its
     rect into page coordinates with the iframe's own position. */
  rendition.on("selected", (cfiRange, contents) => {
    let range;
    try { range = rendition.getRange(cfiRange); } catch { return; }
    const text = range ? range.toString().trim() : "";
    if (!text) return;
    const frame = contents.document.defaultView.frameElement;
    const f = frame.getBoundingClientRect();
    const r = range.getBoundingClientRect();
    ctx.onSelect({
      text,
      context: blockText(range.startContainer),
      rect: { left: r.left + f.left, top: r.top + f.top, bottom: r.bottom + f.top, width: r.width },
      anchor: { cfi: cfiRange },
    });
  });

  /* Keys and clicks inside the iframe never reach the page — forward them. */
  rendition.on("keydown", (e) => ctx.onKey(e));
  rendition.on("mousedown", () => { ctx.onClearSelection(); ctx.onBookPointer(); });
  /* Links: let epub.js handle internal ones; send web links to the browser. */
  rendition.hooks.content.register((contents) => {
    contents.document.addEventListener("click", (e) => {
      const a = e.target.closest?.("a[href]");
      if (a && /^(https?|mailto):/i.test(a.getAttribute("href"))) {
        e.preventDefault();
        ctx.openExternal(a.getAttribute("href"));
      }
    }, true);
  });

  await epub.ready;
  const meta = epub.packaging?.metadata || {};
  const title = meta.title || null;
  const author = meta.creator || null;

  /* Contents entries in spine order, to name the chapter you're in. */
  const nav = await epub.loaded.navigation.catch(() => null);
  const chapters = [];
  (function walk(items) {
    for (const it of items || []) {
      const spineItem = epub.spine.get((it.href || "").split("#")[0]);
      if (spineItem && it.label?.trim()) chapters.push({ index: spineItem.index, label: it.label.trim() });
      walk(it.subitems);
    }
  })(nav?.toc);
  function chapterAt(index) {
    let best = null;
    for (const c of chapters) if (c.index <= index && (!best || c.index >= best.index)) best = c;
    return best?.label || "";
  }

  ro.observe(view);

  const start = book.position?.cfi;
  try {
    await rendition.display(start || undefined);
  } catch {
    await rendition.display(); /* stale position — start over */
  }
  relayout();

  /* Whole-book percentages need a locations index; build it in the background. */
  epub.locations.generate(1200).then(() => {
    if (destroyed || !lastCfi) return;
    percentage = epub.locations.percentageFromCfi(lastCfi);
    ctx.onStatus(`${Math.round(percentage * 100)}%`);
    ctx.onPosition();
  }).catch(() => {});

  /* Find: search chapter by chapter, then walk through the hits. */
  let find = { query: "", hits: [], idx: -1, mark: null };
  let explained = null;

  async function searchAll(query) {
    const hits = [];
    for (const item of epub.spine.spineItems) {
      if (destroyed) return [];
      try {
        await item.load(epub.load.bind(epub));
        hits.push(...item.find(query));
      } catch { /* unreadable chapter — skip */ }
      item.unload();
    }
    return hits;
  }

  async function showHit() {
    const hit = find.hits[find.idx];
    if (find.mark) { try { rendition.annotations.remove(find.mark, "highlight"); } catch {} }
    find.mark = hit.cfi;
    await rendition.display(hit.cfi);
    rendition.annotations.highlight(hit.cfi, {}, null, "booklet-find", { fill: "rgb(245, 160, 0)", "fill-opacity": "0.45" });
    ctx.onFindCount(find.idx + 1, find.hits.length);
  }

  /* Re-set the text after a settings change, then return to the same place. */
  async function reflow() {
    const at = lastCfi;
    rendition.getContents().forEach((c) => styleContents(c));
    relayout();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    rendition.getContents().forEach((c) => c.resizeCheck?.());
    if (at && !destroyed) await rendition.display(at).catch(() => {});
  }

  return {
    title,
    author,
    focus: () => {},
    next: () => rendition.next(),
    prev: () => rendition.prev(),
    pagedKeys: true,
    zoom(dir) {
      fontIdx = dir === 0 ? 2 : Math.max(0, Math.min(FONT_STEPS.length - 1, fontIdx + dir));
      rendition.themes.fontSize(FONT_STEPS[fontIdx] + "%");
      relayout();
      ctx.onPosition();
      ctx.onSize();
    },
    size: () => ({
      label: FONT_STEPS[fontIdx] + "%",
      fit: false,
      smaller: fontIdx > 0,
      larger: fontIdx < FONT_STEPS.length - 1,
    }),
    setReading(next) {
      reading = { ...next };
      reflow();
    },
    where: () => chapter,
    keepInView(anchor) {
      if (anchor?.cfi) rendition.display(anchor.cfi).catch(() => {});
    },
    markExplained(anchor) {
      this.clearExplained();
      if (!anchor?.cfi) return;
      explained = anchor.cfi;
      try { rendition.annotations.highlight(explained, {}, null, "booklet-explained", { fill: "rgb(47, 111, 219)", "fill-opacity": "0.2" }); } catch {}
    },
    clearExplained() {
      if (explained) { try { rendition.annotations.remove(explained, "highlight"); } catch {} }
      explained = null;
    },
    async find(query, { previous = false } = {}) {
      if (query !== find.query) {
        ctx.onFindCount(null, null);
        find = { query, hits: await searchAll(query), idx: -1, mark: find.mark };
        if (query !== find.query) return;
      }
      if (!find.hits.length) { ctx.onFindCount(0, 0); return; }
      find.idx = previous
        ? (find.idx - 1 + find.hits.length) % find.hits.length
        : (find.idx + 1) % find.hits.length;
      await showHit();
    },
    clearFind() {
      if (find.mark) { try { rendition.annotations.remove(find.mark, "highlight"); } catch {} }
      find = { query: "", hits: [], idx: -1, mark: null };
    },
    async toc() {
      const map = (items) => (items || []).map((it) => ({
        label: (it.label || "").trim(),
        go: () => rendition.display(it.href).catch(() => {}),
        children: map(it.subitems),
      }));
      return map(nav?.toc);
    },
    position() {
      return { position: { cfi: lastCfi, font: FONT_STEPS[fontIdx] }, progress: percentage };
    },
    setTheme(name) { rendition.themes.select(name); },
    /* The book's cover image, small, for the library. */
    async cover() {
      const url = await epub.coverUrl().catch(() => null);
      if (!url) return null;
      const img = new Image();
      img.src = url;
      await img.decode();
      if (!img.naturalWidth) return null;
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = Math.round(320 * img.naturalHeight / img.naturalWidth);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", 0.85);
    },
    destroy() {
      destroyed = true;
      ro.disconnect();
      clearTimeout(layoutTimer);
      try { rendition.destroy(); } catch {}
      try { epub.destroy(); } catch {}
      host.remove();
    },
  };
}

function blockText(node) {
  let el = node.nodeType === 1 ? node : node.parentElement;
  while (el && !/^(P|LI|BLOCKQUOTE|H[1-6]|PRE|TD|TH|DD|DT|FIGCAPTION|DIV|SECTION|BODY)$/.test(el.tagName)) {
    el = el.parentElement;
  }
  return el ? el.textContent : "";
}
