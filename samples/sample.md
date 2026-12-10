# The Markdown Garden

A short sample document to show how **Booklet** renders Markdown — with all the
usual things a readme contains.

## How it looks

Calm serif text, quiet headings and rounded code boxes. Pick Light, Sepia or
Dark in Settings — or let Booklet follow your system's light/dark setting.

## The basics

Text can be **bold**, *italic*, or ~~struck through~~. Links look like
[this one](https://example.com), and inline code like `npm install`.

Lists work too:

1. Ordered lists with numbers
2. And nested things
   - such as unordered sub-items
   - with a second bullet
3. Back to numbers

> Blockquotes render with a quiet left border — good for quoting people,
> like this line from the garden: *"Everything grows with patience."*

## Code

Python, for example:

```python
def greet(name: str) -> str:
    """Return a friendly greeting."""
    return f"Hello, {name}!"

for friend in ["Ada", "Grace", "Linus"]:
    print(greet(friend))
```

And a small JSON config:

```json
{
  "name": "booklet",
  "formats": ["pdf", "epub", "markdown"],
  "opinionated": false
}
```

## Tables

| Format | Rendered by        | Feels like       |
| ------ | ------------------ | ---------------- |
| PDF    | pdf.js             | A printed page   |
| EPUB   | epub.js            | A real book      |
| MD     | marked + highlight | A typeset readme |

---

That's the whole garden. Press <kbd>Esc</kbd> to close this book.
