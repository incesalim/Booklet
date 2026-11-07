# The Markdown Garden

A short sample document to show how **Booklet** renders Markdown — with all the
usual things a readme contains.

## Why it looks familiar

The styling follows the pages you see on GitHub: calm typography, `#1a73e8`-ish
links, and rounded code boxes. Dark mode follows your Windows setting
automatically, just like the browser does.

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

| Format | Rendered by        | Feels like      |
| ------ | ------------------ | --------------- |
| PDF    | Chrome's viewer    | Exactly Chrome  |
| EPUB   | epub.js            | A real book     |
| MD     | marked + highlight | A GitHub readme |

---

That's the whole garden. Press <kbd>Esc</kbd> to close this book.
