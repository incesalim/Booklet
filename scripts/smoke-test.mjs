/* End-to-end smoke test: launch the real app on each sample book, check it
   renders, select a phrase, ask for an explanation and a follow-up (from a
   local stand-in API), try the reading options, and check the reading
   position, covers and explanations survive a restart.

   Run: npm test   (on Linux without a display: xvfb-run npm test) */
import { createRequire } from "node:module";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { _electron: electron } = require("playwright");

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const shots = process.env.BOOKLET_SHOT_DIR || path.join(root, "test-results");
await mkdir(shots, { recursive: true });

/* A stand-in for the chat-completions API. */
let lastRequest = null;
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    lastRequest = { auth: req.headers.authorization, body: JSON.parse(body || "{}") };
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      model: "stand-in-model",
      choices: [{ message: { content: "**Stand-in answer.** It means what it says here." } }],
    }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const apiUrl = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;

const userData = await mkdtemp(path.join(os.tmpdir(), "booklet-test-"));
const failures = [];
const check = (cond, msg) => {
  if (cond) console.log("  ✓", msg);
  else { console.log("  ✗", msg); failures.push(msg); }
};

async function launch(file) {
  /* BOOKLET_EXE tests a packaged build instead of the source tree. */
  const exe = process.env.BOOKLET_EXE;
  const app = await electron.launch({
    executablePath: exe || require("electron"),
    args: [...(exe ? [] : [root]), ...(file ? [file] : []), ...(process.getuid?.() === 0 ? ["--no-sandbox"] : [])],
    env: { ...process.env, BOOKLET_USER_DATA: userData, BOOKLET_TEST_API_URL: apiUrl },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    /* Book content is sandboxed without scripts on purpose; Chromium notes each block. */
    if (m.type() === "error" && !/frame is sandboxed and the 'allow-scripts'/.test(m.text())) {
      errors.push(`${m.text()} @ ${m.location().url}`);
    }
  });
  await page.setViewportSize?.({ width: 1100, height: 780 }).catch(() => {});
  return { app, page, errors };
}

/* Select the first sizeable run of text inside `scope` and fire pointerup. */
async function selectIn(frame, selector, eventTarget) {
  return frame.evaluate(({ selector, eventTarget }) => {
    const el = [...document.querySelectorAll(selector)].find((n) => /\w{4,}/.test(n.textContent));
    if (!el) return null;
    const text = el.firstChild && el.firstChild.nodeType === 3 ? el.firstChild : el;
    const m = /\w{4,}/.exec(text.textContent);
    const range = document.createRange();
    if (text.nodeType === 3) { range.setStart(text, m.index); range.setEnd(text, m.index + m[0].length); }
    else range.selectNodeContents(text);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const target = eventTarget ? document.querySelector(eventTarget) : el;
    target?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    return range.toString();
  }, { selector, eventTarget });
}

/* Open the go-to box (clicking the page counter, or Ctrl+G), type, press Enter. */
async function goTo(page, text, { click = false } = {}) {
  if (click) await page.click("#status");
  else await page.keyboard.press("Control+G");
  await page.waitForSelector("#goto:not([hidden])", { timeout: 3000 });
  await page.fill("#goto-input", text);
  await page.press("#goto-input", "Enter");
}

const books = [
  { file: "sample.pdf", ready: ".pdf-scroller .page canvas", select: ".textLayer span", target: ".pdf-scroller" },
  { file: "sample.md", ready: ".md-body p", select: ".md-body p", target: ".md-scroller" },
  { file: "sample.epub", ready: ".epub-host iframe", select: "p", frame: true },
];

