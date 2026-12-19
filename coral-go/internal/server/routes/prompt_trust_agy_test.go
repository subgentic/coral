package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/store"
)

// Task #28085 (Security's 7 conditions on #28084): Antigravity CLI (agy) folder-trust menu
// golden tests — exact structure (1.3.5 capture), spoofed second heading, missing folder line
// (1.4.4 capture), wrong order, agy-only gate, sameFolder + foldertrust.Check, trustFolderCaller,
// server re-read with trust_changed, and arrow-navigation re-read before Enter (never a bare Enter).

const agyTrustFixtureFolder = "/private/tmp/q3484/untrusted"

var agySGRRe = regexp.MustCompile(`\x1b\[[0-9;]*m`)

func agyTrust135Screen(t *testing.T) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "ptymanager", "testdata", "screens", "agy", "1.3.5", "trust.ansi"))
	require.NoError(t, err)
	return agySGRRe.ReplaceAllString(string(raw), "")
}

func agyTrust144Screen(t *testing.T) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "ptymanager", "testdata", "agy_trust.txt"))
	require.NoError(t, err)
	return string(raw)
}

func agyTrustScreenFor(t *testing.T, folder string) string {
	t.Helper()
	return strings.ReplaceAll(agyTrust135Screen(t), agyTrustFixtureFolder, folder)
}

func TestAgyFolderTrustMenu_GoldenAndRejections(t *testing.T) {
	base := agyTrust135Screen(t)
	s, ok := parseAgentScreen(at.Agy, base)
	require.True(t, ok, "agy 1.3.5 trust screen parses")
	assert.True(t, s.Unnumbered)
	assert.False(t, s.Multi)
	assert.Equal(t, "Do you trust the contents of this project?", s.Question)
	require.Len(t, s.Options, 2)
	assert.Equal(t, "Yes, I trust this folder", s.Options[0].Label)
	assert.True(t, s.Options[0].Selected, "Yes is selected by default in agy")
	assert.Equal(t, "No, exit", s.Options[1].Label)
	assert.Equal(t, agyTrustFixtureFolder, s.TrustFolder, "1.3.5 shape reads folder from single Accessing workspace: heading")

	// Condition 1: agy only. The same agy screen on any other agent_type gets no folder.
	for _, agent := range []string{at.Claude, at.Codex, at.Gemini, at.Terminal, at.Pi, "", "unknown"} {
		if other, parsed := parseAgentScreen(agent, base); parsed {
			assert.Empty(t, other.TrustFolder, "agy trust folder must not be read for %q", agent)
		}
	}
	// And Claude's trust screen on agy gets no folder (different order and question).
	if cs, parsed := parseAgentScreen(at.Agy, claudeUnnumbered(t, "trust.txt")); parsed {
		assert.Empty(t, cs.TrustFolder, "Claude trust menu must not match on agy")
	}

	// Condition 1 & 7: wrong order, wrong labels, wrong question, third option, Codex menu -> never matched.
	noTrustFolder := func(name, screen string) {
		t.Helper()
		if got, parsed := parseAgentScreen(at.Agy, screen); parsed {
			assert.Empty(t, got.TrustFolder, name)
		}
	}
	swapped := strings.Replace(
		strings.Replace(
			strings.Replace(base, "> Yes, I trust this folder", "> TMP_OPT", 1),
			"  No, exit", "  Yes, I trust this folder", 1,
		),
		"> TMP_OPT", "> No, exit", 1,
	)
	noTrustFolder("wrong option order (No first, Yes second)", swapped)
	noTrustFolder("Codex trust labels", strings.Replace(base, "Yes, I trust this folder", "Trust and continue", 1))
	noTrustFolder("wrong Yes label", strings.Replace(base, "Yes, I trust this folder", "Yes, always trust this folder", 1))
	noTrustFolder("wrong No label", strings.Replace(base, "No, exit", "No", 1))
	noTrustFolder("wrong question", strings.Replace(base, "Do you trust the contents of this project?", "Do you trust this folder?", 1))
	noTrustFolder("extra words in question", strings.Replace(base, "Do you trust the contents of this project?", "Do you trust the contents of this project? Always?", 1))
	noTrustFolder("third option (trust all)", strings.Replace(base, "  No, exit\n", "  No, exit\n  Yes, trust all folders\n", 1))

	// Condition 2 & 7: spoofed second heading, missing folder line (1.4.4 capture and empty under heading),
	// Claude 2.1.353 heading, control chars in folder line -> fail closed (empty TrustFolder).
	noTrustFolder("spoofed second Accessing workspace: heading", "Accessing workspace:\n\n/Users/someone/elsewhere\n\n"+base)
	noTrustFolder("1.4.4 capture has no folder line", agyTrust144Screen(t))
	noTrustFolder("missing folder line between heading and question", strings.Replace(base, agyTrustFixtureFolder+"\n\n", "", 1))
	noTrustFolder("Claude 2.1.353 Trust this folder? heading is not accepted for agy", strings.Replace(base, "Accessing workspace:", "Trust this folder?", 1))
	noTrustFolder("control char in folder line", strings.Replace(base, agyTrustFixtureFolder, "/tmp/bad\x00dir", 1))
}

