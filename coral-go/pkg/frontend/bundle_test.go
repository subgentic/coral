package frontend

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io/fs"
	"path"
	"reflect"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/evanw/esbuild/pkg/api"
	"github.com/subgentic/coral/internal/safego"
)

var (
	bundleOnce sync.Once
	bundleVal  *Bundle
	bundleErr  error
)

func realBundle(t *testing.T) (*Bundle, fs.FS) {
	t.Helper()
	sub, err := fs.Sub(Static, "static")
	if err != nil {
		t.Fatal(err)
	}
	index, err := fs.ReadFile(Templates, "templates/index.html")
	if err != nil {
		t.Fatal(err)
	}
	bundleOnce.Do(func() { bundleVal, bundleErr = BuildBundle(sub, index) })
	if bundleErr != nil {
		t.Fatalf("BuildBundle: %v", bundleErr)
	}
	return bundleVal, sub
}

// splitOf is the per-page split the bundle b was built from.
func splitOf(t *testing.T, b *Bundle, static fs.FS) partition {
	t.Helper()
	startup := map[string]bool{"app.js": true}
	for _, m := range b.Modules {
		startup[m] = true
	}
	p, err := lazyPartition(static, lazyModules(static, startup))
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// The split is the same every time, each module is in one file only, and a file holds only modules the same pages run (#27191).
func TestThePartitionIsDeterministicAndPutsEachModuleInOneFile(t *testing.T) {
	b, static := realBundle(t)
	p := splitOf(t, b, static)
	for range 5 {
		if again := splitOf(t, b, static); !reflect.DeepEqual(again, p) {
			t.Fatal("the split differs from one run to the next")
		}
	}
	if len(p.groups) < 4 {
		t.Fatalf("only %d merged files: the page lists are not being read", len(p.groups))
	}
	seen := map[string]string{}
	for _, g := range p.groups {
		if len(g.Members) < minGroupModules {
			t.Errorf("%s holds %d modules: fewer than %d stay single files", g.Main, len(g.Members), minGroupModules)
		}
		for _, m := range g.Members {
			if other := seen[m]; other != "" {
				t.Errorf("%s is in %s and in %s", m, other, g.Main)
			}
			seen[m] = g.Main
			if !slices.Equal(p.label[m], p.label[g.Members[0]]) {
				t.Errorf("%s (pages %v) is in %s with %s (pages %v)", m, p.label[m], g.Main, g.Members[0], p.label[g.Members[0]])
			}
		}
	}
	for page, entry := range pageEntries {
		if !slices.Contains(p.label[entry], page) {
			t.Errorf("the %s page does not list its own entry %s", page, entry)
		}
	}
}

// The startup graph is inside app.js, and every module in it has a stub at its own URL.
func TestBundleHasEveryStartupModuleOnceAndAStubForEach(t *testing.T) {
	b, static := realBundle(t)
	app := string(b.Files["app.js"])
	if slices.Contains(b.Modules, "test_hooks.js") {
		t.Error("test hooks must load only on a test-enabled page")
	}
	if len(b.Modules) < 100 {
		t.Fatalf("only %d modules in the bundle; the startup graph has about 130", len(b.Modules))
	}
	if !bytes.Contains(b.Files["app.js"], []byte("sourceMappingURL=app.js.map")) || len(b.Files["app.js.map"]) == 0 {
		t.Error("app.js has no source map, so an error would name app.js only")
	}
	// Inside the bundle nothing is imported by a relative URL any more: that would be a second copy of the module.
	if m := regexp.MustCompile(`(?m)\bfrom\s*["']\.{1,2}/`).FindString(app); m != "" {
		t.Errorf("app.js still imports a module by URL: %q", m)
	}
	for _, m := range b.Modules {
		if m == "app.js" {
			continue
		}
		stub, ok := b.Files[m]
		if !ok {
			t.Errorf("no stub for startup module %s", m)
			continue
		}
		if len(stub) > 4096 {
			t.Errorf("stub for %s is %d bytes: it should only re-export", m, len(stub))
		}
		want, err := exportNames(static, m)
		if err != nil {
			t.Fatal(err)
		}
		got := stubNames(string(stub))
		if strings.Join(got, ",") != strings.Join(want, ",") {
			t.Errorf("stub for %s exports %v, the module exports %v", m, got, want)
		}
	}
}

var stubExport = regexp.MustCompile(`\b[\w$]+\$[\w$]+ as ([\w$]+)`)

func stubNames(stub string) []string {
	var out []string
	for _, m := range stubExport.FindAllStringSubmatch(stub, -1) {
		out = append(out, m[1])
	}
	sort.Strings(out)
	return out
}

// A stub's names are live bindings of the bundle's own instance: the bundle exports each alias, and the stub imports it from app.js
// by the right relative path (a module in a subdirectory climbs out of it).
func TestBundleStubsReExportFromAppJsByRelativePath(t *testing.T) {
	b, _ := realBundle(t)
	lazy := map[string]bool{}
	for _, m := range b.Lazy {
		lazy[m] = true // built against app.js directly, not stubs (TestLazy...)
	}
	for m, stub := range b.Files {
		if m == "app.js" || !strings.HasSuffix(m, ".js") || lazy[m] || strings.HasPrefix(m, "lazy-") {
			continue
		}
		want := fmt.Sprintf("from '%s'", relativeTo(m, "app.js"))
		if !bytes.Contains(stub, []byte(want)) && string(stub) != "export {};\n" {
			t.Errorf("stub %s: want %s, got %q", m, want, stub)
		}
	}
	if got := relativeTo("cloud/x.js", "app.js"); got != "../app.js" {
		t.Errorf("relativeTo cloud/x.js = %s", got)
	}
	if got := relativeTo("state.js", "app.js"); got != "./app.js" {
		t.Errorf("relativeTo state.js = %s", got)
	}
}

// Every module that is not in the bundle (loaded later by importOnce) must still resolve every name it imports from a startup
// module through that module's stub. esbuild is the check: it refuses an import of a name the file does not export.
func TestEveryLazyModuleBuildsAgainstTheStubs(t *testing.T) {
	b, static := realBundle(t)
	inBundle := map[string]bool{}
	for _, m := range b.Modules {
		inBundle[m] = true
	}
	var lazy []string
	_ = fs.WalkDir(static, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(name, ".js") || strings.HasSuffix(name, ".min.js") ||
			strings.HasPrefix(name, "vendor/") || strings.HasPrefix(name, "agent_docs/") || inBundle[name] {
			return nil
		}
		lazy = append(lazy, name)
		return nil
	})
	if len(lazy) < 20 {
		t.Fatalf("only %d lazy modules found", len(lazy))
	}
	var entry strings.Builder
	for i, m := range lazy {
		fmt.Fprintf(&entry, "import * as l%d from './%s';\nglobalThis.l%d = l%d;\n", i, m, i, i)
	}
	// Resolve through the bundled prefix's files, with the stubs standing where the startup modules were. A few lazy modules are
	// scripts (not modules) or need globals; esbuild reports only import/export problems, which is what is checked.
	res := bundleBuild(&overlayFS{files: b.Files, base: static}, entry.String(), "probe.js", false, nil)
	for _, e := range res.Errors {
		loc := ""
		if e.Location != nil {
			loc = fmt.Sprintf(" (%s:%d)", e.Location.File, e.Location.Line)
		}
		t.Errorf("lazy modules against the stubs: %s%s", e.Text, loc)
	}
}

