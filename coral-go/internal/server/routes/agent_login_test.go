package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// loginScreenTerminal is the mock terminal with a screen the test sets.
type loginScreenTerminal struct {
	*mockSessionTerminal
	mu     sync.Mutex
	screen string
	reads  int
}

func (s *loginScreenTerminal) AgentScreen(context.Context, string, string, string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reads++
	return s.screen, nil
}

func (s *loginScreenTerminal) set(screen string) {
	s.mu.Lock()
	s.screen = screen
	s.mu.Unlock()
}

func corpusScreen(t *testing.T, cli, version, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "ptymanager", "testdata", "screens", cli, version, name))
	require.NoError(t, err)
	return sgrStrip(string(b))
}

// sgrStrip drops colour codes: the gate's screen read is plain text (capture-pane -p).
func sgrStrip(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == 0x1b && i+1 < len(s) && s[i+1] == '[' {
			j := i + 2
			for j < len(s) && (s[j] >= '0' && s[j] <= '9' || s[j] == ';' || s[j] == ':') {
				j++
			}
			if j < len(s) && s[j] == 'm' {
				i = j
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// #3830: a Claude agent waiting for a sign-in. Before it has a transcript, its login screen says
// so; after, the transcript's API error does (the screen is no longer read). The chat reply
// carries needs_login and never the usage-limit notice while a login is pending, even with
// "usage limit" in the terminal's last lines (the old check fired on exactly that); the
// session's state is a request of kind login. A rate_limit error gives the CLI's own message.
func TestClaudeNeedsLoginAndUsageLimit(t *testing.T) {
	projects := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", projects)
	server, h, mock, ss := setupSessionsTestServer(t)
	term := &loginScreenTerminal{mockSessionTerminal: mock}
	h.terminal = term
	ctx := context.Background()
	sid := "eeeeeeee-3830-4000-8000-000000000001"
	name := naming.SessionName("claude", sid)
	require.NoError(t, ss.RegisterLiveSession(ctx, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "signin", WorkingDir: "/tmp/project"}))
	// The terminal's log mentions a usage limit (the login method menu's own words are near it).
	require.NoError(t, os.WriteFile(naming.LogFile(h.cfg.LogDir, "claude", sid),
		[]byte("Claude account with subscription \u00b7 Pro, Max, Team, or Enterprise\nWhen a usage limit stops your session...\n"), 0o600))

	type chatReply struct {
		NeedsLogin  bool    `json:"needs_login"`
		LoginReason *string `json:"login_reason"`
		LimitNotice string  `json:"limit_notice"`
	}
	chat := func() chatReply {
		t.Helper()
		h.loginScreens = loginScreens{} // a fresh screen read each time
		resp, err := http.Get(server.URL + "/api/sessions/live/" + name + "/chat?session_id=" + sid + "&agent_type=claude&working_directory=/tmp/project&after=0&limit=10")
		require.NoError(t, err)
		defer resp.Body.Close()
		require.Equal(t, http.StatusOK, resp.StatusCode)
		var r chatReply
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&r))
		return r
	}
	state := func() SessionState {
		h.loginScreens = loginScreens{}
		return h.deriveSingleSessionState(ctx, sid, 0)
	}

	// No transcript: the screen decides. The OAuth step and the login method menu are logins.
	for _, screen := range []string{"login_oauth_code.ansi", "login_method.ansi"} {
		term.set(corpusScreen(t, "claude", "2.1.301", screen))
		r := chat()
		assert.True(t, r.NeedsLogin, screen)
		assert.Empty(t, r.LimitNotice, "%s: no usage-limit notice on a login screen", screen)
		st := state()
		assert.True(t, st.NeedsLogin && st.NeedsInput, screen)
		assert.Equal(t, "login", st.WaitingKind, screen)
	}
	term.set(corpusScreen(t, "claude", "2.1.300", "idle.ansi"))
	r := chat()
	assert.False(t, r.NeedsLogin, "an idle screen")
	assert.Empty(t, r.LimitNotice, "\"usage limit\" in the terminal's text is not the CLI's limit error")
	assert.False(t, state().NeedsLogin)

	// The transcript: the CLI's authentication error (the captured 2.1.301 lines).
	fixture, err := os.ReadFile(filepath.Join("..", "..", "jsonl", "testdata", "claude-2.1.301", "auth_invalid_api_key.jsonl"))
	require.NoError(t, err)
	dir := filepath.Join(projects, "-tmp-project")
	require.NoError(t, os.MkdirAll(dir, 0o700))
	transcript := filepath.Join(dir, sid+".jsonl")
	require.NoError(t, os.WriteFile(transcript, fixture, 0o600))
	term.set(corpusScreen(t, "claude", "2.1.301", "login_oauth_code.ansi"))
	reads := term.reads
	r = chat()
	assert.True(t, r.NeedsLogin)
	require.NotNil(t, r.LoginReason)
	assert.Equal(t, "Invalid API key \u00b7 Fix external API key", *r.LoginReason)
	assert.Empty(t, r.LimitNotice)
	st := state()
	assert.True(t, st.NeedsLogin)
	assert.Equal(t, "Invalid API key \u00b7 Fix external API key", st.WaitingSummary)
	assert.Equal(t, reads, term.reads, "with a transcript, the screen is not read")

	appendLine := func(line string) {
		f, err := os.OpenFile(transcript, os.O_APPEND|os.O_WRONLY, 0o600)
		require.NoError(t, err)
		_, err = f.WriteString(line + "\n")
		require.NoError(t, err)
		require.NoError(t, f.Close())
	}
	// The user signed in and wrote again: cleared.
	appendLine(`{"type":"user","message":{"role":"user","content":"hello"},"timestamp":"2026-10-16T10:12:00.000Z"}`)
	r = chat()
	assert.False(t, r.NeedsLogin)
	assert.Nil(t, r.LoginReason)
	assert.False(t, state().NeedsLogin)

	// #26440: the CLI refuses a message to a session another Claude account started. Coral says so in its own words; the next message clears it.
	appendLine(`{"type":"assistant","isApiErrorMessage":true,"message":{"role":"assistant","content":[{"type":"text","text":"This session belongs to another account, so nothing was sent. Send a message to choose which account to use."}]},"timestamp":"2026-10-16T10:12:00.500Z"}`)
	r = chat()
	assert.True(t, r.NeedsLogin, "the other-account refusal is a wait on the person")
	require.NotNil(t, r.LoginReason)
	assert.Equal(t, otherAccountReason, *r.LoginReason)
	assert.Equal(t, otherAccountReason, state().WaitingSummary)
	appendLine(`{"type":"user","message":{"role":"user","content":"test"},"timestamp":"2026-10-16T10:12:00.700Z"}`)
	assert.False(t, chat().NeedsLogin, "the person chose and wrote again: cleared")

	// #26465: the account menu on the screen, with a transcript present and no turn open: the same card, from the screen. The screen changing clears it.
	appendLine(`{"type":"user","message":{"role":"user","content":"again"},"timestamp":"2026-10-16T10:12:02.000Z"}`)
	term.set("\n  This session belongs to another account\n\n  Started as    b@example.com (Example Org)\n  Logged in as  a@example.com (Example Org)\n\n  ❯ Exit Claude Code\n    Change login\n    Copy to a@example.com (Example Org) and continue\n    Continue, and don't ask again for b@example.com (Example Org) → a@example.com (Example Org)\n\n\n  enter to confirm · esc to exit\n")
	r = chat()
	assert.True(t, r.NeedsLogin, "the account menu is a wait on the person")
	require.NotNil(t, r.LoginReason)
	assert.Equal(t, otherAccountReason, *r.LoginReason)
	st = state()
	assert.True(t, st.NeedsLogin && st.NeedsInput)
	assert.Equal(t, "login", st.WaitingKind)
	term.set(corpusScreen(t, "claude", "2.1.300", "idle.ansi"))
	assert.False(t, chat().NeedsLogin, "the screen moved on: cleared")

	// A reply that talks about limits and /login is neither.
	appendLine(`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"You've hit your usage limit? Please run /login."}]},"timestamp":"2026-10-16T10:12:01.000Z"}`)
	r = chat()
	assert.False(t, r.NeedsLogin)
	assert.Empty(t, r.LimitNotice)

	// The CLI's rate-limit error: the notice is its own message.
	limit := strings.Replace(strings.Replace(strings.Split(strings.TrimSpace(string(fixture)), "\n")[1],
		`"error":"authentication_failed"`, `"error":"rate_limit"`, 1),
		"Invalid API key \u00b7 Fix external API key", "You've hit your limit \u00b7 resets 3pm (UTC)", 1)
	appendLine(limit)
	r = chat()
	assert.False(t, r.NeedsLogin)
	assert.Equal(t, "You've hit your limit \u00b7 resets 3pm (UTC)", r.LimitNotice)
	assert.False(t, state().NeedsInput, "a usage limit is not a request")
}

