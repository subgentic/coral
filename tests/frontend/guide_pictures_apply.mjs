// Puts the pictures guide_pictures_browser.test.js took into the Getting started guide (task #24517): each of the guide's pictures becomes a pair, the dark
// one marked #gh-dark-mode-only and the light one #gh-light-mode-only (GitHub's convention; theme_pictures.css shows the one for the theme). The alt text stays.
// Run it again after a new capture: a pair already in the guide is replaced in place.
//   CORAL_GUIDE_CAPTURE=<dir> node tests/frontend/run_cdp_suites.mjs --only guide_pictures_browser   (writes <dir>/<n>-dark.webp, <n>-light.webp)
//   node tests/frontend/guide_pictures_apply.mjs <dir>
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const dir = process.argv[2];
if (!dir) { console.error('usage: node tests/frontend/guide_pictures_apply.mjs <capture dir>'); process.exit(2); }
const file = new URL('../../coral-go/pkg/frontend/static/guide/getting-started.md', import.meta.url);
const md = readFileSync(file, 'utf8');
const uri = (n, theme) => {
    const p = `${dir}/${n}-${theme}.webp`;
    if (!existsSync(p)) throw new Error(`missing ${p}`);
    return `data:image/webp;base64,${readFileSync(p).toString('base64')}#gh-${theme}-mode-only`;
};
// One picture, or a pair already put in (two images on consecutive lines with the same alt text).
const PICTURE = /!\[([^\]]*)\]\(data:image\/[^)#]*(?:#gh-dark-mode-only)?\)(?:\n!\[\1\]\(data:image\/[^)#]*#gh-light-mode-only\))?/g;
let n = 0;
const out = md.replace(PICTURE, (_, alt) => { n++; return `![${alt}](${uri(n, 'dark')})\n![${alt}](${uri(n, 'light')})`; });
if (n !== 9) throw new Error(`expected the guide's 9 pictures, found ${n}`);
writeFileSync(file, out);
console.log(`guide_pictures_apply: ${n} pairs, ${md.length} -> ${out.length} bytes`);
