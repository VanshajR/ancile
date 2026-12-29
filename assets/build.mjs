// Writes the logo files. Needs sharp: npm install --no-save sharp, then node assets/build.mjs
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const sharp = createRequire(process.env.SHARP_FROM ?? import.meta.url)('sharp');
const here = new URL('./', import.meta.url);
const at = (n) => new URL(n, here);
const INK = '#1b1518', BRONZE = '#e0a458';
// The ancile: a shield with a round notch in each side.
const shield = 'M0-400C120-368 226-330 292-270C312-190 312-120 296-62A66 66 0 1 0 296 62C300 190 190 320 0 410C-190 320-300 190-296 62A66 66 0 1 0-296-62C-312-120-312-190-292-270C-226-330-120-368 0-400Z';
// A raised spine with a round boss, cut out of the metal.
const spine = 'M0-300L26-104A107 107 0 0 1 26 104L0 300L-26 104A107 107 0 0 1-26-104Z';
const mark = (metal, cut) => `<path d="${shield}" fill="${metal}"/><path d="${spine}" fill="${cut}"/><circle r="62" fill="${metal}"/>`;
const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>\n`;
const icon = svg(1024, 1024, `<rect width="1024" height="1024" fill="${INK}"/><g transform="translate(512 512)">${mark(BRONZE, INK)}</g>`);
const plain = svg(512, 768, `<g transform="translate(256 384) scale(.8)"><path fill-rule="evenodd" fill="${BRONZE}" d="${shield}${spine}"/><circle r="62" fill="${BRONZE}"/></g>`);
// Eleven copies and the real one: the legend, as a row of twelve.
const row = Array.from({ length: 12 }, (_, i) => {
  const real = i === 7;
  return `<g transform="translate(${80 + i * 109.1} 240) scale(.155)">${mark(real ? BRONZE : '#4a3a35', INK)}</g>`;
}).join('');
const banner = svg(1360, 480, `<rect width="1360" height="480" fill="${INK}"/>${row}`);
for (const [n, s] of [['icon', icon], ['mark', plain], ['banner', banner]]) writeFileSync(at(n + '.svg'), s);
const png = (s, n, w) => sharp(Buffer.from(s)).resize(w).png().toFile(at(n).pathname.replace(/^\/([A-Z]:)/i, '$1'));
await png(icon, 'icon-1024.png', 1024);
await png(plain, 'mark.png', 512);
await png(banner, 'banner-1360x480.png', 1360);
