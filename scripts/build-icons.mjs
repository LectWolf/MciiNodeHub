import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { chromium } from 'playwright';

const root = resolve('.');
const svgPath = join(root, 'ui', 'assets', 'mcii-logo-mark.svg');
const svg = await readFile(svgPath, 'utf8');

function findBrowserExecutable() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const pwRoot = join(localAppData, 'ms-playwright');
  if (existsSync(pwRoot)) {
    for (const dir of readdirSync(pwRoot)) {
      if (dir.startsWith('chromium_headless_shell-')) {
        const candidate = join(pwRoot, dir, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
        if (existsSync(candidate)) return { executablePath: candidate };
      }
      if (dir.startsWith('chromium-')) {
        const candidate = join(pwRoot, dir, 'chrome-win64', 'chrome.exe');
        if (existsSync(candidate)) return { executablePath: candidate };
      }
    }
  }
  return { channel: 'msedge' };
}

function packIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);

  let offset = 6 + frames.length * 16;
  const entries = [];
  for (const { size, png } of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size === 256 ? 0 : size, 0);
    entry.writeUInt8(size === 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...frames.map(f => f.png)]);
}

const sizes = [16, 24, 32, 48, 64, 128, 256, 512];
const browser = await chromium.launch(findBrowserExecutable());
const pngBySize = new Map();

try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const size of sizes) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<!doctype html><html><body style="margin:0;width:${size}px;height:${size}px;overflow:hidden;background:transparent;">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
    const buffer = await page.screenshot({ type: 'png', omitBackground: true });
    pngBySize.set(size, buffer);
  }
} finally {
  await browser.close();
}

const icoFrames = [16, 24, 32, 48, 64, 256].map(size => ({ size, png: pngBySize.get(size) }));
const icoBuffer = packIco(icoFrames);

const outputs = [
  [join(root, 'ui', 'favicon.ico'), icoBuffer],
  [join(root, 'src-tauri', 'icons', 'icon.ico'), icoBuffer],
  [join(root, 'src-tauri', 'icons', '32x32.png'), pngBySize.get(32)],
  [join(root, 'src-tauri', 'icons', '128x128.png'), pngBySize.get(128)],
  [join(root, 'src-tauri', 'icons', '128x128@2x.png'), pngBySize.get(256)],
  [join(root, 'src-tauri', 'icons', 'icon.png'), pngBySize.get(512)]
];

for (const [target, data] of outputs) {
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, data);
  console.log('wrote', target, data.length, 'bytes');
}