// The shell's 24 stylesheets become one, in the shell's order, with the same bytes each.
func TestBundleStylesheetIsTheShellsStylesheetsInOrder(t *testing.T) {
	b, static := realBundle(t)
	index, _ := fs.ReadFile(Templates, "templates/index.html")
	links := StylesheetsInShell(index)
	if len(links) < 20 {
		t.Fatalf("found %d stylesheet links in the shell; it has 24", len(links))
	}
	var want bytes.Buffer
	for _, l := range links {
		data, err := fs.ReadFile(static, l)
		if err != nil {
			t.Fatal(err)
		}
		want.Write(MinifyAsset(l, data))
		want.WriteByte('\n')
	}
	if !bytes.Equal(b.Files[BundleStylesheet], want.Bytes()) {
		t.Error("css/bundle.css is not the shell's stylesheets in order")
	}
	// A relative url() in a stylesheet resolves against the bundle's own directory: it must be the original's (css/ next to vendor/).
	if path.Dir(BundleStylesheet) != "css" {
		t.Errorf("the bundle stylesheet moved out of css/: %s", BundleStylesheet)
	}
	for _, l := range links {
		data, _ := fs.ReadFile(static, l)
		for _, m := range regexp.MustCompile(`url\(([^)]+)\)`).FindAllStringSubmatch(string(data), -1) {
			u := strings.Trim(m[1], `"' `)
			if strings.HasPrefix(u, "data:") || strings.HasPrefix(u, "#") || strings.HasPrefix(u, "/") {
				continue
			}
			if path.Dir(l) != "css" {
				t.Errorf("%s has a relative url() but is not in css/", l)
			}
		}
	}
}