let first = true;
for (const b of books) {
  console.log(`\n${b.file}`);
  const { app, page, errors } = await launch(path.join(root, "samples", b.file));
  try {
    await page.waitForSelector(b.ready, { timeout: 20000 });
    check(true, "renders");
    await page.waitForTimeout(800);

    let frame = page;
    if (b.frame) {
      const handle = await page.$(b.ready);
      frame = await handle.contentFrame();
      await frame.waitForSelector(b.select, { timeout: 10000 });
    }
    const picked = await selectIn(frame, b.select, b.target);
    check(Boolean(picked), `selected "${picked}"`);

    await page.waitForSelector("#explain-bubble:not([hidden])", { timeout: 5000 }).catch(() => {});
    check(await page.isVisible("#explain-bubble"), "Explain bubble appears");
    await page.screenshot({ path: path.join(shots, `${b.file}.png`) });

    await page.click("#explain-bubble");
    await page.waitForSelector("#explain-panel:not([hidden])", { timeout: 5000 }).catch(() => {});
    check(await page.isVisible("#explain-panel"), "Explain opens the side panel");

    if (first) {
      /* No key yet → the panel asks for one; saving it answers the waiting phrase. */
      await page.waitForSelector("#explain-list .xp-setup .text-btn", { timeout: 5000 }).catch(() => {});
      check(await page.isVisible("#explain-list .xp-setup .text-btn"), "no key → the panel offers to add one");
      await page.click("#explain-list .xp-setup .text-btn");
      await page.fill("#set-key", "sk-test-123");
      await page.click("#set-save");
      await page.waitForSelector("#settings", { state: "hidden" });
      first = false;
    }

    const last = "#explain-list .xp:last-child";
    await page.waitForSelector(`${last} .xp-answer strong`, { timeout: 10000 }).catch(() => {});
    const answer = await page.textContent(last).catch(() => "");
    check(/Stand-in answer/.test(answer || ""), "explanation shows in the panel");
    check(lastRequest?.auth === "Bearer sk-test-123", "key sent only as the Authorization header");
    check(JSON.stringify(lastRequest?.body || "").includes(picked), "request carries the selected phrase");
    const marked = await page.evaluate(() => {
      const hl = CSS.highlights.get("booklet-explained");
      if (hl) return [...hl].map(String).join(" ");
      return document.querySelector(".epub-host g.booklet-explained") ? "(epub mark)" : "";
    });
    check(marked === picked || marked === "(epub mark)", `the explained phrase stays highlighted (${marked || "none"})`);

    /* A follow-up keeps the exchange: the earlier answer goes with the question. */
    await page.click(`${last} .chip >> text=Simpler`);
    await page.waitForSelector(`${last} .xp-turn .xp-answer strong`, { timeout: 10000 }).catch(() => {});
    check(await page.isVisible(`${last} .xp-turn .xp-answer`), "a follow-up answer appears under the first");
    const msgs = lastRequest?.body?.messages || [];
    check(msgs.length === 4 && msgs[2].role === "assistant" && /more simply/.test(msgs[3].content), "follow-up sends the earlier answer and the question");
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `${b.file}-explain.png`) });
    await page.click("#explain-close");
    check(!(await page.isVisible("#explain-panel")), "the panel closes");

    /* Contents panel */
    await page.click("#toc-btn");
    await page.waitForTimeout(300);
    check(await page.isVisible("#toc"), "contents panel opens");
    await page.click("#toc-btn");

    /* Reading options */
    await page.click("#reading-btn");
    check(await page.isVisible("#reading-panel"), "reading options open");
    const size = (await page.textContent("#size-value")).trim();
    check(/^\d+%$/.test(size), `size shows "${size}"`);

    if (b.file === "sample.pdf") {
      check(await page.getAttribute("#size-fit", "aria-pressed") === "true", "PDF opens fitted to the width");
      check(!(await page.isVisible("#reading-panel [data-pref=font]")), "PDF hides the font options");
      await page.click("#size-up");
      await page.waitForTimeout(300);
      check((await page.textContent("#size-value")).trim() !== size, "zooming in changes the size");
      await page.click("#size-fit");
      await page.keyboard.press("Escape");
      const status = await page.textContent("#status");
      check(/^\d+ \/ \d+$/.test(status.trim()), `page status shows "${status.trim()}"`);
      await page.click("#find-btn");
      await page.fill("#find-input", "the");
      await page.waitForTimeout(1200);
      const count = await page.textContent("#find-count");
      check(/\d+ \/ \d+|No results/.test(count), `find reports "${count}"`);
      await page.keyboard.press("Escape");
    }

    if (b.file === "sample.md") {
      const width = () => page.evaluate(() => document.querySelector(".md-body").getBoundingClientRect().width);
      const normal = await width();
      check(normal <= 17 * 36 + 64 + 1, `Markdown lines stay a readable length (${Math.round(normal)}px)`);
      await page.click("#reading-panel [data-pref=width] [data-value=narrow]");
      check(await width() < normal - 50, "a shorter line length narrows the text");
      await page.click("#reading-panel [data-pref=font] [data-value=sans]");
      const font = await page.evaluate(() => getComputedStyle(document.querySelector(".md-body")).fontFamily);
      check(/Segoe UI|system-ui/.test(font), "Sans switches the text face");
      await page.click("#reading-panel [data-pref=font] [data-value=original]");
      await page.click("#reading-panel [data-pref=width] [data-value=normal]");
      await page.keyboard.press("Escape");
      /* A book without pages goes to a percentage. */
      await goTo(page, "100", { click: true });
      check(await page.textContent("#goto-suffix") === "%", "Markdown goes to a percentage");
      await page.waitForTimeout(300);
      check((await page.textContent("#status")).trim() === "100%", `going to 100% reaches the end (${(await page.textContent("#status")).trim()})`);
    }

    if (b.file === "sample.epub") {
      const hostWidth = () => page.evaluate(() => document.querySelector(".epub-host").getBoundingClientRect().width);
      const normal = await hostWidth();
      /* one page at this window size: 35em of 16px text plus one gap */
      check(Math.abs(normal - (35 * 16 + 48)) <= 2, `EPUB lines stay a readable length (${Math.round(normal)}px page)`);
      await page.click("#reading-panel [data-pref=width] [data-value=wide]");
      await page.waitForTimeout(400);
      check(Math.abs((await hostWidth()) - (42 * 16 + 48)) <= 2, "a longer line length widens the page");
      await page.click("#reading-panel [data-pref=width] [data-value=normal]");
      /* Changing the layout can swap the chapter's frame, so wait for it. */
      const align = async () => {
        const handle = await page.waitForSelector(".epub-host iframe", { timeout: 5000 });
        const f = await handle.contentFrame();
        await f.waitForSelector("[data-bk-body]", { timeout: 5000 });
        return f.evaluate(() => getComputedStyle(document.querySelector("[data-bk-body]")).textAlign);
      };
      const before = await align();
      await page.click("#reading-panel .switch-row");
      await page.waitForTimeout(400);
      const after = await align();
      check(before === "left" && after === "justify", `Justify text switches paragraphs (${before} → ${after})`);
      await page.click("#reading-panel .switch-row");
      await page.keyboard.press("Escape");
      /* No printed page numbers in this book: go to a percentage. */
      await page.waitForFunction(() => /%$/.test(document.querySelector("#status").textContent), null, { timeout: 10000 });
      const from = parseInt(await page.textContent("#status"), 10);
      await goTo(page, "100");
      check(await page.textContent("#goto-suffix") === "%", "an EPUB without page numbers goes to a percentage");
      await page.waitForFunction((f) => parseInt(document.querySelector("#status").textContent, 10) > f, from, { timeout: 5000 }).catch(() => {});
      const to = parseInt(await page.textContent("#status"), 10);
      check(to > from, `going to 100% moves forward (${from}% → ${to}%)`);
    }

    /* Back to the library: the book is the one to continue. */
    await page.click("#back-btn");
    await page.waitForSelector("#current:not([hidden]) .hero-title", { timeout: 5000 }).catch(() => {});
    check(await page.isVisible("#current .hero-title"), "library shows the book to continue");
    await page.screenshot({ path: path.join(shots, `${b.file}-library.png`) });

    check(errors.length === 0, "no page errors" + (errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""));
  } catch (e) {
    check(false, `crashed: ${e.message}`);
    await page.screenshot({ path: path.join(shots, `${b.file}-failure.png`) }).catch(() => {});
  } finally {
    await app.close();
  }
}

