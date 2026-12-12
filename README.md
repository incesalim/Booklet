<p align="center"><img src="build/icon.png" width="112" alt="Booklet icon: an open book, one page white and one yellow"></p>

<h1 align="center">Booklet</h1>

<p align="center">A calm desktop reader for PDF, EPUB and Markdown that explains what you highlight.</p>

Select a word or a phrase and Booklet asks an AI model what it means *in that passage*: the
archaic word, the idiom, the name dropped without introduction. The answer appears beside
the page, and you can ask for it simpler, in more detail, or follow up in your own words.

You bring your own API key (OpenRouter has free models). Nothing but the passage you asked
about ever leaves your computer.

## Download

From the [Releases](https://github.com/incesalim/Booklet/releases) page:

| | |
|---|---|
| **Windows installer** | `Booklet Setup x.y.z.exe`. Installs for you only, no admin rights needed, and offers Booklet in *Open with* for `.pdf`, `.epub` and `.md` files. |
| **Windows portable** | `Booklet-x.y.z-portable.exe`. One file, nothing installed; run it from anywhere. |
| **Linux** | `Booklet-x.y.z.AppImage`. Make it executable and run it. |
| **macOS** | No download yet: build it on a Mac with `npm run dist` (see [Development](#development)). |

The builds aren't code-signed, so the first time you run one, Windows SmartScreen says
"Windows protected your PC". Choose *More info → Run anyway*.

## Reading

- **Open a book** with *Open a book…* (`Ctrl+O`), by dropping a file on the window, or by
  double-clicking it once Booklet is the app for that file type.
- **PDF**: continuous pages fitted to the window's width (up to 130%, so a wide window
  doesn't blow the text up), with text you can select and search.
- **EPUB**: real pages, one or two side by side depending on the window. Turn them with the
  arrow keys, `Space`, `PgUp`/`PgDn` or the arrows at the sides.
- **Markdown**: a typeset page, code blocks highlighted.
- **Reading options** (the **Aa** button): text size, and Light, Sepia or Dark (or follow
  the system). For EPUB and Markdown also the font, line spacing, line length and justified
  text. Lines stay a comfortable length however wide the window is.
- **Go to page** (click the page counter, or `Ctrl+G`). In a PDF you can type the page
  number printed in the book: if page 50 is the file's 64th page, `50` takes you there and
  the counter reads `50 (64 / 400)`; roman numerals like `xii` work too. EPUBs use the
  publisher's page numbers when the book has them; other EPUBs and Markdown take a
  percentage.
- **Contents** (`Ctrl+T`): the PDF's outline, the EPUB's table of contents, or the Markdown
  headings. **Find** (`Ctrl+F`) searches the whole book.

## Explain what you select

1. Select a word or phrase: double-click a word, or drag across a phrase.
2. Click the **Explain** bubble that appears.
3. The answer opens in a panel beside the book, and the phrase stays highlighted on the page.
4. Ask for it **Simpler** or with **More detail**, or type a follow-up question.

Each book keeps its explanations. Reopen the panel (`Ctrl+E`) to read earlier ones, click a
phrase to jump back to it, or remove the ones you no longer need.

### Setting it up

Open **Settings** (`Ctrl+,`):

| | |
|---|---|
| **Provider** | [OpenRouter](https://openrouter.ai) (many models, some free) or [z.ai](https://z.ai). |
| **API key** | Kept on this computer, encrypted by the operating system (Windows DPAPI, macOS Keychain, Linux libsecret). The reading page never sees it. |
| **Model** | Any model the provider offers. Defaults: `openai/gpt-oss-120b` on OpenRouter (a fraction of a cent per explanation), `glm-5.3-flash` on z.ai. |
| **Answer in** | Leave it empty to get answers in the book's language, or name one: English, Türkçe, … |

**Test key** sends a tiny request so you know the key works before you save it.

**What's sent:** the phrase you selected, the paragraph around it and the book's title (with
the earlier answers when you ask a follow-up), to the provider you chose. That is the only
network traffic Booklet makes.

## Your library

- The start screen shows the book you're reading, with its cover and how far you've got,
  and your other recent books below.
- **Every book reopens where you left off**: page, zoom and reading options included.
- If a book has been moved or renamed, its card says so. *Find it…* points Booklet at the
  new place; *Remove from list* forgets it.
- The window first opens page-shaped, narrow and nearly as tall as the screen. After that it
  reopens at the size and place you left it.

## Keyboard

| Keys | Does |
|---|---|
| `Ctrl+O` | Open a book |
| `Ctrl+W` / `Esc` | Back to the library (`Esc` first closes whatever is open on top) |
| `←` `→` `Space` `PgUp` `PgDn` | Turn the page (EPUB); `PgUp`/`PgDn` and `←` `→` move by page in a PDF |
| `Ctrl+G` | Go to page |
| `Ctrl+F` | Find; `Enter` / `Shift+Enter` for next / previous |
| `Ctrl+T` | Contents |
| `Ctrl+E` | Explanations panel |
| `Ctrl+Shift+A` | Reading options |
| `Ctrl+=` `Ctrl+-` `Ctrl+0`, `Ctrl` + wheel | Bigger, smaller, back to the default size (fit to width for a PDF) |
| `Ctrl+,` | Settings |
| `F11` | Full screen |

On a Mac, use `Cmd` for `Ctrl`.

## Privacy and security

- The reading page runs in a sandbox with no access to Node.js, and its
  Content-Security-Policy blocks every network request. Explanations are requested by the
  app's main process, which is the only part that talks to the network.
- EPUB chapters render in an iframe with scripts turned off; PDFs render with `eval` and PDF
  JavaScript disabled.
- The page can open only files you picked, dropped or opened from the system, never an
  arbitrary path.
- Settings, the library and explanations live in the app's own data folder
  (`%APPDATA%\Booklet` on Windows).

## Development

Booklet is an [Electron](https://www.electronjs.org) app built with plain JavaScript, using
[pdf.js](https://mozilla.github.io/pdf.js/), [epub.js](https://github.com/futurepress/epub.js),
[marked](https://marked.js.org), [DOMPurify](https://github.com/cure53/DOMPurify) and
[highlight.js](https://highlightjs.org). You need Node.js 20 or later.

```bash
npm install
npm start
```

| Command | What it does |
|---|---|
| `npm start` | Build the page and run the app |
| `npm test` | End-to-end test of the real app: opens each sample book, explains a phrase and asks a follow-up (against a local stand-in API), tries the reading options and go to page, and checks the library, covers and a moved file. Needs Playwright (`npm i --no-save playwright`); on Linux without a display run `xvfb-run -a npm test`. |
| `npm run dist` | Package for the current system into `release/` |
| `npm run dist:win` | Package for Windows |
| `node scripts/make-icons.mjs` | Redraw the app and file-type icons into `build/` |

Every push builds Windows and Linux packages on GitHub Actions (the run's *Artifacts*), and
pushing a tag like `v2.2.0` publishes them as a release.

### Layout

| Path | What's there |
|---|---|
| `electron/main.js` | Window, menus, files, library, settings, *Open with* |
| `electron/explain.js` | The explanation request (OpenRouter or z.ai, OpenAI-style API) |
| `electron/preload.cjs` | The small bridge the page is allowed to use |
| `src/app.js` | Library, reader, reading options, find, go to page, contents, settings, keyboard |
| `src/explain.js` | The Explain bubble and side panel |
| `src/readers/` | `pdf.js`, `epub.js` and `markdown.js`: one reader per format |
| `src/styles.css` | All the styling; themes are CSS variables |
| `scripts/build.mjs` | Bundles `src/` into `dist/` with esbuild |
| `scripts/smoke-test.mjs` | The end-to-end test |
| `scripts/make-icons.mjs` | Draws the icons |
| `samples/` | Small sample books |
| `build/` | App and file-type icons (`icon.svg` is the app icon's drawing) |

## License

MIT. See [LICENSE](LICENSE).
