# Emporika app icon — "the arcade"

Drafts. Nothing here is wired into the app yet; `public/*icon*` is untouched.

Open `preview.html` in a browser, or look at `png/sheet-sizes.png` and `png/sheet-zoom.png`.

## The idea

Many shops, one focus. The mark is an aisle — two nested U-shaped gates receding to a single
amber price tag — rather than the current bag/cart/magnifier, which reads as "coupon app" and
disappears into a sea of blue shopping icons.

The story matters: Emporika's actual differentiator is that N retailers collapse into one ranked
list (entity resolution + `search/ranker.ts`), not that it sells things. Convergence is the product,
so convergence is the mark.

## Geometry

Authored at `viewBox="0 0 1024 1024"`, full bleed, no baked corner radius on the master.

| Element | Value |
|---|---|
| Field | `#1E40AF` → `#123573`, vertical linear gradient |
| Outer gate | `M150 800 V222 H874 V800`, stroke 88, `#FFFFFF` |
| Inner gate | `M342 800 V414 H682 V800`, stroke 88, `#BFDBFE` |
| Tag | 156 × 106 at (512, 612), rotated −18°, `#FBBF24` |
| Corners | `stroke-linejoin="round"`, `stroke-linecap="butt"` (legs stand on y=800) |

Two invariants that make it survive small sizes:

1. **gap ≥ stroke.** The 104-unit gap between gates exceeds the 88-unit stroke, so the negative
   space still separates at 16 px (88/1024 × 16 ≈ 1.4 px per stroke, 1.6 px per gap).
2. **one idea per shape.** Nesting a third gate puts the gaps at 52–64 units, under a pixel at
   16 px, and it turns into a striped smear — verified, not assumed.

## Files

| File | Purpose |
|---|---|
| `icon-compact.svg` | **the product mark** — used for every shipped size |
| `icon-rounded.svg` | same mark, `rx=224`, for apple-touch / legacy slots |
| `icon-maskable.svg` | same mark at 0.75 scale; ink stays inside the 80% safe circle |
| `icon-monochrome.svg` | single-colour silhouette for `safari-pinned-tab.svg` |
| `icon-master.svg` | three-tier alternate, 128 px and up only (store listings, marketing) |
| `render.mjs` | rasterises everything, and measures the maskable safe zone |
| `sheet.mjs` | builds `png/sheet-sizes.png` and `png/sheet-zoom.png` |
| `preview.html` | in-context review: tab, iOS row, Android crops, size ladder |

## Regenerate

```bash
node design/emporika-icon/render.mjs   # PNGs + safe-zone check
node design/emporika-icon/sheet.mjs    # contact sheets
```

`render.mjs` reads each SVG through sharp/libvips. **Do not use ImageMagick** for this: its
internal MSVG renderer silently drops `userSpaceOnUse` gradients and mis-applies `clipPath`,
which produced a black square with one stray tag in the corner.

The maskable check is measured, not asserted — it locates the furthest ink pixel and reports it
as a fraction of the half-width against the 0.800 limit. Current output:

```
maskable safe-zone: furthest ink at 0.743 of half-width (limit 0.800, pixel 106,138) -> PASS
```

## Verified

Observed, by rendering and reading the pixels back:

- 16 / 24 / 32 / 40 / 48 / 64 / 72 / 96 / 128 / 180 / 192 / 256 all produce a legible mark;
  16 px still shows two frames and a distinct amber blob.
- On light (`#f4f5f7`) and dark (`#1b1b1e`) backgrounds.
- Maskable survives both a circular and a squircle crop of the central 80%.
- Monochrome holds at 16 px (tab-size test).
- The three-tier alternate was measured against the compact mark at 96 / 192 / 256 and loses
  at every size on legibility, which is why it is not the product mark.

**Not done:** nothing has been installed into `public/`, `app/layout.tsx`, or `public/manifest.json`.
No `favicon.ico` was generated (sharp cannot write multi-resolution ICO).

## Promoting it, when you want to

1. Copy `icon-compact.svg` → `public/icon.svg`; `icon-maskable.svg` → a new
   `public/icon-maskable.svg`; `png/icon-*` → the matching `public/icon-NxN.png` names.
2. Regenerate `public/favicon.ico` from `png/icon-16x16.png` + `icon-32x32.png` + `icon-48x48.png`
   with an ICO-capable tool.
3. `app/layout.tsx:37-40` — set `themeColor` to `#1E40AF` / `#123573` so the status bar matches
   the field; the current `#3b82f6` / `#1e40af` pair will sit on a visibly different blue.
4. `public/manifest.json:13` — `theme_color` `#3b82f6` → `#1E40AF`, and `background_color`
   `#ffffff` → `#123573`.
5. Replace the `ShoppingBag` glyph at `components/EmporikaApp.tsx:432` and `components/Sidebar.tsx:88`
   with the mark, or the header and the installed icon stay two different brands.

### Side finding, unrelated to the art

`public/manifest.json` currently starts with an HTML document (`<html><head>…<link rel="apple-touch-icon">`)
wrapped around the JSON body, so the file is not valid JSON. Browsers requiring a parseable manifest
will refuse to install the PWA. Worth fixing before anyone ships new icons.