/* Reopen from the library after a restart. */
console.log("\nrestart");
{
  const { app, page, errors } = await launch(null);
  try {
    await page.waitForSelector("#current .hero-title", { timeout: 10000 });
    const count = 1 + await page.locator("#shelf-list .book").count();
    check(count === 3, `library remembers ${count} books`);
    check(await page.locator(".cover img").count() >= 1, "covers are drawn from the books");
    await page.click("#current .primary");
    await page.waitForSelector("#reader:not([hidden])", { timeout: 10000 });
    check(true, "reopens a book from the library");
    await page.click("#explain-btn");
    await page.waitForTimeout(500);
    check(await page.locator("#explain-list .xp").count() >= 1, "earlier explanations are still there");
    check(errors.length === 0, "no page errors" + (errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""));
  } catch (e) {
    check(false, `crashed: ${e.message}`);
    await page.screenshot({ path: path.join(shots, "restart-failure.png") }).catch(() => {});
  } finally {
    await app.close();
  }
}

/* A book that moved: the library says so and offers to find it. */
console.log("\nmoved file");
{
  const file = path.join(userData, "Moved Notes.md");
  await writeFile(file, "# Moved notes\n\nA short book that is about to move.\n");
  let { app, page, errors } = await launch(file);
  await page.waitForSelector(".md-body p", { timeout: 20000 }).catch(() => {});
  await app.close();
  await rm(file);
  ({ app, page, errors } = await launch(null));
  try {
    await page.waitForSelector("#current .hero-title", { timeout: 10000 });
    check(await page.isVisible("#current .missing-note"), "the missing book is marked");
    await page.click("#current .cover");
    await page.waitForSelector("#notice:not([hidden])", { timeout: 5000 }).catch(() => {});
    const text = await page.textContent("#notice-text").catch(() => "");
    check(/Can't find .Moved Notes\.md/.test(text) && !/ENOENT/.test(text), `plain message: "${text}"`);
    check(await page.isVisible("#notice-locate"), "offers to find the file");
    await page.screenshot({ path: path.join(shots, "moved-file.png") });
    await page.click("#notice-forget");
    await page.waitForTimeout(300);
    check(!(await page.isVisible("#current .missing-note")), "Remove from list drops it");
    check(errors.length === 0, "no page errors" + (errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""));
  } catch (e) {
    check(false, `crashed: ${e.message}`);
    await page.screenshot({ path: path.join(shots, "moved-file-failure.png") }).catch(() => {});
  } finally {
    await app.close();
  }
}

/* A book whose cover is narrower than its pages: fit-to-width must fit the
   pages. It used to fit the cover, and every page after it spilled about
   three times past the window. Fitting also stops at 130%, so a wide window
   doesn't blow the text up. */
console.log("\nnarrow cover");
{
  const file = path.join(userData, "narrow-cover.pdf");
  await writeFile(file, blankPdf([[200, 300], [600, 800], [600, 800]]));
  const { app, page, errors } = await launch(file);
  try {
    /* Pages start at the first page's size until pdf.js has read the rest. */
    await page.waitForFunction(() => {
      const p = document.querySelectorAll(".pdf-scroller .page");
      return p.length === 3 && p[0].getBoundingClientRect().width !== p[1].getBoundingClientRect().width;
    }, null, { timeout: 20000 });
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const sc = document.querySelector(".pdf-scroller");
      const inside = document.querySelectorAll(".pdf-scroller .page")[1];
      return { client: sc.clientWidth, scroll: sc.scrollWidth, inside: Math.round(inside.getBoundingClientRect().width) };
    });
    const expect = Math.min(m.client, 600 * (96 / 72) * 1.3);
    check(m.scroll <= m.client + 1, `no sideways scrolling (${m.scroll}px of content in ${m.client}px)`);
    check(Math.abs(m.inside - expect) <= 2, `inside pages fit the width, up to 130% (${m.inside}px, expected ${Math.round(expect)}px)`);
    check(errors.length === 0, "no page errors" + (errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""));
  } catch (e) {
    check(false, `crashed: ${e.message}`);
    await page.screenshot({ path: path.join(shots, "narrow-cover-failure.png") }).catch(() => {});
  } finally {
    await app.close();
  }
}

