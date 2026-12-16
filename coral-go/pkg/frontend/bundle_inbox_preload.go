package frontend

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"regexp"
	"sort"
	"strings"
)

// Inbox modules retain their ordered await importOnce evaluation. Fetch their
// unconditional module-scope dependencies together instead of discovering each
// URL only after the preceding module has evaluated. Hints never evaluate code;
// importOnce still owns execution, sharing and retries. Function-local imports
// (other pages and dialogs) are deliberately excluded.
var inboxModuleAwait = regexp.MustCompile(`(?m)^(?:(?:export )?(?:const|let) [^=\n]+ = |)await importOnce[^\n]*`)
var inboxImportTarget = regexp.MustCompile(`await importOnce\(['"]\./([^'"]+)['"]`)

// A module-scope loadStyles('x.css') (a line with no indent) is a stylesheet the module waits for before it draws: its request starts only after the module has run,
// so each one is a round trip in a chain. The hint starts it with the module's own fetch (task #26702).
var inboxStyleTarget = regexp.MustCompile(`loadStyles\(['"]([^'"]+\.css)['"]\)`)

// inboxColdModules are the modules a cold Inbox open imports from a .then, a call inside a row or a parenthesised await: the scan above does not see them, so each
// was found one request after the module that asks for it (17 files, 330 to 980 ms after the click on loopback). A name that is not a lazy file here is skipped.
var inboxColdModules = []string{"team_tasks_rows.js", "selection_bar.js", "backlog_word.js", "review_pool.js", "inbox_row_tasks.js", "inbox_row_keys.js", "live_needs.js", "inbox_waiting_rows.js", "owner_refusal.js", "goal_done_listed.js", "query_skew_read.js", "inbox_task_pages.js", "inbox_kind_menu.js", "menu_button.js", "inbox_away.js", "live_links.js", "menu_above_bar.js"}

// pagePreloadRoots are the lazy pages whose own file carries the hints of their module-scope await graph (each is a lazy module of its own or a group's main).
// The Inbox's Artifacts folder and a team's Artifacts tab open team_artifacts_page.js, whose awaits went out one round trip after another: 12 files in a row,
// 2.8 s of a 7.3 s first open at 80 ms latency (task #27143).
var pagePreloadRoots = map[string][]string{"inbox_sidebar.js": inboxColdModules, "team_artifacts_page.js": nil}

// pagePreloads maps each root of pagePreloadRoots to its hints.
func pagePreloads(static fs.FS, startup map[string]bool) map[string][]string {
	out := map[string][]string{}
	for root, cold := range pagePreloadRoots {
		if hints := awaitGraphPreloads(static, startup, root, cold); len(hints) > 0 {
			out[root] = hints
		}
	}
	return out
}

func inboxPreloads(static fs.FS, startup map[string]bool) []string {
	return awaitGraphPreloads(static, startup, "inbox_sidebar.js", inboxColdModules)
}

func awaitGraphPreloads(static fs.FS, startup map[string]bool, root string, cold []string) []string {
	seen := map[string]bool{root: true}
	groups := map[string]string{}
	for _, g := range LazyGroups {
		for _, m := range g.Members {
			groups[m] = g.Main
		}
	}
	hints := map[string]bool{}
	var visit func(string)
	visit = func(name string) {
		data, err := fs.ReadFile(static, name)
		if err != nil {
			return
		}
		for _, line := range strings.Split(string(data), "\n") {
			if line != "" && line[0] != ' ' && line[0] != '\t' && line[0] != '/' {
				for _, css := range inboxStyleTarget.FindAllStringSubmatch(line, -1) {
					hints["./css/"+css[1]] = true
				}
			}
		}
		for _, line := range inboxModuleAwait.FindAllString(string(data), -1) {
			for _, target := range inboxImportTarget.FindAllStringSubmatch(line, -1) {
				dep := target[1]
				if startup[dep] || seen[dep] {
					continue
				}
				seen[dep] = true
				hint := dep
				if main := groups[dep]; main != "" {
					hint = main
				}
				hints[hint] = true
				visit(dep)
			}
		}
	}
	visit(root)
	for _, dep := range cold {
		if startup[dep] || seen[dep] {
			continue
		}
		if _, err := fs.Stat(static, dep); err != nil {
			continue
		}
		seen[dep] = true
		hint := dep
		if main := groups[dep]; main != "" {
			hint = main
		}
		hints[hint] = true
		visit(dep)
	}
	delete(hints, root) // its own members are in its file (a lazy group): never a hint to itself
	result := make([]string, 0, len(hints))
	for name := range hints {
		if strings.HasPrefix(name, "./css/") {
			result = append(result, name)
			continue
		}
		result = append(result, "./"+name)
	}
	sort.Strings(result)
	return result
}

func inboxPreloadPrelude(names []string) []byte {
	if len(names) == 0 {
		return nil
	}
	data, _ := json.Marshal(names)
	return []byte(`for(const p of ` + string(data) + `){const l=document.createElement('link');if(p.endsWith('.css')){l.rel='preload';l.as='style'}else l.rel='modulepreload';l.href=new URL(p,import.meta.url);document.head.append(l);}` + "\n")
}

// Keep this helper's output out of app.js: only opening the lazy page starts
// these fetches, and every URL keeps the build-versioned bundle prefix.
func withInboxPreloads(name string, js []byte, hints []string) []byte {
	if strings.TrimSuffix(name, ".js") != "inbox_sidebar" {
		return js
	}
	return append(inboxPreloadPrelude(hints), js...)
}

// withPagePreloads puts a root's hints in front of its file; any other file is unchanged.
func withPagePreloads(name string, js []byte, hints map[string][]string) []byte {
	h := hints[name]
	if len(h) == 0 {
		return js
	}
	return append(inboxPreloadPrelude(h), js...)
}

func pagePreloadSourceMap(name string, data []byte, hints map[string][]string) ([]byte, error) {
	if len(hints[name]) == 0 {
		return data, nil
	}
	return preloadSourceMap(data)
}

func inboxPreloadSourceMap(name string, data []byte, hints []string) ([]byte, error) {
	if name != "inbox_sidebar.js" || len(hints) == 0 {
		return data, nil
	}
	return preloadSourceMap(data)
}

func preloadSourceMap(data []byte) ([]byte, error) {
	if len(data) == 0 {
		return data, nil
	}
	var source map[string]json.RawMessage
	if err := json.Unmarshal(data, &source); err != nil {
		return nil, err
	}
	var mappings string
	if err := json.Unmarshal(source["mappings"], &mappings); err != nil {
		return nil, fmt.Errorf("inbox preload mappings: %w", err)
	}
	source["mappings"], _ = json.Marshal(";" + mappings)
	return json.Marshal(source)
}
