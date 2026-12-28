// Generates the Rinse app icons (PNG + ICO) from src-tauri/icons/icon.svg.
// Usage: pnpm icons
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "src-tauri", "icons");
const source = readFileSync(join(outDir, "icon.svg"), "utf8");

function render(size) {
  const resvg = new Resvg(source, { fitTo: { mode: "width", value: size } });
  return resvg.render().asPng();
}

function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const { size, png } of images) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e[2] = 0;
    e[3] = 0;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += png.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

const png32 = render(32);
const png128 = render(128);
const png256 = render(256);
writeFileSync(join(outDir, "32x32.png"), png32);
writeFileSync(join(outDir, "128x128.png"), png128);
writeFileSync(join(outDir, "128x128@2x.png"), png256);
writeFileSync(join(outDir, "icon.png"), png256);

const icoSizes = [16, 24, 32, 48, 64, 128, 256];
writeFileSync(
  join(outDir, "icon.ico"),
  encodeIco(icoSizes.map((size) => ({ size, png: render(size) }))),
);

console.log(`Icons generated from icon.svg in ${outDir}`);