/* Go to a page: by printed page label or page number in a PDF, by the
   publisher's page numbers in an EPUB that has them. */
console.log("\ngo to page");
{
  /* Six pages printed i, ii, 1, 2, 3, 4. */
  const file = path.join(userData, "labelled.pdf");
  await writeFile(file, blankPdf(Array(6).fill([600, 800]), "/PageLabels << /Nums [0 << /S /r >> 2 << /S /D >>] >>"));
  const { app, page, errors } = await launch(file);
  const status = async () => (await page.textContent("#status")).trim();
  const settle = (want) => page.waitForFunction((w) => document.querySelector("#status").textContent.trim() === w, want, { timeout: 5000 }).catch(() => {});
  try {
    await page.waitForSelector(".pdf-scroller .page canvas", { timeout: 20000 });
    await settle("i (1 / 6)");
    check(await status() === "i (1 / 6)", `the counter shows the printed page ("${await status()}")`);
    await page.click("#status");
    await page.waitForSelector("#goto:not([hidden])", { timeout: 3000 }).catch(() => {});
    check(await page.inputValue("#goto-input") === "i" && await page.textContent("#goto-suffix") === "(1 / 6)", "clicking the counter opens the page box");
    await page.fill("#goto-input", "3");
    await page.press("#goto-input", "Enter");
    await settle("3 (5 / 6)");
    check(await status() === "3 (5 / 6)", `typing a printed page goes there ("${await status()}")`);
    check(!(await page.isVisible("#goto")), "the box closes after going");
    await goTo(page, "ii");
    await settle("ii (2 / 6)");
    check(await status() === "ii (2 / 6)", `Ctrl+G takes roman numerals too ("${await status()}")`);
    await goTo(page, "6");
    await settle("4 (6 / 6)");
    check(await status() === "4 (6 / 6)", `a number that isn't a printed page is the page count ("${await status()}")`);
    await goTo(page, "seven");
    check(await page.isVisible("#goto-input.invalid"), "a page that doesn't exist is refused");
    await page.keyboard.press("Escape");
    check(!(await page.isVisible("#goto")) && await page.isVisible("#reader"), "Esc closes the box and keeps the book open");
    check(errors.length === 0, "no page errors" + (errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""));
  } catch (e) {
    check(false, `crashed: ${e.message}`);
    await page.screenshot({ path: path.join(shots, "goto-pdf-failure.png") }).catch(() => {});
  } finally {
    await app.close();
  }
}
{
  const file = path.join(userData, "paged.epub");
  await writeFile(file, await pagedEpub(6));
  const { app, page, errors } = await launch(file);
  /* "4–5 / 6" when a screen holds the end of one page and the start of the next. */
  const shows = (n) => page.waitForFunction((n) => {
    const m = /^(\d+)(?:–(\d+))? \/ 6$/.exec(document.querySelector("#status").textContent.trim());
    return m && +m[1] <= n && n <= +(m[2] || m[1]);
  }, n, { timeout: 8000 }).then(() => true, () => false);
  try {
    await page.waitForSelector(".epub-host iframe", { timeout: 20000 });
    check(await shows(1), `an EPUB with page numbers shows them ("${(await page.textContent("#status")).trim()}")`);
    await goTo(page, "5");
    check(await shows(5), `going to page 5 shows it ("${(await page.textContent("#status")).trim()}")`);
    await goTo(page, "2");
    check(await shows(2), `and back to page 2 ("${(await page.textContent("#status")).trim()}")`);
    check(errors.length === 0, "no page errors" + (errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""));
  } catch (e) {
    check(false, `crashed: ${e.message}`);
    await page.screenshot({ path: path.join(shots, "goto-epub-failure.png") }).catch(() => {});
  } finally {
    await app.close();
  }
}