// Same input, same bytes (every viewer gets one answer, and the server builds it once).
func TestBundleIsDeterministic(t *testing.T) {
	b, static := realBundle(t)
	index, _ := fs.ReadFile(Templates, "templates/index.html")
	again, err := BuildBundle(static, index)
	if err != nil {
		t.Fatal(err)
	}
	for name, data := range b.Files {
		if !bytes.Equal(data, again.Files[name]) {
			t.Errorf("%s differs between two builds", name)
		}
	}
	if len(b.Files) != len(again.Files) {
		t.Errorf("%d files then %d", len(b.Files), len(again.Files))
	}
}

// The bundled prefix serves the bundle's files and, for every other path, the original.
func TestBundleOverlay(t *testing.T) {
	b, static := realBundle(t)
	o := b.FS(static)
	app, err := fs.ReadFile(o, "app.js")
	if err != nil || !bytes.Equal(app, b.Files["app.js"]) {
		t.Fatalf("app.js is not the bundle: %v", err)
	}
	orig, _ := fs.ReadFile(static, "theme_init.js") // a classic script: not a module of the family
	got, err := fs.ReadFile(o, "theme_init.js")
	if err != nil || !bytes.Equal(got, orig) {
		t.Errorf("a file the bundle does not replace is not the original: %v", err)
	}
	st, err := fs.Stat(o, "state.js")
	if err != nil || st.IsDir() || st.Size() != int64(len(b.Files["state.js"])) {
		t.Errorf("state.js stat: %v %v", st, err)
	}
	if _, err := fs.Stat(o, "no-such-file.js"); err == nil {
		t.Error("a missing file is found")
	}
}

func TestBundleDisabledBySwitch(t *testing.T) {
	t.Setenv("CORAL_NO_BUNDLE", "1")
	if !BundleDisabled() {
		t.Error("CORAL_NO_BUNDLE=1 does not disable the bundle")
	}
	t.Setenv("CORAL_NO_BUNDLE", "")
	if BundleDisabled() {
		t.Error("an empty CORAL_NO_BUNDLE disables the bundle")
	}
}

// A source that imports by a bare name or out of the tree is refused, not fetched from the disk.
func TestBundleRefusesImportsOutsideTheTree(t *testing.T) {
	mem := fakeFS{"app.js": "import 'fs';\n"}
	if _, err := BuildBundle(mem, nil); err == nil {
		t.Error("a bare import was bundled")
	}
	mem = fakeFS{"app.js": "import '../etc/passwd.js';\n"}
	if _, err := BuildBundle(mem, nil); err == nil {
		t.Error("an import out of the tree was bundled")
	}
}

type fakeFS map[string]string

func (f fakeFS) Open(name string) (fs.File, error) {
	if s, ok := f[name]; ok {
		return &memFile{name: path.Base(name), r: bytes.NewReader([]byte(s)), size: int64(len(s))}, nil
	}
	return nil, fs.ErrNotExist
}

// The bundle's own names are mangled (it has a source map); every export keeps its name, so the stubs and the tests that import by URL hold (#4326).
func TestBundleMangledNamesKeepExports(t *testing.T) {
	b, _ := realBundle(t)
	app := string(b.Files["app.js"])
	// splitTopLevel is a local helper of dom_morph.js that nothing imports: mangled away.
	if strings.Contains(app, "splitTopLevel") {
		t.Error("a module-local name is still in the bundle: identifiers are not mangled")
	}
	// morphHtml is exported by dom_morph.js: its stub re-exports it by name.
	stub := string(b.Files["dom_morph.js"])
	if !strings.Contains(stub, "morphHtml") {
		t.Errorf("dom_morph.js's stub does not re-export morphHtml: %s", stub)
	}
	if !strings.Contains(app, "$morphHtml") {
		t.Error("the bundle does not export morphHtml under its alias")
	}
}

