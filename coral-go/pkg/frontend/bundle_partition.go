package frontend

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"regexp"
	"slices"
	"sort"
	"strings"
)

// The per-page split of the lazy modules (task #27191, design of #27107). pageModules says which lazy modules each page runs on a first visit; a module's label
// is the set of those pages. The modules of one label are one file (a LazyGroup), so a page fetches the files whose label has it and no module it does not run.
// A label of fewer than minGroupModules stays as single files.

const minGroupModules = 4

// pageEntries are the module each page opens with: asking for it asks for the page's other files too, not one by one as they are awaited.
var pageEntries = map[string]string{"inbox": "inbox_sidebar.js", "team": "team_page.js", "settings": "settings_modal.js", "automations": "automations.js", "analytics": "cost_dashboard.js", "docs": "docs.js"}

var (
	// An await of an importOnce, or a Promise.all of them, in a statement that starts at the line's first column: the module waits for it as it is evaluated.
	topAwait = regexp.MustCompile(`\bawait (?:importOnce\(|Promise\.all\()`)
	// A function written on one line, and an arrow that awaits later, wait for nothing as the module is evaluated.
	functionLine = regexp.MustCompile(`^(?:export (?:default )?)?(?:async )?function\b|^[^\n]*?=>[^\n]*?\bawait\b`)
	onceTarget   = regexp.MustCompile(`importOnce\(['"]\./([^'"?]+\.js)['"]`)
	// A module-scope loadStyles('x.css') is a stylesheet the module waits for before it draws (task #26702): the hint starts it with the module's own fetch.
	styleTarget  = regexp.MustCompile(`loadStyles\(['"]([^'"]+\.css)['"]\)`)
	staticTarget = regexp.MustCompile(`(?m)^(?:import|export)\b[^'";=()]*?(?:from\s*)?['"]\./([^'"?]+\.js)['"]`)
)

// topStatements are the statements of src that start in the first column and await something; a Promise.all over several lines is one statement.
func topStatements(src string) (out []string) {
	lines := strings.Split(src, "\n")
	for i := 0; i < len(lines); i++ {
		l := lines[i]
		if l == "" || strings.ContainsRune(" \t/*}])", rune(l[0])) || !topAwait.MatchString(l) || functionLine.MatchString(l) {
			continue
		}
		st := l
		code, _, _ := strings.Cut(l, " //")
		if code = strings.TrimSpace(code); strings.HasSuffix(code, "[") || strings.HasSuffix(code, "(") || strings.HasSuffix(code, ",") {
			for i+1 < len(lines) {
				i++
				st += "\n" + lines[i]
				if n := lines[i]; n != "" && (n[0] == ']' || n[0] == ')' || n[0] == '}') {
					break
				}
			}
		}
		out = append(out, st)
	}
	return
}

// awaitedModules are the modules src waits for while it is evaluated, static imports included.
func awaitedModules(src string) []string {
	var out []string
	for _, m := range staticTarget.FindAllStringSubmatch(src, -1) {
		out = append(out, m[1])
	}
	for _, st := range topStatements(src) {
		for _, m := range onceTarget.FindAllStringSubmatch(st, -1) {
			out = append(out, m[1])
		}
	}
	return out
}

// SourceTree is a static tree that keeps the source it was made from: a release embeds the dashboard minified (internal/stripstatic), and the scans below read
// lines, columns and indents, which minifying takes away. The split is read from the source, so a release and a source build start with the same files (task #27737).
type SourceTree interface {
	fs.FS
	SourceFS() fs.FS
}

// sourceOf is the tree the split is read from: the source behind a minified tree, else the tree itself.
func sourceOf(static fs.FS) fs.FS {
	if t, ok := static.(SourceTree); ok {
		if src := t.SourceFS(); src != nil {
			return src
		}
	}
	return static
}

// partition is the computed split: the merged files and, for every module a page lists, the pages that list it.
type partition struct {
	groups []LazyGroup
	label  map[string][]string // module -> its pages, sorted
}

// fileOf is the file that holds module m.
func (p partition) fileOf(m string) string {
	for _, g := range p.groups {
		if g.Main == m || slices.Contains(g.Members, m) {
			return g.Main
		}
	}
	return m
}

