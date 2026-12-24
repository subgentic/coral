package executil

import (
	"fmt"
	"go/ast"
	"go/build"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
)

// A Coral with no console of its own (the tray's server, a scheduled task) gives every console program it starts a visible console window, unless the start says otherwise (#211, #383).
// In the updater and the routes that run it, and in the test helpers that start programs, each program started with exec.Command / exec.CommandContext must be assigned to a variable that the same function hides: HideWindow(cmd), or
// cmd.SysProcAttr set with HideWindow, CREATE_NO_WINDOW or DETACHED_PROCESS (executil.Command does it itself). A start that needs none says why with a trailing "consoletest:allow <reason>" comment on its line.
// The agent CLI starts are checked by nocwd_lint_test.go. internal/dropbox is in the list since task #28962: its MachineID started reg.exe with a visible window every five minutes.
// The rest of the product code is held by TestNoNewUnhiddenProgramStartAnywhere below.
var consoleLintedDirs = []string{"server/routes", "updater", "linktest", "startup/locktest", "dropbox"}

func TestWindowsProgramStartsInTheUpdaterAndItsCallersAreHidden(t *testing.T) {
	ctxt := build.Default
	ctxt.GOOS = "windows"
	for _, rel := range consoleLintedDirs {
		root := filepath.Join("..", filepath.FromSlash(rel))
		err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			if ok, err := ctxt.MatchFile(filepath.Dir(path), d.Name()); err != nil || !ok {
				return nil // not compiled on Windows
			}
			found, err := unhiddenStarts(path, nil)
			for _, f := range found {
				t.Error(f.msg)
			}
			return err
		})
		if err != nil {
			t.Fatalf("%s: %v", rel, err)
		}
	}
}

// unhiddenStart is one program start that its function does not hide: the function, and the line to print.
type unhiddenStart struct{ fn, msg string }

// unhiddenStarts is the check on one Go file (src as go/parser takes it: nil reads the file at path): each program start that its function does not hide.
func unhiddenStarts(path string, src any) ([]unhiddenStart, error) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, path, src, parser.ParseComments)
	if err != nil {
		return nil, err
	}
	var found []unhiddenStart
	allowed := map[int]bool{}
	for _, cg := range f.Comments {
		for _, c := range cg.List {
			if strings.Contains(c.Text, "consoletest:allow ") {
				allowed[fset.Position(c.Pos()).Line] = true
			}
		}
	}
	for _, decl := range f.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Body == nil {
			continue
		}
		hidden := map[string]bool{}         // the command variables this function hides
		bound := map[*ast.CallExpr]string{} // exec calls assigned to a variable, by that variable
		var starts []*ast.CallExpr
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.CallExpr:
				if isExecStart(n) && !allowed[fset.Position(n.Pos()).Line] {
					starts = append(starts, n)
				}
				if calledName(n) == "HideWindow" && len(n.Args) == 1 { // HideWindow(cmd), executil.HideWindow(cmd)
					if v, ok := n.Args[0].(*ast.Ident); ok {
						hidden[v.Name] = true
					}
				}
			case *ast.AssignStmt:
				for i, lhs := range n.Lhs {
					if i < len(n.Rhs) {
						if c, ok := n.Rhs[i].(*ast.CallExpr); ok && isExecStart(c) {
							if v, ok := lhs.(*ast.Ident); ok {
								bound[c] = v.Name
							}
						}
					}
					// cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: ... DETACHED_PROCESS / CREATE_NO_WINDOW, or HideWindow: true}
					if v := sysProcAttrOwner(lhs); v != "" && mentionsNoWindow(n.Rhs) {
						hidden[v] = true
					}
				}
			}
			return true
		})
		for _, c := range starts {
			if v := bound[c]; v == "" {
				found = append(found, unhiddenStart{fn.Name.Name, fmt.Sprintf("%s: %s starts a program with exec.Command that is not assigned to a variable, so its console window cannot be hidden: assign it and executil.HideWindow it, or use executil.Command", fset.Position(c.Pos()), fn.Name.Name)})
			} else if !hidden[v] {
				found = append(found, unhiddenStart{fn.Name.Name, fmt.Sprintf("%s: %s starts %s with exec.Command and never hides its console window: executil.HideWindow(%s), or executil.Command", fset.Position(c.Pos()), fn.Name.Name, v, v)})
			}
		}
	}
	return found, nil
}

