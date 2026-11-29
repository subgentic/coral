// A row's ⋯ menu stops above a phone's fixed bottom tab bar (task #22472, L9; static/menu_above_bar.js): an item under the bar cannot be tapped, so a menu that would reach it opens above its button instead. jsdom with stubbed geometry: node menu_fit_tab_bar.test.mjs.
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../coral-go/pkg/frontend/static');
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:8420/' });
for (const k of ['window', 'document']) Object.defineProperty(globalThis, k, { value: dom.window[k === 'window' ? 'window' : k], configurable: true });
globalThis.innerHeight = 844; globalThis.innerWidth = 390;
const { aboveTabBar } = await import(pathToFileURL(path.join(dir, 'menu_above_bar.js')).href);
const rect = (top, height, left = 100, width = 180) => () => ({ top, bottom: top + height, height, left, right: left + width, width });
const box = (el, top, height) => { el.getBoundingClientRect = rect(top, height); return el; };
const make = ({ bar }) => {
    document.body.replaceChildren();
    const wrap = document.createElement('div'), toggle = box(document.createElement('button'), 600, 28), menu = box(document.createElement('div'), 632, 150);
    wrap.append(toggle, menu); document.body.append(wrap);
    if (bar) { const b = box(document.createElement('nav'), 772, 56); b.className = 'mobile-tab-bar'; b.getClientRects = () => [1]; document.body.append(b); }
    return { toggle, menu };
};
{ const { toggle, menu } = make({ bar: true }); aboveTabBar(menu, toggle); assert.equal(menu.style.bottom, 'calc(100% + 4px)', 'a menu that would run under the tab bar opens above its button'); }
{ const { toggle, menu } = make({ bar: false }); aboveTabBar(menu, toggle); assert.equal(menu.style.bottom, '', 'with no tab bar the same menu stays below (it fits the screen)'); }
{ const { toggle, menu } = make({ bar: true }); menu.style.position='fixed'; aboveTabBar(menu,toggle); assert.equal(menu.style.top,'446px','lifted menu opens above its viewport toggle'); assert.equal(menu.style.bottom,'auto'); assert.equal(menu.style.maxHeight,'756px'); }
{ const { toggle, menu } = make({ bar: true }); document.querySelector('nav').className='phone-nav'; menu.style.position='fixed'; aboveTabBar(menu,toggle); assert.equal(menu.style.top,'446px','current phone navigation is reserved too'); }
{ const { toggle, menu } = make({ bar: true }); document.querySelector('nav').getBoundingClientRect=rect(0,0); aboveTabBar(menu,toggle); assert.equal(menu.style.bottom,'','hidden navigation reserves no space'); }
console.log('PASS menu fit: a phone menu stops above the tab bar');
