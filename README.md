# Booklet

A small, local-first reader for PDF, EPUB and Markdown books — with **select-to-explain**:
highlight any word or phrase while reading, and an LLM explains it in the context of the passage.

Everything runs locally in an app-window browser. The only network traffic is the explanation
request you explicitly trigger.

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
| `lib/` | Vendored: epub.js, pdf.js, marked, DOMPurify, highlight.js, JSZip |
| `sample books/` | Tiny sample files for trying it out |

## Notes for future maintainers

- `Booklet.exe` is a tiny .NET launcher: it starts Chrome in `--app` mode on `index.html`
  and passes a double-clicked book path as `?open=`. The desktop shortcut points at it.
- **pdf.js must stay a classic-script build (≤ 3.11.x)** — newer releases ship ES modules
  only, which Chromium refuses to load from `file://`.
- `profile/` is the reader's private browser profile (settings, API keys). It is gitignored —
  never commit or share it.

## License

TBD
