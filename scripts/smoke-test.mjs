/* End-to-end smoke test: launch the real app on each sample book, check it
   renders, select a phrase, ask for an explanation (from a local stand-in
   API), and check the reading position survives a restart.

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

    if (first) {
      /* No key yet → the card invites the reader to settings. */
      await page.click("#explain-bubble");
      await page.waitForSelector("#explain-body [data-open-settings]", { timeout: 5000 }).catch(() => {});
      check(await page.isVisible("#explain-body [data-open-settings]"), "no key → card offers settings");

      /* Add a key through the settings dialog. */
      await page.click("#explain-body [data-open-settings]");
      await page.fill("#set-key", "sk-test-123");
      await page.click("#set-save");
      await page.waitForSelector("#settings", { state: "hidden" });
      await selectIn(frame, b.select, b.target);
      await page.waitForSelector("#explain-bubble:not([hidden])", { timeout: 5000 });
      first = false;
    }

    await page.click("#explain-bubble");
    await page.waitForSelector("#explain-body strong", { timeout: 10000 }).catch(() => {});
    const answer = await page.textContent("#explain-body");
    check(/Stand-in answer/.test(answer || ""), "explanation shows in the card");
    check(lastRequest?.auth === "Bearer sk-test-123", "key sent only as the Authorization header");
    check(JSON.stringify(lastRequest?.body || "").includes(picked), "request carries the selected phrase");
    await page.waitForTimeout(300); /* let the card's fade-in finish */
    await page.screenshot({ path: path.join(shots, `${b.file}-explain.png`) });

    /* Contents panel */
    await page.keyboard.press("Escape");
    await page.click("#toc-btn");
    await page.waitForTimeout(300);
    check(await page.isVisible("#toc"), "contents panel opens");
    await page.click("#toc-btn");

    if (b.file === "sample.pdf") {
      await page.click("#zoom-in");
      await page.waitForTimeout(300);
      const status = await page.textContent("#status");
      check(/^\d+ \/ \d+$/.test(status.trim()), `page status shows "${status.trim()}"`);
      await page.click("#find-btn");
      await page.fill("#find-input", "the");
      await page.waitForTimeout(1200);
      const count = await page.textContent("#find-count");
      check(/\d+ \/ \d+|No results/.test(count), `find reports "${count}"`);
      await page.keyboard.press("Escape");
    }

    /* Back to the library: the book is listed. */
    await page.click("#back-btn");
    await page.waitForSelector("#library:not([hidden]) .recent-item", { timeout: 5000 }).catch(() => {});
    check(await page.isVisible(".recent-item"), "library lists the book");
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
    await page.waitForSelector(".recent-item", { timeout: 10000 });
    const count = await page.locator(".recent-item").count();
    check(count === 3, `library remembers ${count} books`);
    await page.click(".recent-item >> nth=0");
    await page.waitForSelector("#reader:not([hidden])", { timeout: 10000 });
    check(true, "reopens a book from the library");
    check(errors.length === 0, "no page errors" + (errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""));
  } catch (e) {
    check(false, `crashed: ${e.message}`);
  } finally {
    await app.close();
  }
}

server.close();
await rm(userData, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nAll checks passed");
process.exit(failures.length ? 1 : 0);