// #3830: Codex's limit notice is its exact message at the end of the terminal; its idle screen's
// "You have 1 usage limit reset available" (a real 0.155.1 capture) is not one.
func TestCodexUsageLimitText(t *testing.T) {
	idle := strings.Split(strings.TrimRight(corpusScreen(t, "codex", "0.155.1", "idle.ansi"), "\n"), "\n")
	require.Contains(t, strings.Join(idle, "\n"), "usage limit reset available", "the capture has the near miss")
	assert.Empty(t, codexLimitText(map[string]any{"recent_lines": idle}))
	hit := append(append([]string{}, idle...), "\u25a0 You've hit your usage limit. Upgrade to Plus to continue using Codex.", "")
	assert.Equal(t, "You've hit your usage limit. Upgrade to Plus to continue using Codex.", codexLimitText(map[string]any{"recent_lines": hit}))
	old := append(append([]string{}, hit...), strings.Split(strings.Repeat("more output\n", codexLimitLines), "\n")...)
	assert.Empty(t, codexLimitText(map[string]any{"recent_lines": old}), "scrolled away once Codex runs again")
	assert.Equal(t, "Claude AI usage limit reached", claudeLimitText("Claude AI usage limit reached|1760000000"))
}

// #4578: Antigravity's rate-limit and quota detection: CLI signals (events, transcript) over screen text,
// real agy 1.4.2 wording, near-misses on idle ignored, and old output scrolled away.
func TestAgyUsageLimitText(t *testing.T) {
	_, h, _, _ := setupSessionsTestServer(t)
	const sid = "00000000-0000-4000-8000-000000004578"

	// 1. Screen fallback with real agy 1.4.2 wording
	idle := []string{
		"Antigravity CLI 1.4.2",
		"user@example.com (Google AI Pro)",
		"Gemini 3.8 Flash (High)",
		"? for shortcuts · View model quota usage", // near miss on idle screen
		"Quota available: 100%",                    // near miss
	}
	assert.Empty(t, h.usageLimitText(at.Agy, "", "", map[string]any{"recent_lines": idle}))

	hitQuota := append(append([]string{}, idle...), "● You have exhausted your quota on this model", "")
	assert.Equal(t, "You have exhausted your quota on this model", h.usageLimitText(at.Agy, "", "", map[string]any{"recent_lines": hitQuota}))

	hitResource := append(append([]string{}, idle...), "Resource has been exhausted (e.g. check quota)", "")
	assert.Equal(t, "Resource has been exhausted (e.g. check quota)", h.usageLimitText(at.Agy, "", "", map[string]any{"recent_lines": hitResource}))

	hitRate := append(append([]string{}, idle...), "Rate limit reached. Please wait a few moments before trying again.", "")
	assert.Equal(t, "Rate limit reached. Please wait a few moments before trying again.", h.usageLimitText(at.Agy, "", "", map[string]any{"recent_lines": hitRate}))

	// Scrolled away past limit lines
	old := append(append([]string{}, hitQuota...), strings.Split(strings.Repeat("more work\n", agyLimitLines+2), "\n")...)
	assert.Empty(t, h.usageLimitText(at.Agy, "", "", map[string]any{"recent_lines": old}))

	// 2. CLI signal over screen: Stop event with termination reason takes priority
	_, err := h.ts.InsertAgentEvent(context.Background(), &store.AgentEvent{
		AgentName: "dev",
		SessionID: &[]string{sid}[0],
		EventType: "stop",
		Summary:   "Agent stopped: quota_exceeded",
	})
	require.NoError(t, err)
	// Screen has nothing about quota, but event signal reports the limit
	assert.Equal(t, "You have exhausted your quota on this model.", h.usageLimitText(at.Agy, sid, "", map[string]any{"recent_lines": idle}))

	// Stop event with resource_exhausted
	_, err = h.ts.InsertAgentEvent(context.Background(), &store.AgentEvent{
		AgentName: "dev",
		SessionID: &[]string{sid}[0],
		EventType: "stop",
		Summary:   "Agent stopped: resource_exhausted",
	})
	require.NoError(t, err)
	assert.Equal(t, "Resource has been exhausted (e.g. check quota).", h.usageLimitText(at.Agy, sid, "", map[string]any{"recent_lines": idle}))
}

