/* PDF — rendered with pdf.js's viewer component straight into the page (no
   iframe), so its text layer is ordinary DOM: selection, find and explain all
   work on it directly. */
import "./pdfjs-global.js";
import * as pdfjsLib from "pdfjs-dist";
import { EventBus, PDFLinkService, PDFFindController, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import "pdfjs-dist/web/pdf_viewer.css";

pdfjsLib.GlobalWorkerOptions.workerSrc = "./pdf.worker.min.mjs";

const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

export async function openPdf(view, book, ctx) {
  const scroller = document.createElement("div");
  scroller.className = "pdf-scroller";
  scroller.tabIndex = 0;
  const inner = document.createElement("div");
  inner.className = "pdfViewer";
  scroller.appendChild(inner);
  view.appendChild(scroller);

  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus });
  const findController = new PDFFindController({ eventBus, linkService });
  const viewer = new PDFViewer({
    container: scroller,
    viewer: inner,
    eventBus,
    linkService,
    findController,
    removePageBorders: true,
    annotationMode: pdfjsLib.AnnotationMode.ENABLE,
    annotationEditorMode: pdfjsLib.AnnotationEditorType.DISABLE,
  });
  linkService.setViewer(viewer);

  /* Links inside the PDF: internal ones navigate, external ones go to the browser. */
  linkService.externalLinkTarget = 2; /* LinkTarget.BLANK → window.open → main process → browser */

  const task = pdfjsLib.getDocument({
    data: book.data,
    isEvalSupported: false,       /* no eval in font rendering (CVE-2024-4367 class of bugs) */
    enableScripting: false,
    cMapUrl: "./pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "./pdfjs/standard_fonts/",
    wasmUrl: "./pdfjs/wasm/",
    iccUrl: "./pdfjs/iccs/",
  });
  const pdf = await task.promise;

  const saved = book.position && typeof book.position === "object" ? book.position : null;
  let destroyed = false;

  const pagesReady = new Promise((resolve) => {
    eventBus.on("pagesinit", () => {
      viewer.currentScaleValue = saved?.scale || "page-width";
      if (saved?.page > 1 && saved.page <= pdf.numPages) viewer.currentPageNumber = saved.page;
      resolve();
    }, { once: true });
  });

  viewer.setDocument(pdf);
  linkService.setDocument(pdf, null);

  const meta = await pdf.getMetadata().catch(() => null);
  const title = meta?.info?.Title && String(meta.info.Title).trim();

  const report = () => {
    if (destroyed) return;
    ctx.onStatus(`${viewer.currentPageNumber} / ${pdf.numPages}`);
    ctx.onPosition();
  };
  eventBus.on("pagechanging", report);
  eventBus.on("scalechanging", () => { ctx.onClearSelection(); report(); });
  scroller.addEventListener("scroll", () => ctx.onClearSelection(), { passive: true });

  /* Keep "fit to width" fitting when the window resizes. */
  const ro = new ResizeObserver(() => {
    const v = viewer.currentScaleValue;
    if (v === "page-width" || v === "page-fit" || v === "auto") viewer.currentScaleValue = v;
  });
  ro.observe(scroller);

  /* Find */
  eventBus.on("updatefindmatchescount", ({ matchesCount }) => ctx.onFindCount(matchesCount.current, matchesCount.total));
  eventBus.on("updatefindcontrolstate", ({ state, matchesCount }) => {
    if (state === 1 /* NOT_FOUND */) ctx.onFindCount(0, 0);
    else if (matchesCount) ctx.onFindCount(matchesCount.current, matchesCount.total);
  });
  let lastQuery = "";

  /* Selection → explain */
  const offerSelection = () => {
    const sel = document.getSelection();
    const text = sel ? String(sel).trim() : "";
    if (!text || !sel.rangeCount || !scroller.contains(sel.anchorNode)) return;
    const range = sel.getRangeAt(0);
    ctx.onSelect({ text, context: pageText(range, text), rect: range.getBoundingClientRect() });
  };
  scroller.addEventListener("pointerup", () => setTimeout(offerSelection, 0));
  scroller.addEventListener("keyup", (e) => { if (e.shiftKey) offerSelection(); });

  await pagesReady;
  report();

  return {
    title,
    focus: () => scroller.focus({ preventScroll: true }),
    next: () => viewer.nextPage(),
    prev: () => viewer.previousPage(),
    /* Space/arrows scroll the page natively — the reader handles PageUp/Down. */
    pagedKeys: false,
    zoom(dir) {
      if (dir === 0) { viewer.currentScaleValue = "page-width"; return; }
      const cur = viewer.currentScale;
      const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur + 0.01) : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.01);
      if (next) viewer.currentScale = next;
    },
    find(query, { previous = false } = {}) {
      const again = query === lastQuery;
      lastQuery = query;
      eventBus.dispatch("find", {
        source: null,
        type: again ? "again" : "",
        query,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious: previous,
        matchDiacritics: false,
      });
    },
    clearFind() {
      lastQuery = "";
      eventBus.dispatch("findbarclose", { source: null });
    },
    async toc() {
      const outline = await pdf.getOutline().catch(() => null);
      const map = (items) => (items || []).map((it) => ({
        label: it.title,
        go: () => {
          if (it.dest) linkService.goToDestination(it.dest);
          else if (it.url) ctx.openExternal(it.url);
        },
        children: map(it.items),
      }));
      return map(outline);
    },
    position() {
      const v = viewer.currentScaleValue;
      return {
        position: { page: viewer.currentPageNumber, scale: typeof v === "string" && isNaN(+v) ? v : viewer.currentScale },
        progress: pdf.numPages > 1 ? (viewer.currentPageNumber - 1) / (pdf.numPages - 1) : 1,
      };
    },
    setTheme() { /* pages stay paper-white; the surround follows the theme via CSS */ },
    destroy() {
      destroyed = true;
      ro.disconnect();
      viewer.setDocument(null);
      linkService.setDocument(null);
      task.destroy();
      scroller.remove();
    },
  };
}

/* The text layer has no paragraphs — just positioned line chunks. Take the
   page's text and cut a window around the selection as context. */
function pageText(range, text) {
  const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const layer = node?.closest?.(".textLayer");
  if (!layer) return "";
  const full = (layer.textContent || "").replace(/\s+/g, " ").trim();
  const needle = text.replace(/\s+/g, " ").trim();
  const at = full.indexOf(needle);
  if (at < 0) return full.slice(0, 800);
  return full.slice(Math.max(0, at - 400), at + needle.length + 400);
}
