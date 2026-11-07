# Booklet

A small, local-first reader for PDF, EPUB and Markdown books — with **select-to-explain**:
highlight any word or phrase while reading, and an LLM explains it in the context of the passage.

Everything runs locally in an app-window browser. The only network traffic is the explanation
request you explicitly trigger.

## Install (Windows)

1. Download or clone this repository and put the folder anywhere you like.
2. Run **`Booklet.exe`**. That's it — the launcher finds Chrome or Edge on its own and opens
   the reader in its own app window with its own private browser profile (created as `profile/`
   inside the folder — your settings and API keys never touch your main browser).

No installer, no admin rights, nothing in the registry. To remove it, delete the folder.

Optionally, make Booklet your default book app: right-click any `.pdf` / `.epub` / `.md` file →
*Open with → Choose another app* → *Booklet.exe* (always). Double-clicked books open straight
into the reader.

**Other platforms / no exe?** Open `index.html` in any Chromium browser (Chrome, Edge, Brave…)
and drag a book in. Reading works fully; the app-window polish is what the launcher adds.

## Reading

- Open a book by dropping the file anywhere, the **Open** button, or double-clicking the file
  (the Windows launcher hands it over).
- **PDF** renders through a bundled pdf.js viewer (zoom, search, thumbnails) — fully offline.
- **EPUB** renders paginated with page-turn arrows and keyboard (`←` `→`, space); theme follows
  Windows light/dark automatically.
- **Markdown** renders GitHub-style, sanitized, with code highlighting.
- `Esc` closes the book.

## Select-to-explain

1. Select a word or phrase (double-click a word, or drag across a phrase).
2. An **Explain** bubble appears above the selection — click it.
3. A card explains the phrase in context — meaning in this passage, idiom notes, usage —
   with the model name in the footer and a copy button.

### Settings (gear, bottom-left)

- **Provider**: z.ai or OpenRouter — both are plain OpenAI-style API calls made directly
  from the reader page.
- **API key**: stored only on this computer (in the reader's own browser profile, `profile/`).
- **Model**: any id the provider accepts. Defaults: `glm-5.3-flash` (z.ai) or a free model
  (OpenRouter). `openai/gpt-oss-120b` is a great cheap pick on OpenRouter (~$0.00002 per
  explanation).
- **Language**: match the book's language, or force one.
- **Test key** does a one-token round trip before you commit.

The request sends only: the selected text, the surrounding paragraph, the book title —
and a short system prompt asking for a concise in-context explanation.

## Layout

| Path | What |
|---|---|
| `index.html`, `app.css` | Shell and styles (light/dark via CSS variables) |
| `app.js` | Opening books, rendering, selection capture per format |
| `explain.js` | Explain bubble, card, settings panel, LLM calls |
| `launcher/` | Source + build script for `Booklet.exe` (C#, built with the .NET Framework compiler that ships with Windows — run `launcher\build.cmd`) |
| `lib/` | Vendored: epub.js, pdf.js, marked, DOMPurify, highlight.js, JSZip |
| `sample books/` | Tiny sample files for trying it out |

## Notes for future maintainers

- `Booklet.exe` is a tiny portable .NET launcher (source in `launcher/`): it resolves
  `index.html` and its private `profile/` relative to its own folder, picks Chrome or Edge
  automatically, starts the reader in `--app` mode, and forwards a double-clicked book as
  `?open=`. It carries no absolute paths, so the folder works from any location on any
  Windows machine. Rebuild it with `launcher\build.cmd`.
- **pdf.js must stay a classic-script build (≤ 3.11.x)** — newer releases ship ES modules
  only, which Chromium refuses to load from `file://`.
- `profile/` is the reader's private browser profile (settings, API keys). It is gitignored —
  never commit or share it.

## License

[MIT](LICENSE) — free to use, modify and share.