// lazyPartition splits the lazy modules by page label. A member runs when it is first imported, so their order in a file does not matter and a file imports
// no other: importOnce loads the file of each module asked for.
func lazyPartition(static fs.FS, lazy []string) (partition, error) {
	static = sourceOf(static)
	p := partition{label: map[string][]string{}}
	isLazy := map[string]bool{}
	for _, m := range lazy {
		isLazy[m] = true
	}
	for _, pg := range pageModules {
		for _, m := range pg.modules {
			if isLazy[m] {
				p.label[m] = append(p.label[m], pg.page)
			}
		}
	}
	deps := map[string][]string{} // every lazy module's: a module no page lists can stand between two that are
	for _, m := range lazy {
		src, err := fs.ReadFile(static, m)
		if err != nil {
			return p, err
		}
		for _, d := range awaitedModules(string(src)) {
			if isLazy[d] && d != m {
				deps[m] = append(deps[m], d)
			}
		}
		sort.Strings(deps[m])
	}
	// Home draws its first paint from homeFirstPaint and what those modules await; the rest of what Home imports comes after it is ready (the Inbox's
	// modules, the goal views). Those must not sit in a file Home waits for: they take Home's label off and go with the pages that need them (task #27297).
	keep := map[string]bool{}
	var keepDeps func(string)
	keepDeps = func(m string) {
		if keep[m] {
			return
		}
		keep[m] = true
		for _, d := range deps[m] {
			keepDeps(d)
		}
	}
	for _, m := range homeFirstPaint {
		keepDeps(m)
	}
	for m, pages := range p.label {
		if len(pages) > 1 && slices.Contains(pages, "home") && !keep[m] {
			p.label[m] = slices.DeleteFunc(slices.Clone(pages), func(x string) bool { return x == "home" })
		}
	}
	byLabel := map[string][]string{}
	for m, pages := range p.label {
		sort.Strings(pages)
		key := strings.Join(pages, "+")
		byLabel[key] = append(byLabel[key], m)
	}
	var keys []string
	for k, mods := range byLabel {
		if len(mods) >= minGroupModules {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		mods := byLabel[k]
		sort.Strings(mods)
		p.groups = append(p.groups, LazyGroup{Main: "lazy-" + strings.ReplaceAll(k, "+", "-") + ".js", Members: mods})
	}
	return p, nil
}

// inboxColdModules are the modules a cold Inbox open imports from a .then, a call inside a row or a parenthesised await: the await graph does not hold them,
// so each was found one request after the module that asks for it (17 files, 330 to 980 ms after the click on loopback).
var inboxColdModules = []string{"team_tasks_rows.js", "selection_bar.js", "backlog_word.js", "review_pool.js", "inbox_row_tasks.js", "inbox_row_keys.js", "live_needs.js", "inbox_waiting_rows.js", "owner_refusal.js", "goal_done_listed.js", "query_skew_read.js", "quota_card.js", "inbox_task_pages.js", "inbox_kind_menu.js", "menu_button.js", "inbox_away.js", "live_links.js", "menu_above_bar.js"}

// pagePreloads are, for each page's entry module (and the Artifacts page, a folder of the Inbox and a tab of a team, task #27143), the files and module-scope
// stylesheets of what it waits for while it is evaluated. A module imported later, on a use, is left out: the page that never uses it must not fetch it. They
// are asked for when the entry is (bundle_lazy.go), not when the file that holds it arrives: a merged file also holds other pages' entries.
func pagePreloads(static fs.FS, p partition) map[string][]string {
	static = sourceOf(static)
	roots := map[string][]string{"team_artifacts_page.js": nil}
	for _, entry := range pageEntries {
		roots[entry] = nil
	}
	roots["inbox_sidebar.js"] = inboxColdModules
	out := map[string][]string{}
	for root, cold := range roots {
		if p.label[root] == nil {
			continue
		}
		holder := p.fileOf(root)
		hints, seen := map[string]bool{}, map[string]bool{}
		var visit func(string)
		visit = func(m string) {
			if seen[m] || p.label[m] == nil { // a startup module is in app.js: nothing to ask for
				return
			}
			seen[m] = true
			if f := p.fileOf(m); f != holder {
				hints["./"+f] = true
			}
			src, err := fs.ReadFile(static, m)
			if err != nil {
				return
			}
			for _, line := range strings.Split(string(src), "\n") {
				if line != "" && line[0] != ' ' && line[0] != '\t' && line[0] != '/' {
					for _, css := range styleTarget.FindAllStringSubmatch(line, -1) {
						hints["./css/"+css[1]] = true
					}
				}
			}
			for _, dep := range awaitedModules(string(src)) {
				visit(dep)
			}
		}
		visit(root)
		for _, m := range cold {
			visit(m)
		}
		if len(hints) > 0 {
			out[root] = sortedKeys(hints)
		}
	}
	return out
}

// homeHints are the files the Home page runs on a cold open (the modules labelled "home") and their stylesheets. Home has no entry module of its own to hold them,
// so app.js asks for them at its first line: otherwise each merged file is found only when the one before it has run, and Home waits for the whole chain (task #27267).
func homeHints(static fs.FS, p partition) []string {
	static = sourceOf(static)
	hints := map[string]bool{}
	for _, m := range sortedKeys(p.label) {
		if !slices.Contains(p.label[m], "home") {
			continue
		}
		hints["./"+p.fileOf(m)] = true
		src, err := fs.ReadFile(static, m)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(src), "\n") {
			if line != "" && line[0] != ' ' && line[0] != '\t' && line[0] != '/' {
				for _, css := range styleTarget.FindAllStringSubmatch(line, -1) {
					hints["./css/"+css[1]] = true
				}
			}
		}
	}
	return sortedKeys(hints)
}

