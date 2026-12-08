#!/usr/bin/env node
/**
 * Build labelled contact sheets from the rendered PNGs.
 *
 * Icons are placed at TRUE native size and baseline-aligned — no rescaling, so
 * the sheet shows what a launcher or a browser tab actually gets. A second
 * strip shows 16/24/32 pixel-doubled with nearest-neighbour, because those
 * cannot be judged at native size without a 1x display.
 *
 *   node design/emporika-icon/sheet.mjs
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const png = (f) => path.join(here, 'png', f);

const LABEL_H = 26;
const GAP = 26;
const PAD = 22;
const LIGHT = '#f4f5f7';
const DARK = '#1b1b1e';

/**
 * @param {{file: string, note?: string}[]} items
 * @returns {Promise<Buffer>}
 */
async function buildRow(items, bg) {
  // Never trust the filename: place by the raster's real dimensions.
  const loaded = await Promise.all(
    items.map(async (item) => {
      const input = await sharp(png(item.file)).png().toBuffer();
      const meta = await sharp(input).metadata();
      return { ...item, input, w: meta.width, h: meta.height };
    }),
  );

  const width = PAD * 2 + loaded.reduce((w, i) => w + i.w + GAP, 0) - GAP;
  const tallest = Math.max(...loaded.map((i) => i.h));
  const height = PAD * 2 + tallest + LABEL_H;

  const layers = [];
  let x = PAD;
  for (const item of loaded) {
    layers.push({ input: item.input, top: PAD + (tallest - item.h), left: x });
    const labelW = Math.min(item.w + GAP, width - x);
    layers.push({
      input: Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${labelW}" height="${LABEL_H}">
           <text x="0" y="14" font-family="Helvetica, Arial, sans-serif" font-size="11"
                 fill="${bg === DARK ? '#b9b9c0' : '#5c5c66'}">${item.note ?? String(item.w)}</text>
         </svg>`,
      ),
      top: PAD + tallest + 6,
      left: x,
    });
    x += item.w + GAP;
  }

  return sharp({ create: { width, height, channels: 4, background: bg } })
    .composite(layers)
    .png()
    .toBuffer();
}

const at = (s) => ({ file: `icon-${s}x${s}.png` });

const rows = [
  await buildRow([16, 24, 32, 40, 48, 64, 72, 96].map(at), LIGHT),
  await buildRow([128, 180, 192, 256].map(at), LIGHT),
  await buildRow([16, 24, 32, 48, 64, 128].map(at), DARK),
  await buildRow(
    [
      { file: 'maskable-128.png', note: 'maskable' },
      { file: 'icon-apple-touch-180.png', note: 'apple-touch 180' },
      { file: 'monochrome-16.png', note: 'mono' },
      { file: 'monochrome-32.png', note: 'mono' },
      { file: 'monochrome-96.png', note: 'mono' },
    ],
    LIGHT,
  ),
];

const metas = await Promise.all(rows.map((b) => sharp(b).metadata()));
const sheetW = Math.max(...metas.map((m) => m.width));
const sheetH = metas.reduce((h, m) => h + m.height, 0);

const composite = [];
let top = 0;
for (const [i, buf] of rows.entries()) {
  composite.push({ input: buf, top, left: 0 });
  top += metas[i].height;
}

await sharp({ create: { width: sheetW, height: sheetH, channels: 4, background: LIGHT } })
  .composite(composite)
  .png()
  .toFile(png('sheet-sizes.png'));

// Pixel-doubled strip — the only honest way to judge 16/24/32 on a big sheet.
const ZOOM = 6;
const zoomItems = [16, 24, 32].map((s) => ({ s }));
const zoomBufs = await Promise.all(
  zoomItems.map((i) => sharp(png(`icon-${i.s}x${i.s}.png`)).resize(i.s * ZOOM, i.s * ZOOM, { kernel: 'nearest' }).png().toBuffer()),
);
const zoomW = PAD * 2 + zoomItems.reduce((w, i) => w + i.s * ZOOM + GAP, 0) - GAP;
const zoomH = PAD * 2 + 32 * ZOOM + LABEL_H;
const zoomLayers = [];
let zx = PAD;
for (const [i, buf] of zoomBufs.entries()) {
  const dim = zoomItems[i].s * ZOOM;
  zoomLayers.push({ input: buf, top: PAD + (32 * ZOOM - dim), left: zx });
  zoomLayers.push({
    input: Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.min(dim + GAP, zoomW - zx)}" height="${LABEL_H}">
         <text x="0" y="14" font-family="Helvetica, Arial, sans-serif" font-size="11" fill="#5c5c66">${zoomItems[i].s}px, ${ZOOM}x</text>
       </svg>`,
    ),
    top: PAD + 32 * ZOOM + 6,
    left: zx,
  });
  zx += dim + GAP;
}
await sharp({ create: { width: zoomW, height: zoomH, channels: 4, background: LIGHT } })
  .composite(zoomLayers)
  .png()
  .toFile(png('sheet-zoom.png'));

console.log('wrote png/sheet-sizes.png and png/sheet-zoom.png');
