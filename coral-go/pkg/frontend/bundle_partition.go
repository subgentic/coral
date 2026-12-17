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

// pageEntries are the module each page opens with: the file that holds it asks for the page's other files as it arrives, not one by one as they are awaited.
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

// prototypeModules are the modules merged in step 1 of task #27434: what Settings runs, and the goal views.
func prototypeModules() map[string]bool {
	out := map[string]bool{}
	for _, pg := range pageModules {
		for _, m := range pg.modules {
			if pg.page == "settings" || strings.HasPrefix(m, "goal") {
				out[m] = true
			}
		}
	}
	return out
}

// lazyPartition splits the lazy modules by page label. Members are in the order they must be evaluated: what a module waits for comes before it, and a file
// that waits for a module of another file imports that file first (Deps).
func lazyPartition(static fs.FS, lazy []string) (partition, error) {
	p := partition{label: map[string][]string{}}
	isLazy := map[string]bool{}
	for _, m := range lazy {
		isLazy[m] = true
	}
	merge := prototypeModules()
	for _, pg := range pageModules {
		for _, m := range pg.modules {
			if isLazy[m] && merge[m] {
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
		in, seen := map[string]bool{}, map[string]bool{}
		for _, m := range mods {
			in[m] = true
		}
		var order []string
		var visit func(string)
		visit = func(m string) {
			if seen[m] {
				return
			}
			seen[m] = true
			for _, d := range deps[m] {
				visit(d)
			}
			if in[m] {
				order = append(order, m)
			}
		}
		for _, m := range mods {
			visit(m)
		}
		p.groups = append(p.groups, LazyGroup{Main: "lazy-" + strings.ReplaceAll(k, "+", "-") + ".js", Members: order})
	}
	// The files each file waits for, and a check that no two wait for each other (their top-level awaits would never end).
	for i, g := range p.groups {
		for _, m := range append(slices.Clone(g.Members), g.Main) {
			for _, d := range deps[m] {
				if f := p.fileOf(d); f != g.Main && p.isMain(f) {
					if !slices.Contains(p.groups[i].Deps, f) {
						p.groups[i].Deps = append(p.groups[i].Deps, f)
					}
				}
			}
		}
		sort.Strings(p.groups[i].Deps)
	}
	why := map[string]string{}
	next := map[string][]string{} // file -> files it waits for, single files included
	for m, ds := range deps {
		for _, d := range ds {
			if from, to := p.fileOf(m), p.fileOf(d); from != to {
				next[from] = append(next[from], to)
				why[from+" "+to] = m + " awaits " + d
			}
		}
	}
	state := map[string]int{}
	var path []string
	var walk func(string) error
	walk = func(f string) error {
		if state[f] == 1 {
			loop := append(path[slices.Index(path, f):], f)
			var steps []string
			for i := 0; i+1 < len(loop); i++ {
				steps = append(steps, loop[i]+" -> "+loop[i+1]+" ("+why[loop[i]+" "+loop[i+1]]+")")
			}
			return fmt.Errorf("bundle: the split's files wait for each other: %s", strings.Join(steps, "; "))
		}
		if state[f] == 2 {
			return nil
		}
		state[f] = 1
		path = append(path, f)
		for _, t := range next[f] {
			if err := walk(t); err != nil {
				return err
			}
		}
		state[f] = 2
		path = path[:len(path)-1]
		return nil
	}
	files := make([]string, 0, len(next))
	for f := range next {
		files = append(files, f)
	}
	sort.Strings(files)
	for _, f := range files {
		if err := walk(f); err != nil {
			return p, err
		}
	}
	return p, nil
}

func (p partition) isMain(m string) bool {
	return slices.ContainsFunc(p.groups, func(g LazyGroup) bool { return g.Main == m })
}

// pagePreloads are, for each file that holds a page's entry, the page's other files and their stylesheets: only those whose label holds the whole of the entry's,
// so no page that loads the entry's file is made to fetch a module it does not run.
func pagePreloads(static fs.FS, p partition) map[string][]string {
	out := map[string][]string{}
	for _, page := range sortedKeys(pageEntries) {
		entry := pageEntries[page]
		if p.label[entry] == nil {
			continue
		}
		holder := p.fileOf(entry)
		within := func(m string) bool {
			for _, pg := range p.label[entry] {
				if !slices.Contains(p.label[m], pg) {
					return false
				}
			}
			return true
		}
		hints := map[string]bool{}
		for _, m := range sortedKeys(p.label) {
			if !within(m) {
				continue
			}
			if f := p.fileOf(m); f != holder {
				hints["./"+f] = true
			}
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
		if len(hints) > 0 {
			out[holder] = sortedKeys(hints)
		}
	}
	return out
}

// homeHints are the files the Home page runs on a cold open (the modules labelled "home") and their stylesheets. Home has no entry module of its own to hold them,
// so app.js asks for them at its first line: otherwise each merged file is found only when the one before it has run, and Home waits for the whole chain (task #27267).
func homeHints(static fs.FS, p partition) []string {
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

// withGroups tells importOnce, at the head of app.js, which merged file holds each module.
func withGroups(js, mapFile []byte, p partition) ([]byte, []byte, error) {
	byName := map[string]string{}
	for _, g := range p.groups {
		for _, m := range g.Members {
			byName["./"+m] = "./" + g.Main
		}
	}
	data, err := json.Marshal(byName)
	if err != nil {
		return nil, nil, err
	}
	return withPrelude([]byte("globalThis.__coralGroups="+string(data)+";\n"), js, mapFile)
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
