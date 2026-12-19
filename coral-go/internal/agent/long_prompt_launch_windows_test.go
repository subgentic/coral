//go:build windows

package agent

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/consoletest"
	"github.com/subgentic/coral/internal/psquote"
)

// The real thing, through Windows PowerShell 5.1: a prompt and a Codex developer_instructions value of
// 50 KB each (the first prompt of a big team) start the program. Before the fix Windows refused the line
// ("The filename or extension is too long"); now the program gets a short argument naming a file that
// holds the text exactly as it was meant to arrive, quotes and backslashes unescaped.
func TestHugePromptsStartTheProgramThroughPowerShell51(t *testing.T) {
	ps, err := exec.LookPath("powershell.exe")
	if err != nil {
		t.Skip("no Windows PowerShell")
	}
	t.Setenv("CORAL_SHELL", ps)
	prompt := strings.Repeat(`say "hi" to C:\dir\ and "a b\" -- `, 1600) // ~52 KB
	instr := strings.Repeat(`rule: it's "quoted" \ and long; `, 1700)    // ~54 KB

	files := &launchFiles{}
	line := "& " + psquote.Literal(os.Args[0]) + " --flag " + files.promptArg("hp", "11111111-2222-4333-8444-555555555555", "txt", "", prompt) +
		" -c " + files.promptArg("hi", "11111111-2222-4333-8444-555555555555", "md", "developer_instructions=", instr)
	line, err = files.done(line)
	require.NoError(t, err)
	defer func() {
		for _, p := range files.made {
			os.Remove(p)
		}
	}()
	file := filepath.Join(t.TempDir(), "launch.ps1")
	require.NoError(t, os.WriteFile(file, []byte(string(rune(0xfeff))+line+"\n"), 0o600))
	cmd := consoletest.HiddenCommand(ps, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file)
	cmd.Dir = filepath.Dir(file)
	cmd.Env = append(os.Environ(), argvEchoEnv+"=1")
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "%s", out)
	text := strings.ReplaceAll(string(out), "\r\n", "\n")
	assert.NotContains(t, text, "too long")
	require.Less(t, len(text), 2000, "the program got short arguments")
	m := regexp.MustCompile(`file ([^\n]+?\.(?:txt|md))\.`).FindAllStringSubmatch(text, -1)
	require.Len(t, m, 2, text)
	for i, want := range []string{prompt, instr} {
		b, err := os.ReadFile(m[i][1])
		require.NoError(t, err, fmt.Sprint(m[i][1]))
		assert.Equal(t, want, string(b), "the file holds the text as it was meant to arrive")
	}
}