// A tree whose local names were shortened (MinifyAsset, #7185: the release's static tree) still has its importOnce('./x.js') call sites found: the call reads e("./x.js") there, and a module not found is not
// registered with importOnce, so a later importOnce goes to the network for its stub, which waits on app.js's own top-level awaits: the stripped dashboard hung at start (the CDP gate's stripped job).
func TestImportOnceSpecsAreFoundInAMinifiedTree(t *testing.T) {
	_, static := realBundle(t)
	min := fstest.MapFS{}
	_ = fs.WalkDir(static, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		data, _ := fs.ReadFile(static, p)
		if strings.HasSuffix(p, ".js") && !strings.HasPrefix(p, "vendor/") {
			data = MinifyAsset(p, data)
		}
		min[p] = &fstest.MapFile{Data: data}
		return nil
	})
	want, got := importOnceSpecs(static), importOnceSpecs(min)
	if len(want) < 20 {
		t.Fatalf("the source tree has only %d importOnce specifiers: the scan is not reading it", len(want))
	}
	for m := range want {
		if !got[m] {
			t.Errorf("%s is imported with importOnce in the source but not found in the minified tree", m)
		}
	}
}

// The lazy modules (#8670) are built against the bundle's instance: a lazy file, a merged one included, imports app.js and nothing else (a startup module's stub
// would be a request), except a group's member, whose URL is a stub of its group file. None failed to build, and every lazy module of the tree is covered.
func TestLazyModulesImportOnlyTheBundle(t *testing.T) {
	b, static := realBundle(t)
	if len(b.LazySkipped) > 0 {
		t.Fatalf("lazy modules that did not build (served as the original, with stub requests): %v", b.LazySkipped)
	}
	startup := map[string]bool{"app.js": true}
	for _, m := range b.Modules {
		startup[m] = true
	}
	want := lazyModules(static, startup)
	if len(want) < 100 {
		t.Fatalf("only %d lazy modules found: the walk is not reading the tree", len(want))
	}
	if strings.Join(b.Lazy, ",") != strings.Join(want, ",") {
		t.Errorf("the family covers %d lazy modules, the tree has %d: %v", len(b.Lazy), len(want), want)
	}
	memberOf := map[string]string{}
	groups := splitOf(t, b, static).groups
	imp := regexp.MustCompile(`(?:\bfrom|\bimport)\s*["'](\.{1,2}/[^"']+)["']`)
	for _, g := range groups {
		for _, x := range imp.FindAllStringSubmatch(string(b.Files[g.Main]), -1) {
			if x[1] != "./app.js" { // a merged file that imported another would run its modules with it
				t.Errorf("%s imports %s: a merged file imports only ./app.js", g.Main, x[1])
			}
		}
		for _, m := range g.Members {
			memberOf[m] = g.Main
		}
	}
	for _, m := range b.Lazy {
		data, ok := b.Files[m]
		if !ok || len(data) == 0 {
			t.Errorf("lazy module %s has no file", m)
			continue
		}
		wantImport := "./app.js"
		if main, member := memberOf[m]; member {
			wantImport = "./" + main
		}
		for _, x := range imp.FindAllStringSubmatch(string(data), -1) {
			if x[1] != wantImport {
				t.Errorf("%s imports %s: a lazy file imports only %s", m, x[1], wantImport)
			}
		}
		if _, member := memberOf[m]; !member && !bytes.Contains(data, []byte("sourceMappingURL="+m+".map")) {
			t.Errorf("%s has no source map link", m)
		}
	}
}

// memberStubNames are the names a member's stub exports.
func memberStubNames(stub string) []string {
	_, rest, ok := strings.Cut(stub, "export const { ")
	if !ok {
		return nil
	}
	names, _, _ := strings.Cut(rest, " }")
	out := strings.Split(names, ", ")
	sort.Strings(out)
	return out
}

// appGroupNames reads the merged files' module names out of app.js's first line (withGroups): file name without .js -> member names without .js.
func appGroupNames(t *testing.T, line string) map[string][]string {
	t.Helper()
	_, rest, _ := strings.Cut(line, "globalThis.__coralGroups=Object.fromEntries(Object.entries(")
	object, expand, ok := strings.Cut(rest, ").flatMap(")
	if !ok || expand != `([f,m])=>m.split(" ").map(n=>["./"+n+".js","./"+f+".js"])));` { // expanded to './module.js' -> './file.js'
		t.Fatalf("app.js does not open with the merged files' map: %.200q", line)
	}
	byFile := map[string]string{}
	if err := json.Unmarshal([]byte(object), &byFile); err != nil {
		t.Fatal(err)
	}
	out := map[string][]string{}
	for f, names := range byFile {
		out[f] = strings.Fields(names)
	}
	return out
}

