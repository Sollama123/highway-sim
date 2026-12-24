# Top Frame — Website Variations

Sixteen complete landing-page builds for **Top Frame**, a free, open-source macOS menu bar app.

Every archive below is the original source **byte-for-byte unchanged** — the only change is the filename, so each ZIP now carries the name of its design. SHA-256 hashes prove the contents are untouched.

**See them all running:** open [`../top-frame-gallery.html`](../top-frame-gallery.html) — a single self-contained HTML file with all 16 variations built and embedded live, searchable and filterable.

## Variations

| # | Name | Theme | Style | Archive | Original filename | Size | SHA-256 |
|---:|---|---|---|---|---|---:|---|
| 01 | **Aurora** | dark | Cinematic · Image-led | `01-aurora.zip` | `GPT 6.3 ASTRA OUTPUT.zip` | 1.20 MB | `e8902668b1234e36…` |
| 02 | **Alabaster** | light | Technical · Blue | `02-alabaster.zip` | `build-top-frame-website (1).zip` | 0.35 MB | `da6ca7e9ad1fa9ef…` |
| 03 | **Parchment** | light | Editorial · Serif | `03-parchment.zip` | `build-top-frame-website (2).zip` | 0.44 MB | `dfceb84383e76b99…` |
| 04 | **Porcelain** | light | Technical · Minimal | `04-porcelain.zip` | `build-top-frame-website (3).zip` | 0.67 MB | `c5a0ba8b84077338…` |
| 05 | **Alpine** | adaptive | Image-led · Blue | `05-alpine.zip` | `build-top-frame-website (4).zip` | 1.67 MB | `e1a1748908e3aec9…` |
| 06 | **Field Notes** | light | Mono · Editorial | `06-field-notes.zip` | `build-top-frame-website.zip` | 7.33 MB | `e7682b3e2e64bd7e…` |
| 07 | **Broadsheet** | light | Editorial · Serif | `07-broadsheet.zip` | `develop-top-frame-website (1).zip` | 0.72 MB | `d999e447d78d2cd7…` |
| 08 | **Blueprint** | light | Technical · Blue | `08-blueprint.zip` | `develop-top-frame-website (2).zip` | 2.87 MB | `8620ce43fc6d0c32…` |
| 09 | **Cupertino** | light | Minimal · Technical | `09-cupertino.zip` | `develop-top-frame-website (3).zip` | 1.26 MB | `ba8ce0f66b7c7148…` |
| 10 | **Obsidian** | dark | Minimal · Dark | `10-obsidian.zip` | `develop-top-frame-website.zip` | 0.21 MB | `950d88d277532c55…` |
| 11 | **Console** | dark | Dense · Mono | `11-console.zip` | `top-frame-website-development (1).zip` | 2.83 MB | `2c946d09d8805e49…` |
| 12 | **Limewash** | light | Editorial · Lime | `12-limewash.zip` | `top-frame-website-development (2).zip` | 0.26 MB | `939143403127f9e0…` |
| 13 | **Cobalt** | dark | Dense · Blue | `13-cobalt.zip` | `top-frame-website-development (3).zip` | 4.34 MB | `0c271b916e4bc2cc…` |
| 14 | **Onyx** | dark | Minimal · Dense | `14-onyx.zip` | `top-frame-website-development (5).zip` | 0.12 MB | `c5f20d12dc4dc6da…` |
| 15 | **Verdigris** | light | Mono · Warm | `15-verdigris.zip` | `top-frame-website-development.zip` | 0.72 MB | `321a4b95eae6645a…` |
| 16 | **Terracotta** | light | Editorial · Warm | `16-terracotta.zip` | `useTHIS RESULT IT IS AMAZING GPT 6.3 ASTRA.zip` | 8.54 MB | `84ecfe1373e33682…` |

Theme notes: **light**, **dark**, or **adaptive** (ships its own theme switch). Style tags match the filters in the gallery.

## How the gallery was built

Each archive is a standalone React 19 + Vite 7 + Tailwind 4 project. Nothing inside the archives was edited.

```sh
# 1. extract into a scratch directory
unzip ../top-frame-variations/01-aurora.zip -d work/01-aurora

# 2. install exactly what the lockfile pins, then build
cd work/01-aurora
npm ci
npm run build          # vite build -> work/01-aurora/dist/index.html

# 3. inline what the bundle still references
#    (screenshots optimized to WebP, fonts + icons embedded as data URLs,
#     remote GitHub-hosted shots and Google Fonts fetched once and embedded,
#     SVG sprites moved in-document so <use href> keeps working)

# 4. embed all 16 payloads in one HTML document
#    -> top-frame-gallery.html (searchable gallery, live sandboxed previews)
```

Result: 16/16 builds passed, 0 build errors, 0 external network requests at runtime, and every preview works offline from a single file.

## Verify an archive

```sh
shasum -a 256 01-aurora.zip
# compare with the table above or with manifest.json
```

`manifest.json` carries the same information in machine-readable form, including the original filename for each renamed archive.