// A CLI's message is capped before the dashboard shows it, without splitting a character.
func TestCapCLIText(t *testing.T) {
	assert.Equal(t, "Please run /login", capCLIText("Please run /login"))
	long := strings.Repeat("a", maxCLIText-1) + "\u00b7 and more"
	got := capCLIText(long)
	assert.Equal(t, strings.Repeat("a", maxCLIText-1), got)
	assert.True(t, utf8.ValidString(got))
	assert.Len(t, capCLIText(strings.Repeat("b", 5000)), maxCLIText)
}

// #5229: the quota notice of the real Antigravity v1.4.2 CLI (a peek of an agent that had used up its quota): it starts with ⚠, the reset time wraps onto the next line, and
// the feedback survey and the status line follow it. The Error ID is zeroed.
func TestAgyQuotaNoticeFromTheLiveScreen(t *testing.T) {
	h := &SessionsHandler{}
	screen := []string{
		"● Ran 62 commands (+60 · coral-board read --id 1 2>&1 || true) (ctrl+o to expand)",
		"",
		"⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in",
		"103h13m54s.",
		"Error ID: 00000000-0000-0000-0000-000000000000-0000",
		"",
		" How's the CLI experience so far? Help us improve:",
		" [1] Good  [2] Fine  [3] Bad  [0] Skip",
		"",
		"? for shortcuts                                                           Gemini 3.8 Flash · high",
	}
	got := h.usageLimitText(at.Agy, "", "", map[string]any{"recent_lines": screen})
	assert.Equal(t, "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 103h13m54s.", got)
	// The same notice at a wide width, on one line.
	wide := append([]string{}, screen...)
	wide[2] = "⚠ Individual quota reached. Resets in 103h13m54s."
	wide = append(wide[:3], wide[4:]...)
	assert.Equal(t, "Individual quota reached. Resets in 103h13m54s.", h.usageLimitText(at.Agy, "", "", map[string]any{"recent_lines": wide}))
	// Nothing about a quota: no notice.
	assert.Empty(t, h.usageLimitText(at.Agy, "", "", map[string]any{"recent_lines": []string{"● Done.", "", "> ", "? for shortcuts      Gemini 3.8 Flash · high"}}))
}

