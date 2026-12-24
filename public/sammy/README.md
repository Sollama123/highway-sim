# Top Frame — Website Variations

Sixteen independently designed landing pages for **Top Frame**, a free, open-source macOS menu bar app — plus a single-file showcase that runs all of them.

## The showcase

**[`top-frame-gallery.html`](top-frame-gallery.html)** — open it in any browser, offline. It is one self-contained ~18 MB HTML file containing:

- all **16 variations**, built from source with `npm ci && npm run build` and embedded as live, sandboxed previews;
- a **searchable, filterable gallery** (search by name, style, headline or file; filter by theme and style tags);
- a full-screen viewer with desktop / tablet / mobile viewports, reload, open-in-new-tab and download;
- a naming ledger mapping every variation to its original and renamed ZIP.

Every asset is inlined: screenshots (optimized to WebP), fonts, icons and SVG sprites. The gallery makes **zero external network requests** and works from `file://`.

## The sources

[`top-frame-variations/`](top-frame-variations/) holds the 16 original archives, **byte-for-byte unchanged** and renamed to match their design names:

| # | Name | Archive |
|---:|---|---|
| 01 | Aurora | `01-aurora.zip` |
| 02 | Alabaster | `02-alabaster.zip` |
| 03 | Parchment | `03-parchment.zip` |
| 04 | Porcelain | `04-porcelain.zip` |
| 05 | Alpine | `05-alpine.zip` |
| 06 | Field Notes | `06-field-notes.zip` |
| 07 | Broadsheet | `07-broadsheet.zip` |
| 08 | Blueprint | `08-blueprint.zip` |
| 09 | Cupertino | `09-cupertino.zip` |
| 10 | Obsidian | `10-obsidian.zip` |
| 11 | Console | `11-console.zip` |
| 12 | Limewash | `12-limewash.zip` |
| 13 | Cobalt | `13-cobalt.zip` |
| 14 | Onyx | `14-onyx.zip` |
| 15 | Verdigris | `15-verdigris.zip` |
| 16 | Terracotta | `16-terracotta.zip` |

The original → renamed mapping and SHA-256 hashes live in [`top-frame-variations/README.md`](top-frame-variations/README.md) and [`top-frame-variations/manifest.json`](top-frame-variations/manifest.json).

## Build

Each archive is a standalone React 19 + Vite 7 + Tailwind 4 project:

```sh
unzip top-frame-variations/01-aurora.zip -d work/01-aurora
cd work/01-aurora
npm ci
npm run build      # → dist/index.html
```

The showcase payloads were produced from those builds with their remaining assets (images, fonts, sprites, remote screenshots) inlined. No files inside the archives were edited.