func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func preloadPrelude(names []string) []byte {
	if len(names) == 0 {
		return nil
	}
	data, _ := json.Marshal(names)
	return []byte(`for(const p of ` + string(data) + `){const l=document.createElement('link');if(p.endsWith('.css')){l.rel='preload';l.as='style'}else l.rel='modulepreload';l.href=new URL(p,import.meta.url);document.head.append(l);}` + "\n")
}

// withPreloads puts the hints at the head of the file named name.
func withPreloads(name string, js, mapFile []byte, hints map[string][]string) ([]byte, []byte, error) {
	h := hints[name]
	if len(h) == 0 {
		return js, mapFile, nil
	}
	return withPrelude(preloadPrelude(h), js, mapFile)
}

// withGroups tells importOnce, at the head of app.js, which merged file holds each module. A file that did not build is left out: its modules are served
// as the originals.
func withGroups(js, mapFile []byte, p partition, built map[string][]byte) ([]byte, []byte, error) {
	// One entry a file, its module names in one string: a "module": "file" pair for each of them cost 430 gzip bytes more of app.js.
	byFile := map[string]string{}
	for _, g := range p.groups {
		if built[g.Main] == nil {
			continue
		}
		names := make([]string, len(g.Members))
		for i, m := range g.Members {
			names[i] = strings.TrimSuffix(m, ".js")
		}
		byFile[strings.TrimSuffix(g.Main, ".js")] = strings.Join(names, " ")
	}
	data, err := json.Marshal(byFile)
	if err != nil {
		return nil, nil, err
	}
	line := `globalThis.__coralGroups=Object.fromEntries(Object.entries(` + string(data) + `).flatMap(([f,m])=>m.split(" ").map(n=>["./"+n+".js","./"+f+".js"])));` + "\n"
	return withPrelude([]byte(line), js, mapFile)
}

// withPrelude puts one line at the head of a built file; its source map moves down the same line.
func withPrelude(line, js, mapFile []byte) ([]byte, []byte, error) {
	js = append(line, js...)
	if len(mapFile) == 0 {
		return js, mapFile, nil
	}
	var source map[string]json.RawMessage
	if err := json.Unmarshal(mapFile, &source); err != nil {
		return nil, nil, err
	}
	var mappings string
	if err := json.Unmarshal(source["mappings"], &mappings); err != nil {
		return nil, nil, fmt.Errorf("preload mappings: %w", err)
	}
	source["mappings"], _ = json.Marshal(";" + mappings)
	mapFile, err := json.Marshal(source)
	return js, mapFile, err
}