// knownUnhiddenStarts is every program start outside consoleLintedDirs that the check above would refuse today, by file and function (task #28962's audit of internal/, pkg/ and cmd/).
// Most cannot show a window: a branch that runs only on macOS or Linux, a command-line tool that has its own console, a start its caller hides, a test helper. They are listed, not
// judged: a start that is not here fails the test below, so a new one is hidden (executil.Command or executil.HideWindow) or says why not with "consoletest:allow <reason>". When one
// of these is fixed or allowed, its entry goes: the test fails on an entry that no longer matches.
var knownUnhiddenStarts = map[string]int{
	"cmd/coral-board/state.go getParentPID":               1,
	"cmd/coral-board/state.go resolveSessionName":         1,
	"cmd/coral-tray/main.go launchCoralApp":               1,
	"cmd/coral-tray/main.go main":                         1,
	"cmd/coral-tray/main.go systemEventsRaise":            1,
	"cmd/launch-coral/main.go openAgentTerminal":          2,
	"cmd/mock-agent/codex_rollout.go runScriptedCommand":  1,
	"cmd/mock-agent/control.go uploadControl":             1,
	"cmd/mock-agent/dialogs.go runStranger":               1,
	"cmd/mock-agent/hooks.go fireResult":                  1,
	"cmd/mock-agent/main.go post":                         1,
	"cmd/mock-agent/main.go readMessages":                 1,
	"cmd/mock-agent/mockbash.go runMockBash":              1,
	"cmd/mock-agent/script.go startScript":                1,
	"cmd/submit-review-check/rules.go runTestguardWith":   1,
	"cmd/submit-review-check/rules.go sourceReaderTests":  1,
	"cmd/submit-review-check/rules.go submitTestChecks":   1,
	"internal/executil/editor.go editorCommand":           4,
	"internal/gdocsync/keychain.go LoadCreds":             1,
	"internal/gdocsync/keychain.go StoreCreds":            1,
	"internal/healthcheck/run.go Run":                     1,
	"internal/heavy/client.go SSHTransport":               1,
	"internal/opencode/owner.go run":                      1,
	"internal/opencode/version.go DetectVersion":          1,
	"internal/ptymanager/tmux_redraw.go Redraw":           1,
	"internal/resources/cleanup.go RunCleanup":            2,
	"internal/resources/stats.go realSSH":                 1,
	"internal/shellscript/shellscript_windows.go Command": 1,
	"internal/startup/temp_sweep.go runningCommandLines":  1,
	"internal/testtemp/indir.go InDir":                    1,
	"internal/testtemp/testtemp.go pinGoTool":             1,
	"internal/tmux/exec.go runOnSocket":                   1,
	"internal/tmux/panes.go listPanesOnSocket":            1,
	"internal/tmux/panes.go paneSnapshot":                 1,
	"internal/tmux/private.go privateTmux":                1,
	"internal/tmux/prompt.go loadPromptBuffer":            1,
	"internal/tmux/tmux_bin.go tmuxFromLoginShell":        1,
}

func TestNoNewUnhiddenProgramStartAnywhere(t *testing.T) {
	ctxt := build.Default
	ctxt.GOOS = "windows"
	linted := map[string]bool{}
	for _, rel := range consoleLintedDirs {
		linted["../../internal/"+rel] = true
	}
	got := map[string]int{}
	first := map[string]string{}
	for _, top := range []string{"internal", "pkg", "cmd"} {
		root := filepath.Join("..", "..", top)
		err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				if linted[filepath.ToSlash(path)] {
					return filepath.SkipDir // held to the strict rule by the test above
				}
				return nil
			}
			if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return nil
			}
			if ok, err := ctxt.MatchFile(filepath.Dir(path), d.Name()); err != nil || !ok {
				return nil // not compiled on Windows
			}
			found, err := unhiddenStarts(path, nil)
			for _, f := range found {
				key := strings.TrimPrefix(filepath.ToSlash(path), "../../") + " " + f.fn
				got[key]++
				if first[key] == "" {
					first[key] = f.msg
				}
			}
			return err
		})
		if err != nil {
			t.Fatalf("%s: %v", top, err)
		}
	}
	for key, n := range got {
		if n > knownUnhiddenStarts[key] {
			t.Errorf("a program start whose console window is not hidden (%d in %s, %d known): %s", n, key, knownUnhiddenStarts[key], first[key])
		}
	}
	for key, n := range knownUnhiddenStarts {
		if got[key] < n {
			t.Errorf("knownUnhiddenStarts lists %d for %q and the code has %d: lower or remove the entry, so the next one there is caught", n, key, got[key])
		}
	}
}

