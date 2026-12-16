package frontend

import (
	"strings"
	"testing"
	"testing/fstest"
)

func TestInboxPreloadsOnlyEagerDependencies(t *testing.T) {
	tree := fstest.MapFS{
		"inbox_sidebar.js": {Data: []byte("const first = await importOnce('./first.js');\nconst later = await importOnce('./second.js');\nconst openPage = async () => await importOnce('./page.js');\n")},
		"first.js":         {Data: []byte("const x = await importOnce('./shared.js');\nconst y = await importOnce('./startup.js');\n")},
		"second.js":        {Data: []byte("const x = await importOnce('./shared.js');\nconst cycle = await importOnce('./inbox_sidebar.js');\n")},
		"shared.js":        {Data: []byte("export const ready = true;")},
	}
	got := strings.Join(inboxPreloads(tree, map[string]bool{"startup.js": true}), ",")
	if got != "./first.js,./second.js,./shared.js" {
		t.Fatalf("eager closure: %s", got)
	}
	js := string(inboxPreloadPrelude(inboxPreloads(tree, nil)))
	if !strings.Contains(js, "modulepreload") || !strings.Contains(js, "import.meta.url") || strings.Contains(js, "import(") {
		t.Fatalf("hints must fetch without evaluation: %s", js)
	}
	if string(withInboxPreloads("other.js", []byte("unchanged"), []string{"./first.js"})) != "unchanged" {
		t.Fatal("other pages must be untouched")
	}
}

func TestInboxPreloadMapOffset(t *testing.T) {
	got, err := inboxPreloadSourceMap("inbox_sidebar.js", []byte(`{"version":3,"mappings":"AAAA","sources":["inbox_sidebar.js"]}`), []string{"./first.js"})
	if err != nil || !strings.Contains(string(got), `"mappings":";AAAA"`) {
		t.Fatalf("banner mapping: %s %v", got, err)
	}
}

// Task #26702: a cold Inbox open fetched 48 stylesheets and 17 more modules one request after the module that asks for them. Hints start them with the first wave.
func TestInboxPreloadsStylesAndColdModules(t *testing.T) {
	groups := LazyGroups // the real Inbox group would map menu_button.js into inbox_sidebar.js; this test is about the scan of a tree with no groups
	LazyGroups = nil
	defer func() { LazyGroups = groups }()
	tree := fstest.MapFS{
		"inbox_sidebar.js": {Data: []byte("await loadStyles('main.css');\nconst first = await importOnce('./first.js');\nconst f = () => {\n    await loadStyles('dialog.css');\n};\n// await loadStyles('comment.css');\n")},
		"first.js":         {Data: []byte("const [a, b] = await Promise.all([importOnce('./x.js'), loadStyles('first.css')]);\n")},
		"menu_button.js":   {Data: []byte("await loadStyles('menu.css');\n")},
		"live_links.js":    {Data: []byte("export const x = 1;\n")},
	}
	got := strings.Join(inboxPreloads(tree, map[string]bool{"live_links.js": true}), ",")
	if got != "./css/first.css,./css/main.css,./css/menu.css,./first.js,./menu_button.js" {
		t.Fatalf("styles and cold modules: %s", got)
	}
	js := string(inboxPreloadPrelude([]string{"./first.js", "./css/main.css"}))
	if !strings.Contains(js, "l.rel='preload';l.as='style'") || !strings.Contains(js, "modulepreload") || strings.Count(js, "\n") != 1 {
		t.Fatalf("a style hint is a preload of a style, on one line (the source map offset): %s", js)
	}
	for _, name := range inboxColdModules {
		if !strings.HasSuffix(name, ".js") || strings.ContainsAny(name, "/ ") {
			t.Fatalf("a cold module is a file name: %q", name)
		}
	}
}

// Task #27143: the Artifacts page (the Inbox folder and a team's tab) fetched its module-scope awaits one round trip after another, 12 files in a row and 2.8 s of
// a 7.3 s first open at 80 ms latency. Its own built file now starts them all at once.
func TestArtifactsPageHintsItsAwaitGraph(t *testing.T) {
	b, _ := realBundle(t)
	js := string(b.Files["team_artifacts_page.js"])
	first, _, _ := strings.Cut(js, "\n")
	if !strings.Contains(first, "modulepreload") || strings.Contains(first, "import(") {
		t.Fatalf("team_artifacts_page.js does not start with fetch-only hints: %.200s", first)
	}
	for _, want := range []string{"./artifact_table.js", "./artifact_tags.js", "./artifact_tag_rules.js", "./artifact_preview.js", "./artifact_report.js", "./content_disposition.js", "./artifact_held.js", "./calendar_button.js", "./artifact_readers.js", "./artifact_private.js", "./css/calendar_filter.css"} {
		if !strings.Contains(first, `"`+want+`"`) {
			t.Errorf("no hint for %s, one of the waterfall's files", want)
		}
	}
	if m := b.Files["team_artifacts_page.js.map"]; len(m) > 0 && !strings.Contains(string(m), `"mappings":";`) {
		t.Error("the source map is not moved down one line for the hints")
	}
}