func TestAgyFolderTrust_OfferChecksAndArrowAnswer(t *testing.T) {
	const sid = "00000000-0000-0000-0000-00000000a671"
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	project := filepath.Join(home, "work", "project")
	require.NoError(t, os.MkdirAll(project, 0o755))
	if resolved, err := filepath.EvalSymlinks(project); err == nil {
		project = resolved
	}

	type env struct {
		base      string
		h         *SessionsHandler
		setScreen func(string)
		term      *mockSessionTerminal
	}
	setup := func(t *testing.T, agentType string, dirs ...string) env {
		t.Helper()
		workdir, worktree := project, ""
		if len(dirs) > 0 {
			workdir = dirs[0]
		}
		if len(dirs) > 1 {
			worktree = dirs[1]
		}
		server, handler, terminal, ss := setupSessionsTestServer(t)
		require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{
			SessionID: sid, AgentType: agentType, AgentName: "agy-trust", WorkingDir: workdir,
		}))
		if worktree != "" {
			require.NoError(t, ss.UpdateWorktreeInfo(context.Background(), sid, worktree, workdir))
		}
		terminal.addSession("agy-trust", "/tmp/test")
		fastPromptChecks(t)
		set := func(s string) {
			terminal.mu.Lock()
			terminal.outputs["agy-trust"] = s
			terminal.mu.Unlock()
		}
		return env{base: server.URL + "/api/sessions/live/agy-trust", h: handler, setScreen: set, term: terminal}
	}
	do := func(t *testing.T, req *http.Request, dash bool) *http.Response {
		t.Helper()
		if dash {
			req.Header.Set("Sec-Fetch-Site", "same-origin")
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		return resp
	}
	chatAs := func(t *testing.T, e env, agentType string, dash bool) (promptScreen, string) {
		t.Helper()
		req, err := http.NewRequest(http.MethodGet, e.base+"/chat?"+url.Values{"session_id": {sid}, "agent_type": {agentType}, "after": {"1"}}.Encode(), nil)
		require.NoError(t, err)
		resp := do(t, req, dash)
		defer resp.Body.Close()
		var reply struct {
			PromptOptions struct {
				promptScreen
				TrustFolderResolved string `json:"trust_folder_resolved"`
			} `json:"prompt_options"`
		}
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&reply))
		return reply.PromptOptions.promptScreen, reply.PromptOptions.TrustFolderResolved
	}
	answerAs := func(t *testing.T, e env, agentType string, n int, label, folder string, dash bool) (int, map[string]any) {
		t.Helper()
		payload := map[string]any{"n": n, "label": label, "session_id": sid, "agent_type": agentType}
		if folder != "" {
			payload["trust_folder"] = folder
		}
		b, _ := json.Marshal(payload)
		req, err := http.NewRequest(http.MethodPost, e.base+"/answer-prompt", bytes.NewReader(b))
		require.NoError(t, err)
		req.Header.Set("Content-Type", "application/json")
		resp := do(t, req, dash)
		defer resp.Body.Close()
		var body map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&body)
		return resp.StatusCode, body
	}

	t.Run("1.3.5 screen for session's own folder is offered with resolved path", func(t *testing.T) {
		e := setup(t, at.Agy)
		e.setScreen(agyTrustScreenFor(t, project))
		po, resolved := chatAs(t, e, at.Agy, true)
		assert.Equal(t, project, po.TrustFolder)
		assert.Equal(t, project, resolved)
		assert.True(t, po.TrustOffer)
		assert.Empty(t, po.TrustWhy)
	})

	t.Run("worktree and symlink spelling of session folder are offered with canonical resolved path", func(t *testing.T) {
		tree := filepath.Join(home, "work", "tree")
		require.NoError(t, os.MkdirAll(tree, 0o755))
		wantTree := tree
		if canonical, err := filepath.EvalSymlinks(tree); err == nil {
			wantTree = canonical
		}
		e := setup(t, at.Agy, project, tree)
		e.setScreen(agyTrustScreenFor(t, tree))
		po, resolved := chatAs(t, e, at.Agy, true)
		assert.True(t, po.TrustOffer)
		assert.Equal(t, wantTree, resolved)

		link := filepath.Join(home, "work", "link")
		require.NoError(t, os.Symlink(project, link))
		e2 := setup(t, at.Agy)
		e2.setScreen(agyTrustScreenFor(t, link))
		po2, resolved2 := chatAs(t, e2, at.Agy, true)
		assert.True(t, po2.TrustOffer)
		assert.Equal(t, link, po2.TrustFolder)
		assert.Equal(t, project, resolved2, "symlink resolves to canonical project path for grouping")
	})

	t.Run("1.4.4 capture (missing folder line) fails closed with plain explanation", func(t *testing.T) {
		e := setup(t, at.Agy)
		e.setScreen(agyTrust144Screen(t))
		po, resolved := chatAs(t, e, at.Agy, true)
		assert.Empty(t, po.TrustFolder)
		assert.Empty(t, resolved)
		assert.False(t, po.TrustOffer)
		assert.Contains(t, po.TrustWhy, "could not read which folder")
		code, body := answerAs(t, e, at.Agy, 1, "Yes, I trust this folder", project, true)
		assert.Equal(t, http.StatusConflict, code)
		assert.Equal(t, "trust_changed", body["code"])
		assert.Zero(t, e.term.enters["agy-trust"])
	})

	t.Run("spoofed second heading refuses offer and answer", func(t *testing.T) {
		e := setup(t, at.Agy)
		e.setScreen("Accessing workspace:\n\n" + filepath.Join(home, "work", "other") + "\n\n" + agyTrustScreenFor(t, project))
		po, _ := chatAs(t, e, at.Agy, true)
		assert.Empty(t, po.TrustFolder)
		assert.False(t, po.TrustOffer)
		assert.Contains(t, po.TrustWhy, "could not read which folder")
		code, body := answerAs(t, e, at.Agy, 1, "Yes, I trust this folder", project, true)
		assert.Equal(t, http.StatusConflict, code)
		assert.Equal(t, "trust_changed", body["code"])
		assert.Zero(t, e.term.enters["agy-trust"])
	})

	t.Run("wrapped folder joins up to 8 lines; 9+ lines fail closed as too long", func(t *testing.T) {
		deep := filepath.Join(home, "work", strings.Repeat("a-deep-folder-name-", 9), "member")
		require.NoError(t, os.MkdirAll(deep, 0o755))
		e := setup(t, at.Agy, deep)
		wrapAt := func(chunk int) (string, int) {
			var parts []string
			for rest := deep; rest != ""; {
				n := chunk
				if n > len(rest) {
					n = len(rest)
				}
				parts = append(parts, rest[:n])
				rest = rest[n:]
			}
			return strings.Replace(agyTrustScreenFor(t, deep), deep, strings.Join(parts, "\n"), 1), len(parts)
		}
		exact, over := 0, 0
		for n := 5; n < len(deep); n++ {
			lines := (len(deep) + n - 1) / n
			if lines == trustPathMaxLines {
				exact = n
			}
			if lines == trustPathMaxLines+1 {
				over = n
			}
		}
		require.NotZero(t, exact)
		require.NotZero(t, over)

		sExact, _ := wrapAt(exact)
		e.setScreen(sExact)
		po, _ := chatAs(t, e, at.Agy, true)
		assert.True(t, po.TrustOffer)
		assert.Equal(t, deep, po.TrustFolder)

		sOver, _ := wrapAt(over)
		eOver := setup(t, at.Agy, deep)
		eOver.setScreen(sOver)
		poOver, _ := chatAs(t, eOver, at.Agy, true)
		assert.False(t, poOver.TrustOffer)
		assert.Contains(t, poOver.TrustWhy, "too long to read")
	})

	t.Run("foldertrust.Check and sameFolder refuse unsafe or mismatched folders", func(t *testing.T) {
		hidden := filepath.Join(home, ".agy", "x")
		require.NoError(t, os.MkdirAll(hidden, 0o755))
		for name, folder := range map[string]string{
			"home":     home,
			"hidden":   hidden,
			"missing":  filepath.Join(home, "work", "gone"),
			"shared":   agyTrustFixtureFolder,
		} {
			e := setup(t, at.Agy, folder)
			e.setScreen(agyTrustScreenFor(t, folder))
			po, _ := chatAs(t, e, at.Agy, true)
			assert.False(t, po.TrustOffer, name)
			code, body := answerAs(t, e, at.Agy, 1, "Yes, I trust this folder", folder, true)
			assert.Equal(t, http.StatusConflict, code, name)
			assert.Equal(t, "trust_changed", body["code"], name)
			assert.Zero(t, e.term.enters["agy-trust"], name)
		}

		other := filepath.Join(home, "work", "other")
		require.NoError(t, os.MkdirAll(other, 0o755))
		e := setup(t, at.Agy, project)
		e.setScreen(agyTrustScreenFor(t, other))
		po, _ := chatAs(t, e, at.Agy, true)
		assert.Equal(t, other, po.TrustFolder)
		assert.False(t, po.TrustOffer)
		assert.Contains(t, po.TrustWhy, "not the one this agent was started in")
	})

	t.Run("Condition 4: non-dashboard caller is refused; changed folder at answer time returns trust_changed", func(t *testing.T) {
		e := setup(t, at.Agy)
		e.setScreen(agyTrustScreenFor(t, project))
		po, _ := chatAs(t, e, at.Agy, false)
		assert.Equal(t, project, po.TrustFolder)
		assert.False(t, po.TrustOffer)
		code, body := answerAs(t, e, at.Agy, 1, "Yes, I trust this folder", project, false)
		assert.Equal(t, http.StatusForbidden, code)
		assert.Equal(t, "not_the_person", body["code"])
		assert.Zero(t, e.term.enters["agy-trust"])

		other := filepath.Join(home, "work", "other2")
		require.NoError(t, os.MkdirAll(other, 0o755))
		e.setScreen(agyTrustScreenFor(t, other))
		code, body = answerAs(t, e, at.Agy, 1, "Yes, I trust this folder", project, true)
		assert.Equal(t, http.StatusConflict, code)
		assert.Equal(t, "trust_changed", body["code"])
		assert.Zero(t, e.term.enters["agy-trust"])
		assert.Empty(t, e.term.arrows["agy-trust"])
	})

	t.Run("Condition 1: Claude session with agy trust screen is never offered", func(t *testing.T) {
		e := setup(t, at.Claude)
		e.setScreen(agyTrustScreenFor(t, project))
		dash := httptest.NewRequest(http.MethodGet, "/chat", nil)
		dash = dash.WithContext(context.WithValue(dash.Context(), callerKindKey{}, callerDashCookie))
		s, parsed := parseAgentScreen(at.Agy, agyTrustScreenFor(t, project))
		require.True(t, parsed)
		ok, _ := e.h.trustVerdict(dash, sid, s)
		assert.False(t, ok, "store session is claude, not agy: trustVerdict must refuse")
	})

	t.Run("Condition 5: default highlight re-reads before Enter; moved highlight arrow-navigates Up to Yes; changed screen sends no Enter", func(t *testing.T) {
		// 5a: default highlight (Yes at option 1) re-reads screen, sends 0 arrows, sends Enter only after confirming Yes selected.
		e := setup(t, at.Agy)
		e.setScreen(agyTrustScreenFor(t, project))
		e.term.onEnter = func(string) { e.setScreen("Antigravity CLI ready\n") }
		code, body := answerAs(t, e, at.Agy, 1, "Yes, I trust this folder", project, true)
		assert.Equal(t, http.StatusOK, code, "%v", body)
		assert.Empty(t, e.term.arrows["agy-trust"])
		assert.Equal(t, 1, e.term.enters["agy-trust"])

		// 5b: highlight is currently on No, exit (option 2) -> must send 1 Up arrow, re-read to confirm Yes selected, then Enter.
		e2 := setup(t, at.Agy)
		noSelected := strings.Replace(agyTrustScreenFor(t, project), "> Yes, I trust this folder\n  No, exit", "  Yes, I trust this folder\n> No, exit", 1)
		e2.setScreen(noSelected)
		e2.term.onArrow = func(string) { e2.setScreen(agyTrustScreenFor(t, project)) }
		e2.term.onEnter = func(string) { e2.setScreen("Antigravity CLI ready\n") }
		code, body = answerAs(t, e2, at.Agy, 1, "Yes, I trust this folder", project, true)
		assert.Equal(t, http.StatusOK, code, "%v", body)
		assert.Equal(t, []string{"Up"}, e2.term.arrows["agy-trust"])
		assert.Equal(t, 1, e2.term.enters["agy-trust"])

		// 5c: highlight is on No, exit and arrow fails to move it -> 409 prompt_still_open, NEVER sends Enter.
		e3 := setup(t, at.Agy)
		e3.setScreen(noSelected)
		code, body = answerAs(t, e3, at.Agy, 1, "Yes, I trust this folder", project, true)
		assert.Equal(t, http.StatusConflict, code)
		assert.Equal(t, "prompt_still_open", body["code"])
		assert.Equal(t, []string{"Up"}, e3.term.arrows["agy-trust"])
		assert.Zero(t, e3.term.enters["agy-trust"], "must never press bare Enter when Yes is not confirmed selected")

		// 5d: screen shifts highlight to No between initial read and selectUnnumbered re-read -> NEVER sends bare Enter!
		e4 := setup(t, at.Agy)
		e4.setScreen(agyTrustScreenFor(t, project))
		reads := 0
		e4.term.onCapture = func(string) {
			reads++
			if reads == 1 {
				e4.setScreen(noSelected)
			}
		}
		code, body = answerAs(t, e4, at.Agy, 1, "Yes, I trust this folder", project, true)
		assert.Equal(t, http.StatusConflict, code)
		assert.Equal(t, "prompt_still_open", body["code"])
		assert.Zero(t, e4.term.enters["agy-trust"], "re-read caught selection moved away from Yes: no bare Enter")

		// 5e: No, exit (option 2) from default Yes highlight sends Down then Enter, even for untrustable folder.
		e5 := setup(t, at.Agy, home)
		e5.setScreen(agyTrustScreenFor(t, home))
		e5.term.onArrow = func(string) {
			e5.setScreen(strings.Replace(agyTrustScreenFor(t, home), "> Yes, I trust this folder\n  No, exit", "  Yes, I trust this folder\n> No, exit", 1))
		}
		e5.term.onEnter = func(string) { e5.setScreen("exited\n") }
		code, body = answerAs(t, e5, at.Agy, 2, "No, exit", home, true)
		assert.Equal(t, http.StatusOK, code, "%v", body)
		assert.Equal(t, []string{"Down"}, e5.term.arrows["agy-trust"])
		assert.Equal(t, 1, e5.term.enters["agy-trust"])
	})
}