// A merged file registers a factory for every member, and each member's own URL is a stub that runs it there and exports what the module exports.
func TestLazyGroupsAreWholeWithAStubForEachMember(t *testing.T) {
	b, static := realBundle(t)
	startup := map[string]bool{"app.js": true}
	for _, m := range b.Modules {
		startup[m] = true
	}
	lazy := map[string]bool{}
	for _, m := range lazyModules(static, startup) {
		lazy[m] = true
	}
	seen := map[string]bool{}
	app, _, _ := strings.Cut(string(b.Files["app.js"]), "\n")
	named := appGroupNames(t, app)
	for _, g := range splitOf(t, b, static).groups {
		if lazy[g.Main] || startup[g.Main] {
			t.Errorf("the merged file %s has a module's name", g.Main)
		}
		for _, m := range g.Members {
			if !lazy[m] || seen[m] {
				t.Errorf("group %s: member %s is not a lazy module, or is in two groups", g.Main, m)
			}
			seen[m] = true
			if !bytes.Contains(b.Files[g.Main], []byte(strconv.Quote(m))) {
				t.Errorf("group %s: the file does not register %s with importOnce", g.Main, m)
			}
			if !slices.Contains(named[strings.TrimSuffix(g.Main, ".js")], strings.TrimSuffix(m, ".js")) {
				t.Errorf("app.js does not say that %s is in %s: asking for it would fetch its stub first", m, g.Main)
			}
			stub := string(b.Files[m])
			if len(stub) > 4096 || !strings.Contains(stub, "from './"+g.Main+"'") {
				t.Errorf("%s is not a stub of %s: %q", m, g.Main, stub)
			}
			if got, want := memberStubNames(stub), mustExports(t, static, m); strings.Join(got, ",") != strings.Join(want, ",") {
				t.Errorf("the stub of %s exports %v, the module exports %v", m, got, want)
			}
		}
	}
}

func mustExports(t *testing.T, static fs.FS, m string) []string {
	t.Helper()
	ex, err := exportNames(static, m)
	if err != nil {
		t.Fatal(err)
	}
	return ex
}

// The same tree builds the same bytes, lazy files included (the build id hashes them).
func TestLazyFilesAreDeterministic(t *testing.T) {
	b, static := realBundle(t)
	index, _ := fs.ReadFile(Templates, "templates/index.html")
	again, err := BuildBundle(static, index)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range b.Lazy {
		if !bytes.Equal(b.Files[m], again.Files[m]) {
			t.Errorf("%s differs between two builds of one tree", m)
		}
	}
}

// The release's static tree is minified (MinifyAsset, tools/strip-static): the lazy families build from it too, with every group member registered.
func TestLazyFamiliesBuildFromAMinifiedTree(t *testing.T) {
	_, static := realBundle(t)
	min := fstest.MapFS{}
	_ = fs.WalkDir(static, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		data, _ := fs.ReadFile(static, p)
		if strings.HasSuffix(p, ".js") && !strings.HasPrefix(p, "vendor/") {
			data = MinifyAsset(p, data)
		}
		min[p] = &fstest.MapFile{Data: data}
		return nil
	})
	index, _ := fs.ReadFile(Templates, "templates/index.html")
	b, err := BuildBundle(min, index)
	if err != nil {
		t.Fatal(err)
	}
	if len(b.LazySkipped) > 0 {
		t.Fatalf("lazy modules that did not build from the minified tree: %v", b.LazySkipped)
	}
	for _, g := range splitOf(t, b, min).groups {
		for _, m := range g.Members {
			if !bytes.Contains(b.Files[g.Main], []byte(strconv.Quote(m))) {
				t.Errorf("minified tree: group %s does not register %s", g.Main, m)
			}
		}
	}
}

