// Which file serves a lazy module (task #27434). The bundled app.js names a merged file for most of them (globalThis.__coralGroups):
// that file is what a page requests, so it is what a suite holds, fails or counts. A module it does not name is served as its own file.
// A merged file in the page's requests says nothing about one of its modules: ask ran() whether the module itself has run.
const BASE = require('../test_base').BASE;

let groups;
async function bundleGroups() {
    if (!groups) {
        const page = await (await fetch(BASE + '/')).text();
        const app = page.match(/src="([^"]*\/app\.js)"/);
        if (!app) throw new Error('no app.js in the page at ' + BASE);
        const js = await (await fetch(new URL(app[1], BASE + '/'))).text();
        const byFile = JSON.parse(js.match(/globalThis\.__coralGroups=Object\.fromEntries\(Object\.entries\((\{[^}]*\})\)/)?.[1] || '{}');
        groups = Object.fromEntries(Object.entries(byFile).flatMap(([f, m]) => m.split(' ').map(n => [`./${n}.js`, `./${f}.js`])));
    }
    return groups;
}

/** The file name that serves `name` ('modals.js'): its merged file, else itself. */
async function servingFile(name) {
    const file = (await bundleGroups())['./' + name];
    return file ? file.slice(2) : name;
}

/** servingFile() for many names: resolves to a function of the name, for code that cannot wait (an event handler, a list). */
async function servingNames() {
    const map = await bundleGroups();
    return name => (map['./' + name] || './' + name).slice(2);
}

/** An expression for ev(): whether the module has been loaded and run in the page. */
const ranJs = name => `import((window.__coralStatic || '/static/') + 'import_once.js').then(m => !!m.loadedModule('./${name}'))`;

/** A script for Page.addScriptToEvaluateOnNewDocument: the page asks for these modules by their own URL (a stub of the merged file), so a
 *  suite can hold one module back without holding the others that share its file. */
const alone = (...names) => `{ let g; Object.defineProperty(window, '__coralGroups', { configurable: true, get: () => g, set: v => { for (const n of ${JSON.stringify(names)}) delete v['./' + n]; g = v; } }); }`;

module.exports = { bundleGroups, servingFile, servingNames, ranJs, alone };
