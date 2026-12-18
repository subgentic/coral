package frontend

import (
	"fmt"
	"io"
	"io/fs"
	"path"
	"runtime"
	"sort"
	"strings"
	"sync"

	"github.com/evanw/esbuild/pkg/api"
	"github.com/subgentic/coral/internal/safego"
)

// The lazy modules of the bundled family (#8670, plan (c) of #8663).
//
// app.js holds the startup graph, and every startup module's URL is a stub that re-exports the bundle's instance. A lazy module (one a
// tab or a dialog loads with importOnce when it is first used) was served as the original file, whose static imports are all startup modules:
// each of those was a request for a stub. A first visit to Workflows cost 21 stub requests, Analytics 12 (36 over the seven main tabs).
//
// Here a lazy module is built with its startup imports pointing straight at the bundle's instance: the output imports
// `{ m12$a as a } from './app.js'` (the modules app.js already runs) and nothing else, so the stubs are never requested. Its other lazy
// modules are still loaded the way they are today, with importOnce, one instance each.
//
// Modules that the same pages run on a first visit are built into ONE file (bundle_partition.go, task #27191). The file runs none of them when it is
// fetched: it registers a factory for each with importOnce, and a module runs on its first import, once, as a native module would (task #27434; running
// them all with the file ran modules nobody had asked for, task #27297). app.js names the file that holds each module, so importOnce fetches that file.
// A member's own URL is a stub that runs it in that file, so a module asked for by URL is the same instance. CORAL_NO_BUNDLE=1 turns all of this off
// with the rest of the family.

// LazyGroup is one merged file.
type LazyGroup struct {
	Main    string   // the file's name
	Members []string // the modules it holds
}

// notBundledLazy are files that are scripts, not modules the dashboard loads with importOnce: served as they are.
var notBundledLazy = map[string]bool{"theme_init.js": true, "sw_register.js": true, "sw.js": true}

// lazyModules lists the modules (paths under static/, at its top level) a lazy build covers: every .js file that is not a startup module, vendored,
// in a folder (the cloud pages' own entries) or one of notBundledLazy.
func lazyModules(static fs.FS, startup map[string]bool) []string {
	var out []string
	_ = fs.WalkDir(static, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if p != "." {
				return fs.SkipDir // the top level only
			}
			return nil
		}
		if strings.HasSuffix(p, ".js") && !strings.HasSuffix(p, ".min.js") && !startup[p] && !notBundledLazy[p] {
			out = append(out, p)
		}
		return nil
	})
	sort.Strings(out)
	return out
}

// startupStub is the source of a startup module's stub: its names re-exported, as live bindings, from the bundle's instance (see BuildBundle).
func startupStub(names []string, alias string, appURL string) string {
	if len(names) == 0 {
		return "export {};\n"
	}
	var s strings.Builder
	s.WriteString("export { ")
	for j, e := range names {
		if j > 0 {
			s.WriteString(", ")
		}
		fmt.Fprintf(&s, "%s$%s as %s", alias, e, e)
	}
	fmt.Fprintf(&s, " } from '%s';\n", appURL)
	return s.String()
}

