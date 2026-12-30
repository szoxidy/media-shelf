# Upstream `foliate-js`

- **Repository**: https://github.com/johnfactotum/foliate-js
- **Pinned Commit**: `78914aef4466eb960965702401634c2cb348e9b1` (2026-05-01)
- **License**: MIT (see `./LICENSE`)

## Vendored Files

Only the EPUB / MOBI / KF8 reading modules and their minimal decompression helpers are vendored:

- `view.js`, `paginator.js`, `fixed-layout.js`
- `epub.js`, `epubcfi.js`, `mobi.js`
- `progress.js`, `overlayer.js`, `text-walker.js`
- `vendor/zip.js`, `vendor/fflate.js`

Unused formats and features (`pdf.js`, `vendor/pdfjs/`, `fb2.js`, `comic-book.js`, `search.js`, `tts.js`, `opds.js`, `dict.js`, `quote-image.js`, `ui/`) are intentionally omitted.

## Minimal Local Patches

1. **`view.js`**: Removed dynamic imports of omitted modules (`comic-book.js`, `fb2.js`, `pdf.js`, `search.js`, `tts.js`), forwarded optional `{ sha1 }` to `EPUB`, rejected out-of-bounds resolved indices (`index < 0`) in `init()`, and guarded `customElements.define`.
2. **`paginator.js`**:
   - Guarded `customElements.define` and fixed `destroy()` cleanup (`#observer.disconnect()`, optional chaining on `#view`/`sections`).
   - Removed built-in touch drag listeners so `media-shelf`'s unified touch/tap handler owns gestures without double page turns.
   - Allowed explicit `max-column-count` in portrait orientation (`--_max-column-count-portrait: var(--_max-column-count)`).
   - Enabled root `window` scrolling for horizontal `flow="scrolled"` chapters (with width-only `ResizeObserver` guard) and exposed `syncLocation()` to flush visible scrolled anchors on demand before flow transitions.
3. **`fixed-layout.js`**: Guarded `customElements.define` and fixed `destroy()` observer disconnect.
4. **`epubcfi.js`**: Clamped text-node offsets in `toRange()` to prevent `IndexSizeError` when text spacing/punctuation formatting toggles or legacy CFIs differ slightly in length.
5. **`mobi.js`**:
   - Added Node-safe `unescapeHTML` fallback.
   - Added lightweight `MOBI.prototype.openMetadata(file)` (header/EXTH/cover only, without decompressing all text records).
   - Rejected DRM-encrypted (`palmdoc.encryption !== 0`) files with a clear error.
   - Dispatched `transformTarget` `data` events on `MOBI6` and `KF8` section HTML so EPUB, MOBI6, and KF8 share the same DOM sanitization and `script-src 'none'` CSP pipeline before `blob:` URL creation.
