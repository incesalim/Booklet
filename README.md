# Booklet

A quiet desktop reader for **PDF, EPUB and Markdown** books — with **select-to-explain**:
highlight any word or phrase and an AI model explains what it means *in that passage*.

Booklet is its own app. It doesn't open in your browser and doesn't need Chrome or Edge
installed: it ships with its own rendering engine (Electron), its own window and its own
settings.

## Install

**Windows** — download from the [Releases](https://github.com/incesalim/Booklet/releases) page:

- `Booklet Setup x.y.z.exe` — a normal installer (per-user, no admin needed). It registers
  Booklet for `.pdf`, `.epub` and `.md`, so *Open with → Booklet* works.
- `Booklet-x.y.z-portable.exe` — one file, nothing installed. Run it from anywhere.

Every push also builds these on GitHub Actions: open the *Actions* tab → the latest *Build*
run → *Artifacts*. A Linux `.AppImage` is built the same way; for macOS, run `npm run dist`
on a Mac.

Unsigned builds make Windows SmartScreen say "Windows protected your PC" the first time —
click *More info → Run anyway*.

## Reading

- Open a book with **Open a book…** (`Ctrl+O`), by dropping a file on the window, or by
  double-clicking a book once Booklet is the app for that file type.
- The start screen shows the book you were reading with its cover and how far you got, and
  your other recent books below it. **Every book reopens where you left off** (page, zoom
  and reading options included). If a book has moved, its card says so: *Find it…* points
  Booklet at the new place, *Remove from list* forgets it.
- **PDF**: continuous pages that fit the window width (up to 130%, so a wide window doesn't
  blow the text up), crisp text you can select and search.
- **EPUB**: paginated, one or two pages depending on window width; turn pages with `←` `→`,
  `Space`, `PgUp`/`PgDn` or the side arrows.
- **Markdown**: a typeset page with highlighted code blocks.
- **Contents** (`Ctrl+T`): PDF outline, EPUB table of contents, Markdown headings.
- **Find** (`Ctrl+F`): `Enter` / `Shift+Enter` for next / previous.
- **Go to page** (`Ctrl+G`, or click the page counter): type a page and press `Enter`. PDFs
  take the printed page too (`xii`, or `50` when page 50 is the PDF's 64th) and the counter
  shows it, as in `50 (64 / 400)`. EPUBs use the publisher's page numbers when the book has
  them; other EPUBs and Markdown go to a percentage.
- **Reading options** (the **Aa** button, `Ctrl+Shift+A`): text size, theme (Light, Sepia,
  Dark or follow the system) and, for EPUB and Markdown, font, line spacing, line length and
  justified text. Lines stay a comfortable length however wide the window is.
- **Text size** also works with `Ctrl+=` / `Ctrl+−` / `Ctrl+0`, or `Ctrl` + mouse wheel.
- `Esc` closes whatever is on top: reading options, find, the Explain panel, contents, then
  the book.
- The window first opens page-shaped: narrow and nearly as tall as the screen. After that it
  reopens at whatever size and place you left it.

## Select-to-explain

1. Select a word or phrase (double-click a word, or drag across a phrase).
2. Click the **Explain** bubble.
3. The **Explain panel** opens beside the book and explains it in context — meaning here,
   idiom origin, usage. The phrase stays highlighted on the page.
4. Ask for it **Simpler** or in **More detail**, or type your own follow-up question.

Each book keeps its explanations: reopen the panel (`Ctrl+E`) to read earlier ones, click a
phrase to jump back to it in the book, or remove ones you no longer need.

Set it up in **Settings** (`Ctrl+,`):

| | |
|---|---|
| **Provider** | OpenRouter (many models, some free) or z.ai |
| **API key** | Stored on this computer, encrypted with the operating system's keychain (Windows DPAPI / macOS Keychain / Linux libsecret). It never reaches the reading page. |
| **Model** | Any model id the provider accepts. Default: `openai/gpt-oss-120b` on OpenRouter (fractions of a cent per explanation), `glm-5.3-flash` on z.ai. |
| **Answer in** | Empty = the book's language, or name one (English, Türkçe, …). |

**Test key** makes a tiny request so you know it works before saving.

**What's sent:** only the selected text, its surrounding paragraph and the book's title (plus
the earlier answers when you ask a follow-up), to the provider you chose. Explanations are the *only* network traffic Booklet makes.

## Privacy & security

- The reading page runs sandboxed with no Node.js access and a Content-Security-Policy that
  blocks all network requests. Explanation requests are made by the app's main process.
- EPUB content renders in a script-less iframe; PDF rendering has `eval` and PDF JavaScript
  disabled.
- The page can only read files you picked, dropped or opened from the OS — not arbitrary paths.
- Settings and the reading library live in the app's own data folder
  (`%APPDATA%\Booklet` on Windows).

## Development

Requires Node.js 20+.

```bash
npm install
```

```bash
npm start
```

| Command | What it does |
|---|---|
| `npm start` | Build the page and run the app |
| `npm test` | End-to-end test: opens each sample book, explains a phrase and asks a follow-up (against a local stand-in API), tries the reading options, and checks the library, covers and a moved file. Needs Playwright (`npm i --no-save playwright`); on a headless Linux box run `xvfb-run -a npm test`. |
| `npm run dist` | Package for the current OS into `release/` |
| `npm run dist:win` | Package for Windows (run on Windows, or let GitHub Actions do it) |
| `node scripts/make-icons.mjs` | Redraw the app and file-type icons into `build/` (commit the result) |

### Layout

| Path | What |
|---|---|
| `electron/main.js` | Window, menus, files, library, settings, single-instance "Open with" |
| `electron/explain.js` | The explanation request (OpenRouter / z.ai, OpenAI-style API) |
| `electron/preload.cjs` | The small bridge the page is allowed to use |
| `src/app.js` | Library screen, reader shell, reading options, find, contents, settings dialog, keyboard |
| `src/explain.js` | Explain bubble and side panel |
| `src/readers/` | `pdf.js` (pdf.js viewer), `epub.js` (epub.js), `markdown.js` (marked + DOMPurify + highlight.js) |
| `src/styles.css` | All styling; themes are CSS variables |
| `scripts/build.mjs` | Bundles `src/` into `dist/` with esbuild |
| `scripts/smoke-test.mjs` | The end-to-end test |
| `scripts/make-icons.mjs` | Draws the icons: an open book in two shapes, a white page and a yellow one |
| `samples/` | Small sample books |
| `build/` | App and file-type icons (made by `scripts/make-icons.mjs`; `icon.svg` is the app icon's drawing) |

## License

MIT — see [LICENSE](LICENSE).
