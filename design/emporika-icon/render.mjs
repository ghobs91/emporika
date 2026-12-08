#!/usr/bin/env node
/**
 * Render the Emporika app icon drafts to PNG.
 *
 * Uses sharp/libvips (already a project dependency) rather than ImageMagick:
 * IM's internal MSVG renderer drops userSpaceOnUse gradients and mis-applies
 * clip paths, which silently produced black squares.
 *
 * The shippable set is rendered from icon-compact.svg at every size. A
 * three-tier variant (icon-master.svg) reads more refined above ~128px but
 * loses its negative space below 64px -- see png/sheet-* for the comparison --
 * so it is kept only as a large-format alternate, not as the product mark.
 *
 *   node design/emporika-icon/render.mjs
 */
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'png');

/** Authored at 1024; render at 4x then downsample, so the small sizes are honest. */
const RENDER_AT = 4096;

/**
 * Measured, not guessed: three tiers stop separating below ~64px because the
 * gaps (52-76 units at 1024) fall under one pixel. See png/master-*.png.
 */
const THREE_TIER_MIN = 64;

const sources = {
  master: 'icon-master.svg',
  compact: 'icon-compact.svg',
  maskable: 'icon-maskable.svg',
  monochrome: 'icon-monochrome.svg',
};

const sizes = [512, 384, 256, 192, 180, 152, 144, 128, 96, 72, 64, 48, 40, 32, 24, 16];

await mkdir(outDir, { recursive: true });

const rendered = {};

for (const [name, file] of Object.entries(sources)) {
  const svg = await readFile(path.join(here, file));
  const big = await sharp(svg, { density: 72 * (RENDER_AT / 1024) })
    .resize(RENDER_AT, RENDER_AT)
    .png()
    .toBuffer();

  rendered[name] = big;
  console.log(`rasterised ${name} @ ${RENDER_AT}px`);
}

// Full raster set per variant, for side-by-side comparison.
for (const [name, big] of Object.entries(rendered)) {
  for (const size of sizes) {
    await sharp(big)
      .resize(size, size, { kernel: 'lanczos3' })
      .png()
      .toFile(path.join(outDir, `${name}-${size}.png`));
  }
}

// The shippable set: the product mark, one consistent shape at every size.
for (const size of sizes) {
  await sharp(rendered.compact)
    .resize(size, size, { kernel: 'lanczos3' })
    .png()
    .toFile(path.join(outDir, `icon-${size}x${size}.png`));
}

// Large-format alternate, for store listings and marketing where it is seen big.
for (const size of [1024, 512, 256, 128]) {
  await sharp(rendered.master)
    .resize(size, size, { kernel: 'lanczos3' })
    .png()
    .toFile(path.join(outDir, `master-${size}x${size}.png`));
}

const rounded = await sharp(await readFile(path.join(here, 'icon-rounded.svg')), {
  density: 72 * (RENDER_AT / 1024),
})
  .resize(RENDER_AT, RENDER_AT)
  .png()
  .toBuffer();
const apple = await sharp(rounded).resize(180, 180, { kernel: 'lanczos3' }).png();
await apple.toFile(path.join(outDir, 'icon-apple-touch-180.png'));

/**
 * Maskable check, measured rather than assumed: find every ink pixel in the
 * rendered maskable icon and report the furthest one as a fraction of the
 * half-width. Android's safe zone is a circle of diameter 80%, i.e. radius
 * 0.8 * half-width. Above that, the launcher can crop the mark.
 */
async function checkMaskable() {
  const size = 512;
  const { data, info } = await sharp(await readFile(path.join(here, 'icon-maskable.svg')), {
    density: 72 * (size / 1024),
  })
    .resize(size, size)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const half = size / 2;
  let far = 0;
  let farAt = [0, 0];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * info.width + x) * 3;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const isGate = r > 190 && g > 190 && b > 190;
      const isTag = r > 200 && g > 140 && g < 210 && b < 130;
      if (!isGate && !isTag) continue;
      const d = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
      if (d > far) {
        far = d;
        farAt = [x, y];
      }
    }
  }

  const ok = far <= 0.8;
  console.log(
    `maskable safe-zone: furthest ink at ${far.toFixed(3)} of half-width ` +
      `(limit 0.800, pixel ${farAt.join(',')}) -> ${ok ? 'PASS' : 'FAIL'}`,
  );
  if (!ok) process.exitCode = 1;
}

console.log(
  `wrote ${sizes.length} product sizes (compact), 4 master alternates, ` +
    `apple-touch to ${path.relative(process.cwd(), outDir)}; three-tier sweep floor ${THREE_TIER_MIN}px`,
);
await checkMaskable();
