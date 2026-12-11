package routes

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// routekitIdentitySetters are routekit's names that set who a caller is, or the Hub owner state that decides it: the
// functions that write it and the package variables a caller could assign. Security's review of task #25654: they are
// exported only so routes can wire them, so no area package that leaves routes (slice 3, task #25656) may name them.
var routekitIdentitySetters = map[string]bool{
	"WithActor": true, "AdoptOwnerFromRequest": true,
	"SetHubOwnerLabel": true, "SetHubOwnerRecord": true, "SetHubLinkAdded": true, "SetHubLinkAdopt": true,
	"ArmOwnerAdoption": true, "TakeOwnerArm": true, "ForgetOwnerStamps": true,
	"HubOwnerLabel": true, "HubOwnerRecord": true, "HubLinkAdded": true, "HubLinkAdopt": true, "HubLinkIDOf": true,
	"HubOwnerAdopt": true, "OwnerArm": true, "OwnerNow": true, "OwnerStamps": true, "OwnerRefusals": true,
}

const routekitImportPath = "github.com/subgentic/coral/internal/server/routes/routekit"

// routekitTestImportPath is the one door an area package's tests have to who is calling (routekittest.WithActor): test files only.
const routekitTestImportPath = routekitImportPath + "/routekittest"

// Only routes (and routekit itself) may name routekit's identity setters; every other package in internal/server,
// tests included, reads who is calling through the checks (HumanInputCaller, CallerActor, …) and never sets it.
// An area package's test may set the caller through routekittest, which no file but a _test.go file may import.
func TestOnlyRoutesNamesRoutekitsIdentitySetters(t *testing.T) {
	root, err := filepath.Abs("..") // internal/server
	if err != nil {
		t.Fatal(err)
	}
	here, _ := filepath.Abs(".")
	kit := filepath.Join(here, "routekit")
	var found []string
	err = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if path == kit || d.Name() == "testdata" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") {
			return nil
		}
		f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, path)
		for _, im := range f.Imports {
			if p, _ := strconv.Unquote(im.Path.Value); p == routekitTestImportPath && !strings.HasSuffix(path, "_test.go") {
				found = append(found, filepath.ToSlash(rel)+": imports routekittest outside a test")
			}
		}
		if filepath.Dir(path) == here {
			return nil
		}
		f, err = parser.ParseFile(token.NewFileSet(), path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		name := ""
		for _, im := range f.Imports {
			if p, _ := strconv.Unquote(im.Path.Value); p == routekitImportPath {
				name = "routekit"
				if im.Name != nil {
					name = im.Name.Name
				}
			}
		}
		if name == "" {
			return nil
		}
		ast.Inspect(f, func(n ast.Node) bool {
			if sel, ok := n.(*ast.SelectorExpr); ok {
				if id, ok := sel.X.(*ast.Ident); ok && id.Name == name && routekitIdentitySetters[sel.Sel.Name] {
					found = append(found, filepath.ToSlash(rel)+": routekit."+sel.Sel.Name)
				}
			}
			return true
		})
		if name == "." {
			found = append(found, filepath.ToSlash(rel)+": dot-imports routekit")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(found)
	for _, f := range found {
		t.Errorf("%s: an area package must not set who a caller is; keep it in routes (Security, task #25654)", f)
	}
}