// The check itself, on internal/dropbox's MachineID as it was and as it is (task #28962): the old line, reg.exe through a plain exec.Command, is refused; the same start through
// executil.Command passes, and so does the macOS line with its reason.
func TestTheConsoleCheckRefusesDropboxsOldRegStart(t *testing.T) {
	const head = "package dropbox\n\nfunc MachineID() (string, error) {\n"
	const tail = "\treturn string(out), err\n}\n"
	old := head + "\tout, err := exec.Command(\"reg.exe\", \"query\", `HKLM\\SOFTWARE\\Microsoft\\Cryptography`, \"/v\", \"MachineGuid\").Output()\n" + tail
	found, err := unhiddenStarts("callback.go", old)
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 1 || found[0].fn != "MachineID" || !strings.Contains(found[0].msg, "not assigned to a variable") {
		t.Fatalf("the plain exec.Command start of reg.exe is refused once, in MachineID: %+v", found)
	}
	for name, line := range map[string]string{
		"executil.Command": "\tout, err := executil.Command(ctx, \"reg.exe\", \"query\").Output()\n",
		"allowed":          "\tout, err := exec.Command(\"/usr/sbin/ioreg\", \"-rd1\").Output() // consoletest:allow macOS only\n",
	} {
		found, err := unhiddenStarts("callback.go", head+line+tail)
		if err != nil {
			t.Fatal(err)
		}
		if len(found) != 0 {
			t.Errorf("%s passes: %+v", name, found)
		}
	}
	var dropbox bool
	for _, d := range consoleLintedDirs {
		dropbox = dropbox || d == "dropbox"
	}
	if !dropbox {
		t.Error("internal/dropbox is held to the strict rule")
	}
}

func isExecStart(c *ast.CallExpr) bool {
	sel, ok := c.Fun.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	x, ok := sel.X.(*ast.Ident)
	return ok && x.Name == "exec" && (sel.Sel.Name == "Command" || sel.Sel.Name == "CommandContext")
}

// calledName is the name of the function a call calls: f(...) or pkg.f(...).
func calledName(c *ast.CallExpr) string {
	switch f := c.Fun.(type) {
	case *ast.Ident:
		return f.Name
	case *ast.SelectorExpr:
		return f.Sel.Name
	}
	return ""
}

// sysProcAttrOwner is "cmd" for the left side cmd.SysProcAttr or cmd.SysProcAttr.CreationFlags.
func sysProcAttrOwner(e ast.Expr) string {
	var sawAttr bool
	for {
		sel, ok := e.(*ast.SelectorExpr)
		if !ok {
			break
		}
		if sel.Sel.Name == "SysProcAttr" {
			sawAttr = true
		}
		e = sel.X
	}
	if id, ok := e.(*ast.Ident); ok && sawAttr {
		return id.Name
	}
	return ""
}

// mentionsNoWindow: the expressions name HideWindow, CREATE_NO_WINDOW or DETACHED_PROCESS (as a field, a constant or windows.CREATE_NO_WINDOW).
func mentionsNoWindow(exprs []ast.Expr) bool {
	found := false
	for _, e := range exprs {
		ast.Inspect(e, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.Ident:
				found = found || n.Name == "HideWindow" || n.Name == "CREATE_NO_WINDOW" || n.Name == "DETACHED_PROCESS"
			case *ast.SelectorExpr:
				found = found || n.Sel.Name == "CREATE_NO_WINDOW" || n.Sel.Name == "DETACHED_PROCESS"
			}
			return true
		})
	}
	return found
}