// lazyPlugin resolves the imports of a lazy build: a startup module is the bundle's instance (its stub's source, with ./app.js left external),
// anything else is read from the static tree as in embeddedFiles.
func lazyPlugin(fsys fs.FS, startup map[string]bool, alias map[string]string, exports map[string][]string) api.Plugin {
	const ns, startupNS = "static", "startup"
	return api.Plugin{Name: "lazy-static", Setup: func(b api.PluginBuild) {
		b.OnResolve(api.OnResolveOptions{Filter: `.*`}, func(a api.OnResolveArgs) (api.OnResolveResult, error) {
			if a.Namespace == startupNS && a.Path == "./app.js" {
				return api.OnResolveResult{Path: "./app.js", External: true}, nil
			}
			if !strings.HasPrefix(a.Path, "./") && !strings.HasPrefix(a.Path, "../") {
				return api.OnResolveResult{}, fmt.Errorf("bundle: only relative imports are bundled, got %q (from %s)", a.Path, a.Importer)
			}
			dir := ""
			if a.Namespace == ns {
				dir = path.Dir(a.Importer)
			}
			name := path.Clean(path.Join(dir, a.Path))
			if strings.HasPrefix(name, "../") || name == ".." {
				return api.OnResolveResult{}, fmt.Errorf("bundle: %q leaves the static tree (from %s)", a.Path, a.Importer)
			}
			if startup[name] {
				return api.OnResolveResult{Path: name, Namespace: startupNS}, nil
			}
			return api.OnResolveResult{Path: name, Namespace: ns}, nil
		})
		b.OnLoad(api.OnLoadOptions{Filter: `.*`, Namespace: startupNS}, func(a api.OnLoadArgs) (api.OnLoadResult, error) {
			src := startupStub(exports[a.Path], alias[a.Path], "./app.js")
			return api.OnLoadResult{Contents: &src, Loader: api.LoaderJS}, nil
		})
		b.OnLoad(api.OnLoadOptions{Filter: `.*`, Namespace: ns}, func(a api.OnLoadArgs) (api.OnLoadResult, error) {
			f, err := fsys.Open(a.Path)
			if err != nil {
				return api.OnLoadResult{}, err
			}
			defer f.Close()
			data, err := io.ReadAll(f)
			if err != nil {
				return api.OnLoadResult{}, err
			}
			src := string(data)
			return api.OnLoadResult{Contents: &src, Loader: api.LoaderJS}, nil
		})
	}}
}

// lazyOutput is one lazy build's files: the module (named name) and its source map.
type lazyOutput struct{ js, mapFile []byte }

// buildLazy is how one lazy file is built: a variable so a test can make a build panic (TestALazyBuildThatPanicsIsSkipped).
var buildLazy = buildLazyFile

// buildLazyFile builds entry (source text) into the file name, with the options of the startup bundle's final build.
func buildLazyFile(static fs.FS, entry, name string, plugin api.Plugin) (lazyOutput, error) {
	res := api.Build(api.BuildOptions{
		Stdin:             &api.StdinOptions{Contents: entry, Sourcefile: name, Loader: api.LoaderJS, ResolveDir: "/"},
		Bundle:            true,
		Format:            api.FormatESModule,
		Target:            api.ESNext,
		Charset:           api.CharsetUTF8,
		LegalComments:     api.LegalCommentsInline,
		Outfile:           "/out/" + name,
		Write:             false,
		LogLevel:          api.LogLevelSilent,
		Plugins:           []api.Plugin{plugin},
		MinifyWhitespace:  true,
		MinifySyntax:      true,
		MinifyIdentifiers: true,
		Sourcemap:         api.SourceMapLinked,
		SourcesContent:    api.SourcesContentInclude,
	})
	if err := buildError(res); err != nil {
		return lazyOutput{}, err
	}
	var out lazyOutput
	for _, f := range res.OutputFiles {
		switch {
		case strings.HasSuffix(f.Path, ".js.map"):
			out.mapFile = f.Contents
		case strings.HasSuffix(f.Path, ".js"):
			out.js = f.Contents
		}
	}
	if len(out.js) == 0 {
		return lazyOutput{}, fmt.Errorf("bundle: esbuild produced no %s", name)
	}
	return out, nil
}

// reexport is the entry text that exposes module m's exports (a default one included) under their own names.
func reexport(m string, names []string) string {
	s := fmt.Sprintf("export * from './%s';\n", m)
	for _, n := range names {
		if n == "default" {
			s += fmt.Sprintf("export { default } from './%s';\n", m)
		}
	}
	return s
}