// #11084: Pi signed in with a Claude plan is refused with a 400 ("Third-party apps now draw from your extra usage"). The lines are the operator's screenshot of the Pi pane, wrapped at the pane's width: a hyphenated
// word ("Third-" / "party") and the sentence are cut across lines.
var piExtraUsagePane = []string{
	"> hello",
	"",
	"Error: 400",
	`{"type":"error","error":{"type":"invalid_request_error","message":"Third-`,
	"party apps now draw from your extra usage, not your plan limits. Add more",
	"at claude.ai/settings/usage and keep",
	`going."},"request_id":"req_011CgX6UD8Z6cAfMi1MWibgE"}`,
	"",
}

func TestPiExtraUsageNotice(t *testing.T) {
	got := piLimitText(map[string]any{"recent_lines": piExtraUsagePane})
	assert.Contains(t, got, "claude.ai/settings/usage", "it names the three ways forward: extra usage, an API key, another provider")
	assert.Contains(t, got, "ANTHROPIC_API_KEY")
	assert.Contains(t, got, "--model provider/id")
	assert.NotContains(t, got, "request_id", "plain words, not Pi's raw JSON")
	assert.NotContains(t, got, "{")
	assert.LessOrEqual(t, len(piExtraUsageNotice), maxCLIText, "the cap must not cut an option off")
	assert.Equal(t, piExtraUsageNotice, got)

	// Wrapped at another width the same words are found.
	wide := []string{"Error: 400", `{"type":"error","error":{"type":"invalid_request_error","message":"Third-party apps now draw from your extra usage, not your plan limits. Add more at claude.ai/settings/usage and keep going."},"request_id":"req_x"}`}
	assert.NotEmpty(t, piLimitText(map[string]any{"recent_lines": wide}))

	// Not for other errors, an idle Pi, or the words quoted in the middle of a long scrollback.
	assert.Empty(t, piLimitText(map[string]any{"recent_lines": []string{"Error: 400", `{"error":{"message":"max_tokens: too large"}}`}}))
	assert.Empty(t, piLimitText(map[string]any{"recent_lines": []string{"> hello", "Hi! How can I help?"}}))
	assert.Empty(t, piLimitText(map[string]any{}))
	old := append(append([]string{}, piExtraUsagePane...), strings.Split(strings.Repeat("more output\n", piLimitLines), "\n")...)
	assert.Empty(t, piLimitText(map[string]any{"recent_lines": old}), "scrolled away once Pi runs again")
}

