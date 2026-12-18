package frontend

import (
	"io/fs"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

// pageModules is a hand list (task #27550): a module a listed module awaits as it is evaluated runs on that page's first visit too, so the page must list it.
// One left out has no label: it stays a file of its own and is fetched one round trip after the module that asks for it.
// notOnFirstVisit are awaits at module scope that a page's first visit does not reach, each with its condition.
var notOnFirstVisit = map[string]string{
	"automations_cloud.js": "automations.js awaits it only when isCloud(): a page served through a Hub",
}

func TestPageModulesListEveryLazyModuleTheirModulesAwait(t *testing.T) {
	b, static := realBundle(t)
	startup := map[string]bool{"app.js": true}
	for _, m := range b.Modules {
		startup[m] = true
	}
	isLazy := map[string]bool{}
	for _, m := range lazyModules(static, startup) {
		isLazy[m] = true
	}
	checked := 0
	for _, pg := range pageModules {
		listed := map[string]bool{}
		for _, m := range pg.modules {
			listed[m] = true
		}
		if entry := pageEntries[pg.page]; entry != "" && !listed[entry] {
			t.Errorf("the %s page does not list its entry %s", pg.page, entry)
		}
		for _, m := range pg.modules {
			if !isLazy[m] {
				if !startup[m] {
					t.Errorf("the %s page lists %s, which is not a module of the tree (renamed or removed?)", pg.page, m)
				}
				continue
			}
			src, err := fs.ReadFile(static, m)
			if err != nil {
				t.Fatalf("read %s: %v", m, err)
			}
			for _, d := range awaitedModules(string(src)) {
				checked++
				if isLazy[d] && !listed[d] && notOnFirstVisit[d] == "" {
					t.Errorf("the %s page lists %s, which awaits %s as it is evaluated, but not %s: add it to that page in bundle_pages.go", pg.page, m, d, d)
				}
			}
		}
	}
	if checked < 50 {
		t.Fatalf("only %d awaits read across the page lists: the scan proves little", checked)
	}
}

// The cover TestInboxPreload* gave before the split (task #26702, restored on the page map by task #27550): a cold Inbox open asks for the modules it imports
// from a .then or a call (inboxColdModules) and their module-scope stylesheets as inbox_sidebar.js is asked for, not one request after the module that needs them.
func TestInboxEntryHintsItsColdModules(t *testing.T) {
	b, static := realBundle(t)
	p := splitOf(t, b, static)
	hints := pagePreloads(static, p)["inbox_sidebar.js"]
	if len(hints) == 0 {
		t.Fatal("inbox_sidebar.js has no hints")
	}
	holder := p.fileOf("inbox_sidebar.js")
	hinted := 0
	for _, m := range inboxColdModules {
		if !strings.HasSuffix(m, ".js") || strings.ContainsAny(m, "/ ") {
			t.Errorf("a cold module is a file name: %q", m)
			continue
		}
		if p.label[m] == nil {
			if !slices.Contains(b.Modules, m) {
				t.Errorf("cold module %s is neither a lazy module of a page nor in app.js (renamed or removed?)", m)
			}
			continue // in app.js: nothing to ask for
		}
		if f := p.fileOf(m); f != holder {
			hinted++
			if !slices.Contains(hints, "./"+f) {
				t.Errorf("cold module %s (in %s) is not hinted with inbox_sidebar.js: %v", m, f, hints)
			}
		}
	}
	if hinted == 0 {
		t.Log("every lazy cold module shares inbox_sidebar.js's file")
	}
	for _, h := range hints {
		if !strings.HasPrefix(h, "./") || h == "./"+holder {
			t.Errorf("hint %q: a hint is another file, by its URL from the static folder", h)
		}
	}
	js := string(preloadPrelude(hints))
	if !strings.Contains(js, "modulepreload") || strings.Contains(js, "import(") || strings.Count(js, "\n") != 1 {
		t.Errorf("the hints fetch without running, on one line: %.200s", js)
	}
}

// The scan itself, on a small tree: the entry's module-scope awaits and stylesheets, a cold module that nothing awaits, and its stylesheet; a startup module
// (no label) and a module in the entry's own file are not asked for; a stylesheet in a function or a comment is not one the module waits for.
func TestPagePreloadsScanColdModulesAndStyles(t *testing.T) {
	cold := inboxColdModules[0]
	tree := fstest.MapFS{
		"inbox_sidebar.js": {Data: []byte("await loadStyles('main.css');\nconst first = await importOnce('./first.js');\nconst f = async () => {\n    await loadStyles('dialog.css');\n};\n// await loadStyles('comment.css');\n")},
		"first.js":         {Data: []byte("const [a, b] = await Promise.all([importOnce('./same.js'), loadStyles('first.css')]);\n")},
		"same.js":          {Data: []byte("export const x = 1;\n")},
		cold:               {Data: []byte("await loadStyles('cold.css');\n")},
	}
	p := partition{
		label:  map[string][]string{"inbox_sidebar.js": {"inbox"}, "first.js": {"inbox"}, "same.js": {"inbox"}, cold: {"inbox", "team"}},
		groups: []LazyGroup{{Main: "lazy-inbox.js", Members: []string{"inbox_sidebar.js", "same.js"}}},
	}
	got := strings.Join(pagePreloads(tree, p)["inbox_sidebar.js"], ",")
	want := []string{"./" + cold, "./css/cold.css", "./css/first.css", "./css/main.css", "./first.js"}
	slices.Sort(want)
	if got != strings.Join(want, ",") {
		t.Fatalf("hints: %s, want %s", got, want)
	}
}