// A lazy build that panics is not the server's end (#8705, Security's LOW): its goroutine recovers (safego), the module is listed in LazySkipped and is not in Files (so it is served as the
// original), and when it is a group's main file the members are not stubbed to a file that is not there.
func TestALazyBuildThatPanicsIsSkipped(t *testing.T) {
	whole, static := realBundle(t)
	split := splitOf(t, whole, static)
	index, _ := fs.ReadFile(Templates, "templates/index.html")
	real := buildLazy
	t.Cleanup(func() { buildLazy = real })
	single, main := "docs.js", split.fileOf("automations.js")
	buildLazy = func(static fs.FS, entry, name string, plugin api.Plugin) (lazyOutput, error) {
		if name == single || name == main {
			panic("the build of " + name + " blew up")
		}
		return real(static, entry, name, plugin)
	}
	before := safego.Panics()
	b, err := BuildBundle(static, index)
	if err != nil {
		t.Fatalf("a lazy build that panics took the bundle down: %v", err)
	}
	if got := safego.Panics() - before; got != 2 {
		t.Errorf("%d panics recovered, want 2", got)
	}
	for _, m := range []string{single, main} {
		if b.LazySkipped[m] == nil {
			t.Errorf("%s panicked and is not in LazySkipped: %v", m, b.LazySkipped)
		}
		if _, ok := b.Files[m]; ok {
			t.Errorf("%s has a file in the bundle although its build panicked", m)
		}
		for _, c := range b.Lazy {
			if c == m {
				t.Errorf("%s is listed as covered", m)
			}
		}
	}
	for _, g := range split.groups {
		if g.Main != main {
			continue
		}
		for _, m := range g.Members {
			if _, ok := b.Files[m]; ok {
				t.Errorf("member %s of the skipped group %s is a stub of a file that is not there", m, main)
			}
			if b.Files[m] != nil || b.LazySkipped[m] != nil {
				t.Errorf("member %s is neither the original nor skipped cleanly", m)
			}
		}
	}
	if len(b.LazySkipped) != 2 {
		t.Errorf("LazySkipped is %v, want only the two panicked", b.LazySkipped)
	}
	// Everything else is built as before, and the bundle itself is whole.
	if len(b.Files["app.js"]) == 0 || len(b.Lazy) < 100 {
		t.Errorf("the rest of the family is not built: app.js %d bytes, %d lazy", len(b.Files["app.js"]), len(b.Lazy))
	}
	// The overlay serves a skipped module as the original.
	got, err := fs.ReadFile(b.FS(static), single)
	orig, _ := fs.ReadFile(static, single)
	if err != nil || !bytes.Equal(got, orig) {
		t.Errorf("%s is not served as the original: %v", single, err)
	}
}

// One build lists the exports of every module as module-by-module builds do (#8760): the startup modules, the lazy ones, those in a folder.
func TestExportNamesBatchIsExportNames(t *testing.T) {
	b, static := realBundle(t)
	startup := map[string]bool{"app.js": true}
	for _, m := range b.Modules {
		startup[m] = true
	}
	all := append(append([]string{}, b.Modules...), lazyModules(static, startup)...)
	if len(all) < 300 {
		t.Fatalf("only %d modules: the walk is not reading the tree", len(all))
	}
	batch, err := exportNamesBatch(static, all)
	if err != nil {
		t.Fatal(err)
	}
	var withExports int
	for _, m := range all {
		one, err := exportNames(static, m)
		if err != nil {
			t.Fatalf("%s: %v", m, err)
		}
		if strings.Join(batch[m], ",") != strings.Join(one, ",") {
			t.Errorf("%s: the batch lists %v, one build lists %v", m, batch[m], one)
		}
		if len(one) > 0 {
			withExports++
		}
	}
	if withExports < 200 {
		t.Errorf("only %d modules export anything: the comparison proves little", withExports)
	}
	if _, err := exportNamesBatch(fstest.MapFS{"a.js": {Data: []byte("export const a = 1")}}, []string{"a.js", "missing.js"}); err == nil {
		t.Error("a module that is not in the tree was listed")
	}
}

// Task #27143 (kept under the partition, task #27297): the Artifacts page (the Inbox folder and a team's tab) fetched its module-scope awaits one round trip
// after another, 12 files in a row. Every file it awaits must now arrive with its own file (the same merged file) or be hinted at the top of that file.
func TestArtifactsPageDoesNotFetchItsAwaitsOneAfterAnother(t *testing.T) {
	b, static := realBundle(t)
	p := splitOf(t, b, static)
	page := p.fileOf("team_artifacts_page.js")
	first, _, _ := strings.Cut(string(b.Files[page]), "\n")
	for _, want := range []string{"artifact_table.js", "artifact_tags.js", "artifact_tag_rules.js", "artifact_preview.js", "artifact_report.js", "content_disposition.js", "artifact_held.js", "calendar_button.js", "artifact_readers.js", "artifact_private.js"} {
		if p.fileOf(want) == page {
			continue
		}
		if !strings.Contains(first, "modulepreload") || !strings.Contains(first, `"./`+p.fileOf(want)+`"`) {
			t.Errorf("%s (in %s) is neither in the Artifacts page's file %s nor hinted at its top: a serial fetch", want, p.fileOf(want), page)
		}
	}
	if strings.Contains(first, "import(") {
		t.Errorf("the hints line of %s imports instead of only fetching: %.200s", page, first)
	}
}