/* An EPUB 2 book whose NCX lists printed pages 1…n, two chapters. */
async function pagedEpub(n) {
  const JSZip = require("jszip");
  const zip = new JSZip();
  const words = "the river keeps its patient course past the old mill and the reeds bend where the water turns".split(" ");
  const para = (seed) => Array.from({ length: 160 }, (_, i) => words[(i * 7 + seed) % words.length]).join(" ") + ".";
  const half = Math.ceil(n / 2);
  const chapter = (pages) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>c</title></head><body>
${pages.map((p) => `<p><span id="p${p}" epub:type="pagebreak" title="${p}"></span>${para(p)}</p><p>${para(p + 3)}</p>`).join("\n")}
</body></html>`;
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file("META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  zip.file("OEBPS/content.opf", `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Paged</dc:title><dc:identifier id="id">paged-test</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine></package>`);
  zip.file("OEBPS/toc.ncx", `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/><docTitle><text>Paged</text></docTitle>
<navMap><navPoint id="n1" playOrder="1"><navLabel><text>One</text></navLabel><content src="c1.xhtml"/></navPoint><navPoint id="n2" playOrder="2"><navLabel><text>Two</text></navLabel><content src="c2.xhtml"/></navPoint></navMap>
<pageList>${range(1, n).map((p) => `<pageTarget id="pt${p}" type="normal" value="${p}" playOrder="${p + 2}"><navLabel><text>${p}</text></navLabel><content src="${p <= half ? "c1" : "c2"}.xhtml#p${p}"/></pageTarget>`).join("")}</pageList></ncx>`);
  zip.file("OEBPS/c1.xhtml", chapter(range(1, half)));
  zip.file("OEBPS/c2.xhtml", chapter(range(half + 1, n)));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/* A minimal PDF of blank pages, sizes in points; `catalog` adds entries to the catalog. */
function blankPdf(sizes, catalog = "") {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${catalog}>>`,
    `<< /Type /Pages /Kids [${sizes.map((_, i) => `${i + 3} 0 R`).join(" ")}] /Count ${sizes.length} >>`,
    ...sizes.map(([w, h]) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] >>`),
  ];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

server.close();
await rm(userData, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nAll checks passed");
process.exit(failures.length ? 1 : 0);
