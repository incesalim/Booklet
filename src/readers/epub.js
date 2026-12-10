/* EPUB — paginated with epub.js. Book content runs in a script-less iframe;
   we theme it, listen for selections, and forward keys back to the reader. */
import ePub from "epubjs";

const THEMES = {
  light: { color: "#1f1e1c", background: "#fbfaf8", link: "#2f6fdb" },
  sepia: { color: "#3b2f22", background: "#f4ecd8", link: "#9a5b1e" },
  dark: { color: "#e6e4df", background: "#1b1b1d", link: "#7aa7ff" },
};
const FONT_STEPS = [80, 90, 100, 110, 120, 135, 150, 175, 200];

export async function openEpub(view, book, ctx) {
  const host = document.createElement("div");
  host.className = "epub-host";
  view.appendChild(host);

  const epub = ePub(book.data.buffer.slice(book.data.byteOffset, book.data.byteOffset + book.data.byteLength));
  const rendition = epub.renderTo(host, {
    width: "100%",
    height: "100%",
    flow: "paginated",
    spread: "auto",
    minSpreadWidth: 1000,
    allowScriptedContent: false,
  });

  for (const [name, t] of Object.entries(THEMES)) {
    rendition.themes.register(name, {
      "html, body": { color: `${t.color} !important`, background: `${t.background} !important` },
      body: { "font-family": "\"Iowan Old Style\", \"Palatino Linotype\", Palatino, Georgia, serif", "line-height": "1.6 !important" },
      a: { color: `${t.link} !important` },
      "::selection": { background: "rgba(47, 111, 219, 0.28)" },
      ".booklet-find": { background: "rgba(245, 196, 0, 0.45)" },
    });
  }
  rendition.themes.select(ctx.theme());

  let fontIdx = FONT_STEPS.indexOf(book.position?.font) >= 0 ? FONT_STEPS.indexOf(book.position.font) : 2;
  rendition.themes.fontSize(FONT_STEPS[fontIdx] + "%");

  /* epub.js only re-flows on window resize; the contents panel also changes
     our width, so watch the host itself. */
  let resizeTimer = 0;
  const ro = new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!destroyed && host.clientWidth) rendition.resize(host.clientWidth, host.clientHeight);
    }, 60);
  });

  let destroyed = false;
  let lastCfi = null;
  let percentage = null;

  rendition.on("relocated", (loc) => {
    if (destroyed) return;
    lastCfi = loc.start.cfi;
    ctx.onClearSelection();
    if (epub.locations.length()) {
      percentage = epub.locations.percentageFromCfi(lastCfi);
      ctx.onStatus(`${Math.round(percentage * 100)}%`);
    } else {
      const { page, total } = loc.start.displayed || {};
      ctx.onStatus(page && total ? `${page} / ${total} in chapter` : "");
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
    });
  });

  /* Keys and clicks inside the iframe never reach the page — forward them. */
  rendition.on("keydown", (e) => ctx.onKey(e));
  rendition.on("mousedown", () => ctx.onClearSelection());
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
  ro.observe(host);
  const title = epub.packaging?.metadata?.title || null;

  const start = book.position?.cfi;
  try {
    await rendition.display(start || undefined);
  } catch {
    await rendition.display(); /* stale position — start over */
  }

  /* Whole-book percentages need a locations index; build it in the background. */
  epub.locations.generate(1200).then(() => {
    if (destroyed || !lastCfi) return;
    percentage = epub.locations.percentageFromCfi(lastCfi);
    ctx.onStatus(`${Math.round(percentage * 100)}%`);
    ctx.onPosition();
  }).catch(() => {});

  /* Find: search chapter by chapter, then walk through the hits. */
  let find = { query: "", hits: [], idx: -1, mark: null };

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
    rendition.annotations.highlight(hit.cfi, {}, null, "booklet-find");
    ctx.onFindCount(find.idx + 1, find.hits.length);
  }

  return {
    title,
    focus: () => {},
    next: () => rendition.next(),
    prev: () => rendition.prev(),
    pagedKeys: true,
    zoom(dir) {
      fontIdx = dir === 0 ? 2 : Math.max(0, Math.min(FONT_STEPS.length - 1, fontIdx + dir));
      rendition.themes.fontSize(FONT_STEPS[fontIdx] + "%");
      ctx.onPosition();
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
      const nav = await epub.loaded.navigation.catch(() => null);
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
    destroy() {
      destroyed = true;
      ro.disconnect();
      clearTimeout(resizeTimer);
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