// buildLazyModules builds every lazy module of the family, with its groups, and returns the files to add to the bundle, the modules covered and the modules
// whose build failed (served as the original file: a lazy module that does not build must not take the dashboard's bundle down).
func buildLazyModules(static fs.FS, startup map[string]bool, alias map[string]string, exports map[string][]string, lazy []string, lazyExports map[string][]string) (files map[string][]byte, covered []string, skipped map[string]error, err error) {
	split, err := lazyPartition(static, lazy)
	if err != nil {
		return nil, nil, nil, err
	}
	groups := split.groups
	inGroup := map[string]bool{}
	for _, g := range groups {
		for _, m := range g.Members {
			inGroup[m] = true
		}
	}
	plugin := lazyPlugin(static, startup, alias, exports)
	hints := pagePreloads(static, split)

	type job struct {
		name  string // the file's own name
		entry string // its entry text
		group bool
	}
	var jobs []job
	for _, g := range groups {
		// Each member is only imported dynamically, so esbuild wraps it to run on the first call, not when the file is evaluated.
		var e, reg strings.Builder
		e.WriteString("import { registerLazy } from './import_once.js';\n")
		for i, m := range g.Members {
			if h := hints[m]; len(h) > 0 { // a page's entry asks for the page's other files and stylesheets as it is asked for
				fmt.Fprintf(&e, "export const r%d = () => {\n%sreturn import('./%s');\n};\n", i, preloadPrelude(h), m)
			} else {
				fmt.Fprintf(&e, "export const r%d = () => import('./%s');\n", i, m)
			}
			fmt.Fprintf(&reg, "%q: r%d, ", m, i)
		}
		fmt.Fprintf(&e, "registerLazy({ %s});\n", reg.String())
		jobs = append(jobs, job{name: g.Main, entry: e.String(), group: true})
	}
	for _, m := range lazy {
		if !inGroup[m] {
			jobs = append(jobs, job{name: m, entry: reexport(m, lazyExports[m])})
		}
	}

	files = map[string][]byte{}
	skipped = map[string]error{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, runtime.NumCPU())
	for _, j := range jobs {
		wg.Add(1)
		sem <- struct{}{}
		go func(j job) {
			defer safego.Recover("lazy-bundle") // a panic in a build is a module served as the original (below), not the server's end
			defer wg.Done()
			defer func() { <-sem }()
			out, e := buildLazy(static, j.entry, j.name, plugin)
			mu.Lock()
			defer mu.Unlock()
			if e != nil {
				skipped[j.name] = e
				return
			}
			out.js, out.mapFile, e = withPreloads(j.name, out.js, out.mapFile, hints)
			if e != nil {
				skipped[j.name] = e
				return
			}
			files[j.name] = out.js
			if len(out.mapFile) > 0 {
				files[j.name+".map"] = out.mapFile
			}
			if !j.group { // covered lists modules; a group's file is none
				covered = append(covered, j.name)
			}
		}(j)
	}
	wg.Wait()
	for _, j := range jobs {
		if _, built := files[j.name]; !built && skipped[j.name] == nil {
			skipped[j.name] = fmt.Errorf("bundle: the build of %s panicked", j.name)
		}
	}
	// A member's own URL is a stub that runs it in its group's file, so a member asked for by URL is the same instance.
	for _, g := range groups {
		if _, bad := skipped[g.Main]; bad {
			continue
		}
		for i, m := range g.Members {
			var out strings.Builder
			fmt.Fprintf(&out, "import { r%d as run } from './%s';\n", i, g.Main)
			if len(lazyExports[m]) == 0 {
				out.WriteString("await run();\nexport {};\n")
			} else {
				out.WriteString("const ns = await run();\nexport const { " + strings.Join(lazyExports[m], ", ") + " } = ns;\n")
			}
			files[m] = []byte(out.String())
			covered = append(covered, m)
		}
	}
	sort.Strings(covered)
	return files, covered, skipped, nil
}