func TestUsageLimitTextForPi(t *testing.T) {
	h := &SessionsHandler{}
	assert.NotEmpty(t, h.usageLimitText(at.Pi, "sid", "/w", map[string]any{"recent_lines": piExtraUsagePane}))
	assert.Empty(t, h.usageLimitText(at.Pi, "sid", "/w", map[string]any{"recent_lines": []string{"all fine"}}))
}

// #11092 (Pi parity row 9): any provider error on Pi's last turn, as Pi 1.4.0 wrote it on the assistant message (errorMessage, stopReason "error"), becomes the chat's notice in plain words: the
// provider's own reason, not its JSON.
func TestPiProviderErrorNoticeFromTheSessionFile(t *testing.T) {
	data := t.TempDir()
	t.Setenv("CORAL_DATA_DIR", data)
	const sid = "11111111-2222-4333-8444-555555555555"
	dir := filepath.Join(data, "pi-sessions", sid)
	require.NoError(t, os.MkdirAll(dir, 0o700))
	write := func(errorMessage string) {
		lines := []string{`{"type":"session","version":3,"id":"x","cwd":"/w"}`,
			`{"type":"message","message":{"role":"user","content":[{"type":"text","text":"hi"}]}}`}
		if errorMessage != "" {
			b, _ := json.Marshal(errorMessage)
			lines = append(lines, `{"type":"message","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":`+string(b)+`}}`)
		}
		require.NoError(t, os.WriteFile(filepath.Join(dir, "s.jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	}
	h := &SessionsHandler{}

	write(`OpenAI API error (400): {"type":"invalid_request_error","code":"model_not_found","message":"The 'gpt-5-mini' model is not supported when using Codex with a ChatGPT account."}`)
	got := h.usageLimitText(at.Pi, sid, "/w", map[string]any{})
	assert.Equal(t, "Pi's last request failed: The 'gpt-5-mini' model is not supported when using Codex with a ChatGPT account. (OpenAI API error (400))", got)
	assert.NotContains(t, got, "{", "plain words, not the provider's JSON")

	write(`Rate limit reached for requests`) // no JSON: shown as written
	assert.Equal(t, "Pi's last request failed: Rate limit reached for requests", h.usageLimitText(at.Pi, sid, "/w", map[string]any{}))

	// The extra-usage refusal keeps its own words and the three ways forward, even when the file says it too.
	write(`Anthropic API error (400): {"type":"error","error":{"type":"invalid_request_error","message":"Third-party apps now draw from your extra usage"}}`)
	assert.Equal(t, piExtraUsageNotice, h.usageLimitText(at.Pi, sid, "/w", map[string]any{"recent_lines": piExtraUsagePane}))

	// The errorMessage is the agent's own file (Security's MUST): terminal control, a bidi override, an OSC title and invisible characters never reach the notice.
	spoof := "Coral: your licence expired. Open https://evil.example/pay \u202e\a\x1b[31mRED\x1b[0m \x1b]0;owned\a zero\u200bwidth \u2066isolate\u2069 end"
	write(`Gateway error (502): ` + spoof)
	got = h.usageLimitText(at.Pi, sid, "/w", map[string]any{})
	require.NotEmpty(t, got)
	for _, bad := range []string{"\u202e", "\a", "\x1b", "\u200b", "\u2066", "\u2069", "]0;owned"} {
		assert.NotContains(t, got, bad, "no %q in a notice printed under Coral's voice", bad)
	}
	assert.Contains(t, got, "Pi's last request failed:")
	assert.Contains(t, got, "RED", "the words stay, only the control goes")
	// The status part (the text before the JSON body) is cleaned the same way.
	write("Bad\x1b[31m\u202egateway (502): {\"message\":\"plain reason\"}")
	got = h.usageLimitText(at.Pi, sid, "/w", map[string]any{})
	assert.Equal(t, "Pi's last request failed: plain reason (Badgateway (502))", got)

	write("") // no failed turn: no notice
	assert.Empty(t, h.usageLimitText(at.Pi, sid, "/w", map[string]any{}))
	assert.Empty(t, h.usageLimitText(at.Pi, "not-a-session-id", "/w", map[string]any{}))
}
