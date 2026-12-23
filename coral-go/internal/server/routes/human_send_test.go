package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/terminalinput"
)

// agentTerm is a stand-in agent terminal for a person's message (#4587): its screen, what a typed message and an
// Enter do to it, and what was typed and pressed.
type agentTerm struct {
	*mockSessionTerminal
	mu      sync.Mutex
	screen  string
	typed   []string
	enters  int
	onType  func(text string) // what the agent's screen does with typed text and its Enter
	onEnter func()            // what an Enter pressed again does
	// screenDelay makes each read of the screen take this long (nanoseconds): a pass of the send loop whose screen read ends after the confirm wait did not start it (#6089).
	screenDelay atomic.Int64
}

func (a *agentTerm) AgentScreen(context.Context, string, string, string) (string, error) {
	if d := a.screenDelay.Load(); d > 0 {
		time.Sleep(time.Duration(d))
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.screen, nil
}

func (a *agentTerm) show(s string) { a.mu.Lock(); a.screen = s; a.mu.Unlock() }

func (a *agentTerm) SendInput(_ context.Context, _ terminalinput.Origin, _, text, _, _ string) error {
	a.mu.Lock()
	a.typed = append(a.typed, text)
	f := a.onType
	a.mu.Unlock()
	if f != nil {
		f(text)
	}
	return nil
}

func (a *agentTerm) SendEnter(context.Context, string, string, string) error {
	a.mu.Lock()
	a.enters++
	f := a.onEnter
	a.mu.Unlock()
	if f != nil {
		f()
	}
	return nil
}

func (a *agentTerm) counts() ([]string, int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.typed...), a.enters
}

// Codex 0.155.1's screen when ready (a real capture), with its input box empty or holding text.
func codexReady(t *testing.T, inBox string) string {
	s := codexHookTrust(t, "tmux_trusted.txt")
	if inBox == "" {
		return s
	}
	return strings.Replace(s, "› Ask Codex to do anything", "› "+inBox, 1)
}

func TestHumanSendIsSubmittedOrSaysSo(t *testing.T) {
	// submit records the agent's prompt_submit event, as its UserPromptSubmit hook does when it takes a prompt.
	type harness struct {
		term   *agentTerm
		send   func(string) *httptest.ResponseRecorder
		submit func()
		event  func(typ string) // any event of the agent's (a /clear's SessionStart records session_reset)
		hints  *promptHints
		gate   *humanSendGate
		h      *SessionsHandler
		sid    string
	}
	setup := func(t *testing.T, agentType string, withEvent bool) harness {
		_, handler, mock, ss := setupSessionsTestServer(t)
		sid := "eeeeeeee-4587-4000-8000-000000000001"
		name := naming.SessionName(agentType, sid)
		mock.addSession(name, "/tmp/project")
		require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: agentType, AgentName: "chat", WorkingDir: "/tmp/project"}))
		event := func(typ string) {
			_, err := handler.ts.InsertAgentEvent(context.Background(), &store.AgentEvent{AgentName: name, SessionID: &sid, EventType: typ, Summary: typ})
			require.NoError(t, err)
		}
		if withEvent {
			event("stop")
		}
		term := &agentTerm{mockSessionTerminal: mock}
		handler.terminal = term
		handler.sendGate.set(func(tm *humanSendTimings) {
			tm.ReadyWait, tm.PollEvery, tm.EnterWait, tm.ConfirmWait, tm.SlowCommandWait = 400*time.Millisecond, 5*time.Millisecond, 30*time.Millisecond, 80*time.Millisecond, 400*time.Millisecond
		})
		r := chi.NewRouter()
		r.Post("/api/sessions/live/{name}/send", handler.Send)
		return harness{term: term, h: handler, hints: &handler.hints, gate: &handler.sendGate, sid: sid, submit: func() { event("prompt_submit") }, event: event, send: func(text string) *httptest.ResponseRecorder {
			b, _ := json.Marshal(map[string]any{"command": text, "agent_type": agentType, "session_id": sid})
			req := httptest.NewRequest(http.MethodPost, "/api/sessions/live/"+name+"/send", bytes.NewReader(b))
			req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerDashCookie))
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)
			return rec
		}}
	}
	code := func(rec *httptest.ResponseRecorder) string {
		var out map[string]any
		json.Unmarshal(rec.Body.Bytes(), &out)
		s, _ := out["code"].(string)
		return s
	}

	t.Run("codex: the first Enter is lost while it starts; it is pressed again and the message submitted", func(t *testing.T) {
		h := setup(t, "codex", false)
		term := h.term
		term.show(codexReady(t, ""))
		term.onType = func(text string) { term.show(codexReady(t, text)) } // the text lands, its Enter is lost
		term.onEnter = func() { term.show(codexReady(t, "")) }             // the next Enter submits it
		rec := h.send("hello there")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, enters := term.counts()
		assert.Equal(t, []string{"hello there"}, typed, "typed once")
		assert.Equal(t, 1, enters, "one Enter more")
	})
	t.Run("codex: never submitted: not 'sent'", func(t *testing.T) {
		h := setup(t, "codex", true)
		term := h.term
		term.show(codexReady(t, ""))
		term.onType = func(text string) { term.show(codexReady(t, text)) }
		rec := h.send("stuck message")
		assert.Equal(t, http.StatusConflict, rec.Code)
		assert.Equal(t, "not_submitted", code(rec))
		_, enters := term.counts()
		assert.Equal(t, defaultHumanSendTimings.ExtraEnters, enters, "Enter pressed again a bounded number of times")
	})
	t.Run("a command stuck in the box is not 'sent' because the agent recorded some other event, and nothing is typed after it", func(t *testing.T) {
		h := setup(t, "codex", true)
		term := h.term
		term.show(codexReady(t, ""))
		// The text lands and stays (its Enters do nothing) while the agent, busy with its own work, records a tool_use.
		term.onType = func(text string) { term.show(codexReady(t, text)); h.event("tool_use") }
		rec := h.send("/compact")
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "not_submitted", code(rec), "an event is not evidence for a command that is still in the box")
		term.onType = func(text string) { h.submit() }
		rec = h.send("hello after")
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "box_not_empty", code(rec), "refused untyped, not typed after the stuck command")
		typed, _ := term.counts()
		assert.Equal(t, []string{"/compact"}, typed, "only the command was ever typed")
	})
	t.Run("codex: the same message sent again while it sits in the box: Enter, not a second copy", func(t *testing.T) {
		h := setup(t, "codex", true)
		term := h.term
		term.show(codexReady(t, "stuck message"))
		term.onEnter = func() { term.show(codexReady(t, "")); h.submit() }
		rec := h.send("stuck message")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, enters := term.counts()
		assert.Empty(t, typed, "not typed again")
		assert.Equal(t, 1, enters)
	})
	t.Run("codex: a different message with one in the box is typed (and the box is not taken for it)", func(t *testing.T) {
		h := setup(t, "codex", true)
		term := h.term
		term.show(codexReady(t, "stuck message"))
		term.onType = func(text string) { h.submit() }
		rec := h.send("stuck")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, enters := term.counts()
		assert.Equal(t, []string{"stuck"}, typed)
		assert.Zero(t, enters)
	})
	t.Run("codex: no input box yet while it starts: the message waits for it", func(t *testing.T) {
		h := setup(t, "codex", false)
		term := h.term
		term.show("")
		term.onType = func(text string) { h.submit() } // submitted at once: the box never shows it
		rec := h.send("first prompt")
		assert.Equal(t, http.StatusAccepted, rec.Code, rec.Body.String()) // held for the starting agent (#25116), typed once its box is up
		typed, _ := term.counts()
		require.Empty(t, typed, "nothing is typed before the box is up")
		term.show(codexReady(t, "")) // only now: a box that came up on a timer could be there before the send had looked (#27461)
		require.Eventually(t, func() bool { return !h.h.holds.waiting(personKey("", h.sid)) }, 10*time.Second, 5*time.Millisecond, "the held message is delivered")
		typed, enters := term.counts()
		assert.Equal(t, []string{"first prompt"}, typed)
		assert.Zero(t, enters)
	})
	t.Run("codex: never ready: held at once, nothing typed (the sender is told when it gives up: TestAMessageHeldForAStartingAgentThatNeverStartsTellsTheSender)", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show("")
		old := personStartMax.Load()
		personStartMax.Store(50 * time.Millisecond)
		t.Cleanup(func() { personStartMax.Store(old) }) // runs last: the hold reads the limit when it starts, so it is put back only after the hold has ended
		t.Cleanup(func() {
			require.Eventually(t, func() bool { return !h.h.holds.waiting(personKey("", h.sid)) }, 5*time.Second, 5*time.Millisecond)
		})
		rec := h.send("too early")
		assert.Equal(t, http.StatusAccepted, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Empty(t, typed)
	})
	t.Run("codex: its keystrokes lost while it starts: typed again, and sent once it takes them", func(t *testing.T) {
		h := setup(t, "codex", false)
		term := h.term
		term.show(codexReady(t, ""))
		n := 0
		term.onType = func(text string) { // the first typing never reaches the box; the second is submitted
			if n++; n == 2 {
				h.submit()
			}
		}
		rec := h.send("hello")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, enters := term.counts()
		assert.Equal(t, []string{"hello", "hello"}, typed)
		assert.Zero(t, enters)
	})
	t.Run("codex: its keystrokes always lost: not 'sent', typed again a bounded number of times", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show(codexReady(t, ""))
		rec := h.send("hello")
		assert.Equal(t, http.StatusConflict, rec.Code)
		assert.Equal(t, "not_confirmed", code(rec))
		typed, enters := h.term.counts()
		assert.Len(t, typed, 1+defaultHumanSendTimings.Retypes)
		assert.Zero(t, enters)
	})
	t.Run("codex: a running agent that shows nothing and says nothing: not 'sent', and not typed again", func(t *testing.T) {
		h := setup(t, "codex", true)
		h.term.show(codexReady(t, ""))
		rec := h.send("hello")
		assert.Equal(t, http.StatusConflict, rec.Code)
		assert.Equal(t, "not_confirmed", code(rec))
		typed, _ := h.term.counts()
		assert.Len(t, typed, 1, "a running agent may have taken it: never typed twice")
	})
	t.Run("codex: a short message the placeholder contains is not taken as in the box", func(t *testing.T) {
		h := setup(t, "codex", true)
		h.term.show(codexReady(t, "")) // "Ask Codex to do anything"
		h.term.onType = func(text string) { h.submit() }
		rec := h.send("do")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, enters := h.term.counts()
		assert.Equal(t, []string{"do"}, typed, "typed, not taken as already there")
		assert.Zero(t, enters)
	})
	t.Run("a menu on screen: typed as before (a person may answer it), nothing more", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show(codexHookTrust(t, "tmux_open.txt"))
		h.term.onType = func(string) { h.term.show(codexReady(t, "")) } // the answer closes the menu
		rec := h.send("2")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, enters := h.term.counts()
		assert.Equal(t, []string{"2"}, typed)
		assert.Zero(t, enters)
	})
	t.Run("two messages at once: one at a time through the box, each acknowledged for its own submission", func(t *testing.T) {
		// Security's probe on #4587: two sends 25 ms apart to an agent that takes typed text and loses the first
		// Enter of each message. Without the gate both were typed into one box and both said "sent".
		h := setup(t, "codex", true)
		term := h.term
		var mu sync.Mutex
		box, enters, submitted, merged := "", 0, []string{}, false
		typedAfter := map[string]int{} // a message -> how many had been submitted when it was typed
		term.show(codexReady(t, ""))
		term.onType = func(text string) {
			mu.Lock()
			if box != "" {
				merged = true
			}
			typedAfter[text] = len(submitted)
			box += text
			enters = 0
			b := box
			mu.Unlock()
			term.show(codexReady(t, b)) // its Enter is lost
		}
		term.onEnter = func() {
			mu.Lock()
			if enters++; enters == 1 || box == "" {
				mu.Unlock()
				return // lost
			}
			submitted = append(submitted, box)
			box = ""
			mu.Unlock()
			term.show(codexReady(t, ""))
			h.submit()
		}
		var wg sync.WaitGroup
		codes := make([]int, 2)
		for i, text := range []string{"deploy to staging", "rm -rf the build"} {
			wg.Add(1)
			go func() { defer wg.Done(); codes[i] = h.send(text).Code }()
			if i == 0 {
				// The second send comes while the first is in the box, its Enter lost: not "25 ms later", which a loaded or -race host can stretch
				// until the second goroutine runs first and the expected order is wrong (#4979).
				require.Eventually(t, func() bool { mu.Lock(); defer mu.Unlock(); _, typed := typedAfter[text]; return typed }, 20*time.Second, 2*time.Millisecond, "the first message is typed")
			}
		}
		wg.Wait()
		mu.Lock()
		defer mu.Unlock()
		assert.False(t, merged, "never both messages in the box")
		assert.Equal(t, []string{"deploy to staging", "rm -rf the build"}, submitted, "each submitted on its own")
		assert.Equal(t, 1, typedAfter["rm -rf the build"], "the second typed only after the first was submitted")
		assert.Equal(t, []int{http.StatusOK, http.StatusOK}, codes)
	})
	t.Run("a message left unsubmitted: a different one is refused untyped, the same one gets Enter", func(t *testing.T) {
		h := setup(t, "codex", true)
		term := h.term
		term.show(codexReady(t, ""))
		term.onType = func(text string) { term.show(codexReady(t, text)) } // every Enter lost
		rec := h.send("deploy to staging")
		require.Equal(t, http.StatusConflict, rec.Code)
		require.Equal(t, "not_submitted", code(rec))
		rec = h.send("rm -rf the build")
		assert.Equal(t, http.StatusConflict, rec.Code)
		assert.Equal(t, "box_not_empty", code(rec))
		var out map[string]any
		json.Unmarshal(rec.Body.Bytes(), &out)
		assert.Equal(t, true, out["not_sent"])
		typed, _ := term.counts()
		assert.Equal(t, []string{"deploy to staging"}, typed, "the second never typed after the first")
		term.onEnter = func() { term.show(codexReady(t, "")); h.submit() }
		rec = h.send("deploy to staging")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ = term.counts()
		assert.Equal(t, []string{"deploy to staging"}, typed, "Enter, not a second copy")
		rec = h.send("rm -rf the build") // the box is clear now
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	})
	t.Run("a leftover cleared in the terminal no longer blocks", func(t *testing.T) {
		h := setup(t, "codex", true)
		term := h.term
		term.show(codexReady(t, ""))
		term.onType = func(text string) { term.show(codexReady(t, text)) }
		require.Equal(t, "not_submitted", code(h.send("first")))
		term.show(codexReady(t, "")) // a person cleared the box
		term.onType = func(string) { h.submit() }
		rec := h.send("second")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	})
	// #10996 (c): a person's send marks its agent for Coral's own typing and the turn-end hand-off: in flight while it is delivered, and while its text may still be in the box after a refusal.
	claudeScreen := func(inBox string) string {
		ready := claudeUnnumbered(t, "ready.txt")
		const placeholder = "❯\u00a0Try \"fix typecheck errors\"" // Claude draws a no-break space after its ❯
		require.Contains(t, ready, placeholder)
		return strings.Replace(ready, placeholder, "❯\u00a0"+inBox, 1)
	}
	t.Run("a person's send marks the agent while it is delivered, and after a refusal while its text may be in the box", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.term.show(claudeScreen(""))
		var during bool
		h.term.onType = func(text string) { during = ptymanager.PersonSendActive(h.sid); h.submit() }
		assert.Equal(t, http.StatusOK, h.send("hello").Code)
		assert.True(t, during, "marked while it is being typed")
		assert.False(t, ptymanager.PersonSendActive(h.sid), "submitted: no longer marked")

		h.term.onType = func(text string) { h.term.show(claudeScreen(text)) } // its Enters do nothing: left in the box
		assert.Equal(t, "not_submitted", code(h.send("stuck")))
		assert.True(t, ptymanager.PersonSendActive(h.sid), "refused with its text in the box: still marked, so Coral types nothing after it")
		ptymanager.NotePersonTextInBox(h.sid, false)
	})
	t.Run("claude: submitted by its own Enter: no Enter more", func(t *testing.T) {
		h := setup(t, "claude", true)
		ready := claudeUnnumbered(t, "ready.txt")
		h.term.show(ready)
		h.term.onType = func(text string) { h.submit() }
		rec := h.send("do the thing")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		_, enters := h.term.counts()
		assert.Zero(t, enters)
	})

	// Slash commands (#4705): the CLI's own, with no UserPromptSubmit; its Enter takes the command out of the box
	// before the screen is read. Stand-in screens from the real ready captures.
	claude := func(inBox string) string {
		ready := claudeUnnumbered(t, "ready.txt")
		const placeholder = "❯\u00a0Try \"fix typecheck errors\"" // Claude draws a no-break space after its ❯
		require.Contains(t, ready, placeholder)
		return strings.Replace(ready, placeholder, "❯\u00a0"+inBox, 1)
	}
	agy := func(t *testing.T, inBox string) string {
		b, err := os.ReadFile("../../ptymanager/testdata/screens/agy/1.3.5/idle.ansi")
		require.NoError(t, err)
		s := regexp.MustCompile("\x1b\\[[0-9;]*m").ReplaceAllString(string(b), "")
		box := regexp.MustCompile(`(?m)^>[ \t]*$`)
		require.True(t, box.MatchString(s), "agy's empty input box")
		return box.ReplaceAllLiteralString(s, "> "+inBox)
	}
	compacting := func(screen string) string { // working on it: a status line above the (empty) box
		return strings.Replace(screen, "\n\n", "\n\n✻ Compacting conversation… (esc to interrupt)\n", 1)
	}
	const picker = "\n Select model\n Switch between models. Applies to this session.\n\n ❯ 1. Default (recommended)\n   2. Sonnet\n   3. Haiku\n\n Enter to confirm · Esc to exit\n"
	for _, c := range []struct {
		name, agentType string
		ready           func(t *testing.T, inBox string) string
	}{
		{"claude", "claude", func(_ *testing.T, inBox string) string { return claude(inBox) }},
		{"codex", "codex", codexReady},
		{"agy", "agy", agy},
	} {
		t.Run(c.name+": /compact runs with no event and leaves the box at once: sent", func(t *testing.T) {
			h := setup(t, c.agentType, true)
			h.term.show(c.ready(t, ""))
			h.term.onType = func(string) { h.term.show(compacting(c.ready(t, ""))) }
			rec := h.send("/compact")
			assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			typed, enters := h.term.counts()
			assert.Equal(t, []string{"/compact"}, typed, "typed once")
			assert.Zero(t, enters, "no Enter more")
		})
		t.Run(c.name+": /clear: its SessionStart is the evidence, at once", func(t *testing.T) {
			h := setup(t, c.agentType, true)
			h.gate.set(func(tm *humanSendTimings) { tm.ConfirmWait = 2 * time.Second }) // what a command with no evidence waits: this one doesn't
			h.term.show(c.ready(t, ""))
			h.term.onType = func(string) { h.event("session_reset") }
			start := time.Now()
			rec := h.send("/clear")
			assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			assert.Less(t, time.Since(start), time.Second, "confirmed by the event, not by the end of the wait")
			typed, enters := h.term.counts()
			assert.Equal(t, []string{"/clear"}, typed)
			assert.Zero(t, enters)
		})
		if c.agentType == "claude" {
			// #5488: /model <name> on a conversation that has a cache opens a confirmation dialog, which sends no hook event: the chat must read the screen for it for a while, and the dialog is a numbered prompt the chat can answer.
			t.Run(c.name+": /model <name> opens its Switch model? dialog: sent at once, and the prompt is looked for on the screen", func(t *testing.T) {
				h := setup(t, c.agentType, true)
				h.gate.set(func(tm *humanSendTimings) { tm.ConfirmWait = 2 * time.Second })
				h.term.show(c.ready(t, ""))
				const dialog = "\n Switch model?\n Your next response will be slower and use more tokens\n\n This conversation is cached for the current model. Switching to Sonnet 4.5 means the full history gets re-read on your next message.\n\n ❯ 1. Yes, switch to Sonnet 4.5\n   2. No, go back\n"
				h.term.onType = func(string) { h.term.show(dialog) }
				h.hints.note(h.sid, "stop") // the agent's last hook event says no prompt is open
				require.False(t, h.hints.mayBeOpen(h.sid))
				rec := h.send("/model claude-sonnet-4-5")
				assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
				assert.True(t, h.hints.mayBeOpen(h.sid), "after a slash command typed by the Operator the screen is read for a prompt")
				ps, ok := parsePromptScreen(dialog)
				require.True(t, ok, "the dialog is a numbered prompt")
				require.Len(t, ps.Options, 2)
				assert.Equal(t, "Yes, switch to Sonnet 4.5", ps.Options[0].Label)
				assert.True(t, ps.Options[0].Selected)
				assert.Equal(t, "No, go back", ps.Options[1].Label)
			})
			t.Run(c.name+": a message that is not a slash command does not open the window", func(t *testing.T) {
				h := setup(t, c.agentType, true)
				h.term.show(c.ready(t, ""))
				h.term.onType = func(string) { h.submit() }
				h.hints.note(h.sid, "stop")
				rec := h.send("please do the thing")
				assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
				assert.False(t, h.hints.mayBeOpen(h.sid))
			})
		}
		t.Run(c.name+": /model opens its picker: sent at once, and no Enter into the picker", func(t *testing.T) {
			h := setup(t, c.agentType, true)
			h.gate.set(func(tm *humanSendTimings) { tm.ConfirmWait = 2 * time.Second })
			h.term.show(c.ready(t, ""))
			h.term.onType = func(string) { h.term.show(picker) }
			start := time.Now()
			rec := h.send("/model")
			assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			assert.Less(t, time.Since(start), time.Second, "confirmed by the picker, not by the end of the wait")
			typed, enters := h.term.counts()
			assert.Equal(t, []string{"/model"}, typed)
			assert.Zero(t, enters, "an Enter would pick a model")
		})
		t.Run(c.name+": a command left in the box: not submitted, as a message", func(t *testing.T) {
			h := setup(t, c.agentType, true)
			h.term.show(c.ready(t, ""))
			h.term.onType = func(text string) { h.term.show(c.ready(t, text)) }
			rec := h.send("/compact")
			assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
			assert.Equal(t, "not_submitted", code(rec))
			_, enters := h.term.counts()
			assert.Equal(t, defaultHumanSendTimings.ExtraEnters, enters)
		})
	}
	// #10992: a Claude that goes from turn to turn (its Stop hook hands it the next board message) did not take a person's Enter for seconds: the three Enters were spent inside that window and the send said
	// "not submitted" (the operator's "deploy" to the coral-hub Orchestrator), though the message was taken a moment later. While the screen shows a turn or a hook running, the Enter is pressed again, bounded.
	working := func(screen string) string { // the status line Claude draws while a turn or a hook runs, above the box that holds the text
		return strings.Replace(screen, "\n─", "\n✶ Contemplating… (running Stop hook · 4s)\n─", 1)
	}
	t.Run("claude: an Enter ignored while the agent is mid-turn is pressed again until it is taken", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.gate.set(func(tm *humanSendTimings) { tm.BusyEnterBudget = 2 * time.Second })
		h.term.show(claude(""))
		h.term.onType = func(text string) { h.term.show(working(claude(text))) } // the text lands and stays: the agent is between turns
		var n int
		h.term.onEnter = func() {
			n++
			if n >= defaultHumanSendTimings.ExtraEnters+3 { // taken only after more Enters than the usual three
				h.term.show(working(claude("")))
				h.submit()
			}
		}
		rec := h.send("deploy")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, enters := h.term.counts()
		assert.Equal(t, []string{"deploy"}, typed, "typed once, never again")
		assert.Equal(t, defaultHumanSendTimings.ExtraEnters+3, enters)
	})
	t.Run("claude: an agent that stays mid-turn past the budget: the answer says so, not 'not submitted'", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.gate.set(func(tm *humanSendTimings) { tm.BusyEnterBudget = 300 * time.Millisecond })
		h.term.show(claude(""))
		h.term.onType = func(text string) { h.term.show(working(claude(text))) }
		start := time.Now()
		rec := h.send("deploy")
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "agent_mid_turn", code(rec))
		assert.Contains(t, rec.Body.String(), "middle of its turn")
		assert.Less(t, time.Since(start), 3*time.Second, "bounded by the budget")
		_, enters := h.term.counts()
		assert.Greater(t, enters, defaultHumanSendTimings.ExtraEnters, "Enter was pressed past the usual three while the agent stayed mid-turn")
		var out map[string]any
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		assert.Equal(t, false, out["not_sent"], "the text is in the box: it may still be sent")
		// like a message left in the box, it blocks a second message until it is dealt with
		h.term.onType = func(string) { h.submit() }
		assert.Equal(t, "box_not_empty", code(h.send("another")), "the leftover is remembered")
	})
	t.Run("claude: a ready screen is not mid-turn: the usual three Enters, then not submitted", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.gate.set(func(tm *humanSendTimings) { tm.BusyEnterBudget = 2 * time.Second })
		h.term.show(claude(""))
		h.term.onType = func(text string) { h.term.show(claude(text)) }
		rec := h.send("stuck")
		assert.Equal(t, "not_submitted", code(rec))
		_, enters := h.term.counts()
		assert.Equal(t, defaultHumanSendTimings.ExtraEnters, enters)
	})
	t.Run("a command to an agent still starting whose keystrokes are lost: never typed again, not confirmed", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show(codexReady(t, ""))
		rec := h.send("/compact")
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "not_confirmed", code(rec))
		typed, enters := h.term.counts()
		assert.Equal(t, []string{"/compact"}, typed, "/compact acts on the agent: it is typed once")
		assert.Zero(t, enters)
	})
	// An agent with no hook events (its hooks do not reach Coral, or it has none yet) sends nothing for a taken message: its box is
	// empty again and its screen has moved on. That is "sent", once (it was typed three times and then answered 409).
	for _, msg := range []string{"hello there", "/clear"} {
		t.Run("no hook events, the box emptied after the typing: "+msg+" is sent once", func(t *testing.T) {
			h := setup(t, "codex", false)
			h.term.show(codexReady(t, ""))
			h.term.onType = func(text string) { h.term.show("> you: " + text + "\n" + codexReady(t, "")) }
			rec := h.send(msg)
			assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			typed, _ := h.term.counts()
			assert.Equal(t, []string{msg}, typed)
		})
	}
	// Security's probe on #73: a screen that redraws by itself (a spinner) is no evidence that the message arrived.
	t.Run("no hook events, a spinner redraws and the text never shows: typed again once, then not confirmed, never sent", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show(codexReady(t, ""))
		h.term.onType = func(string) { h.term.show("Working (3s)\n" + codexReady(t, "")) }
		rec := h.send("please fix the build")
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "not_confirmed", code(rec))
		typed, _ := h.term.counts()
		assert.Len(t, typed, 1+defaultHumanSendTimings.Retypes)
	})
	t.Run("no hook events, the first typing is lost behind a spinner and the second lands: sent after one retype", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show(codexReady(t, ""))
		n := 0
		h.term.onType = func(text string) {
			if n++; n == 1 {
				h.term.show("Working (3s)\n" + codexReady(t, ""))
				return
			}
			h.term.show("> you: " + text + "\n" + codexReady(t, ""))
		}
		rec := h.send("please fix the build")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Len(t, typed, 2)
	})
	t.Run("no hook events, a long multi-line message echoed wrapped: its first line is found, sent once", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show(codexReady(t, ""))
		msg := "Please review the change to the retry logic in the uploader, and tell me whether the backoff can overflow" + "\n" + "Second line with more detail."
		h.term.onType = func(text string) {
			h.term.show("> Please review the change to the retry\n  logic in the uploader, and tell me whether\n  the backoff can overflow Second line" + "\n" + codexReady(t, ""))
		}
		rec := h.send(msg)
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Len(t, typed, 1)
	})
	t.Run("no hook events, an echo wrapped in the middle of a word with an indent on the continuation: found, sent once", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show(codexReady(t, ""))
		h.term.onType = func(string) {
			h.term.show("> Please review the retry lo\n    gic in the uploader and te\n    ll me\n" + codexReady(t, ""))
		}
		rec := h.send("Please review the retry logic in the uploader and tell me")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Len(t, typed, 1)
	})
	t.Run("an earlier message of the same words on the screen is no echo of this one", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show("> you: please fix the build\n" + codexReady(t, ""))
		h.term.onType = func(string) {}
		rec := h.send("please fix the build")
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Len(t, typed, 1+defaultHumanSendTimings.Retypes)
	})
	t.Run("no hook events, a text too short to search for: a screen that moved is taken as sent", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show(codexReady(t, ""))
		h.term.onType = func(string) { h.term.show("Working (3s)\n" + codexReady(t, "")) }
		rec := h.send("ok")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Len(t, typed, 1)
	})
	// Codex's hooks-review dialog is a question for the person (trusting runs hooks outside Codex's sandbox): a message is not its answer.
	// Typed in, its Enter picks "Review hooks" and the message is lost while the reply says sent (#147).
	for name, screen := range map[string]func(t *testing.T) string{
		"0.155 (tmux capture)": func(t *testing.T) string { return codexHookTrust(t, "tmux_open.txt") },
		"0.161 (ConPTY)": func(t *testing.T) string {
			return ptymanager.RenderScreen([]byte(codexHookTrust(t, "pty161_open.raw")), 120, 40)
		},
	} {
		for _, msg := range []string{"hello there", "/clear"} {
			t.Run("codex hooks review "+name+": "+msg+" is refused with 409 and nothing is typed", func(t *testing.T) {
				h := setup(t, "codex", false)
				h.term.show(screen(t))
				rec := h.send(msg)
				assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
				assert.Equal(t, "codex_hooks_review_pending", code(rec))
				assert.Contains(t, rec.Body.String(), "outside Codex's sandbox")
				var body struct {
					Error string `json:"error"`
				}
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
				assert.LessOrEqual(t, len(strings.Fields(body.Error)), 28, "one short sentence pair: the permission card above has the choices and the details (#6200): "+body.Error)
				typed, enters := h.term.counts()
				assert.Empty(t, typed, "SendInput is never called")
				assert.Zero(t, enters)
			})
		}
	}
	// Codex's "Enable full access?" confirmation (#21677): a message is not its answer either (its Enter would pick "Yes, continue anyway"); only the person's own 1 or 2 goes in.
	for _, msg := range []string{"hello there", "/clear", "3"} {
		t.Run("codex full access confirmation: "+msg+" is refused with 409 and nothing is typed", func(t *testing.T) {
			h := setup(t, "codex", false)
			h.term.show(codexFullAccessConfirmScreen)
			rec := h.send(msg)
			assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
			assert.Equal(t, "codex_full_access_pending", code(rec))
			typed, enters := h.term.counts()
			assert.Empty(t, typed, "SendInput is never called")
			assert.Zero(t, enters)
		})
	}
	t.Run("codex full access confirmation: the person's own digit is typed", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show(codexFullAccessConfirmScreen)
		h.term.onType = func(string) { h.term.show(codexReady(t, "")) }
		rec := h.send("2")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Equal(t, []string{"2"}, typed)
	})
	t.Run("codex: once the hooks are trusted a message is sent as usual", func(t *testing.T) {
		h := setup(t, "codex", false)
		h.term.show(codexReady(t, ""))
		h.term.onType = func(string) { h.submit() } // the agent takes it and fires its hook
		rec := h.send("hello there")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Equal(t, []string{"hello there"}, typed)
	})
	t.Run("a message that starts with a path is a message: no evidence, not confirmed", func(t *testing.T) {
		h := setup(t, "codex", true)
		h.term.show(codexReady(t, ""))
		rec := h.send("/tmp/build.log is missing")
		assert.Equal(t, http.StatusConflict, rec.Code)
		assert.Equal(t, "not_confirmed", code(rec))
	})
	t.Run("a menu after a message doesn't confirm it (the message may not have opened it)", func(t *testing.T) {
		h := setup(t, "codex", true)
		h.term.show(codexReady(t, ""))
		h.term.onType = func(string) { h.term.show(picker) }
		rec := h.send("hello")
		assert.Equal(t, http.StatusConflict, rec.Code)
		assert.Equal(t, "not_confirmed", code(rec))
	})
	t.Run("a message's own events other than prompt_submit don't confirm it", func(t *testing.T) {
		h := setup(t, "codex", true)
		h.term.show(codexReady(t, ""))
		h.term.onType = func(string) { h.event("tool_use") }
		rec := h.send("hello")
		assert.Equal(t, http.StatusConflict, rec.Code)
		assert.Equal(t, "not_confirmed", code(rec))
	})

	// #4794: a Chat send with attached images is "<upload path> ... <text>". The CLI may show each image as its own
	// placeholder in the box, read the images before its UserPromptSubmit hook, or queue the message behind its turn.
	attach := func(t *testing.T, h harness) (img func(name string) string) {
		old := uploadDir
		uploadDir = t.TempDir() + "/Coral Data/uploads" // a space in the data dir's path
		h.gate.set(func(tm *humanSendTimings) { tm.AttachConfirmWait = 600 * time.Millisecond })
		t.Cleanup(func() { uploadDir = old })
		return func(name string) string { return filepath.ToSlash(uploadDir) + "/" + name }
	}
	ready := func(string) string { return claudeUnnumbered(t, "ready.txt") } // the empty box, with its placeholder
	t.Run("claude: an image alone, its hook after the image is read: sent", func(t *testing.T) {
		h := setup(t, "claude", true)
		img := attach(t, h)
		h.term.show(ready(""))
		h.term.onType = func(string) {
			h.term.show(claude("[Image #1]"))
			go func() { time.Sleep(300 * time.Millisecond); h.term.show(ready("")); h.submit() }()
		}
		rec := h.send(img("screenshot_20261018_102600_ab12.png"))
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	})
	t.Run("claude: one image and text, its hook after the image is read: sent", func(t *testing.T) {
		h := setup(t, "claude", true)
		img := attach(t, h)
		text := img("1a2b3c4d_shot.png") + " lets look at this"
		h.term.show(ready(""))
		h.term.onType = func(string) { go func() { time.Sleep(300 * time.Millisecond); h.submit() }() } // taken at once
		rec := h.send(text)
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, enters := h.term.counts()
		assert.Equal(t, []string{text}, typed, "typed once")
		assert.Zero(t, enters)
	})
	t.Run("claude: two images and text: sent", func(t *testing.T) {
		h := setup(t, "claude", true)
		img := attach(t, h)
		h.term.show(ready(""))
		h.term.onType = func(string) { go func() { time.Sleep(400 * time.Millisecond); h.submit() }() }
		rec := h.send(img("aaaa1111_a.png") + " " + img("bbbb2222_b.png") + " which one is right")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	})
	t.Run("claude: an image and text to an agent in the middle of a turn: queued, sent", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.event("tool_use") // working
		img := attach(t, h)
		h.term.show(ready("")) // the CLI takes it at once and holds it for the turn's end: never in the box, no hook yet
		rec := h.send(img("cccc3333_c.png") + " also this")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Len(t, typed, 1, "typed once, not again")
	})
	// #19090: an agent compacting its conversation shows no turn event, but its CLI queues what is typed ("Queued · ctrl+enter to send now"): sent, not "may not have been sent".
	t.Run("claude: a message to an agent compacting its conversation is queued, sent", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.event("compact_start")
		h.term.show(ready("")) // taken at once and held until the compaction is over: never in the box
		rec := h.send("did you see my comments")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Len(t, typed, 1, "typed once, not again")
	})
	t.Run("claude: compacting on its screen, no event of it: queued, sent", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.term.show(ready("") + "\n\u00b7 Compacting conversation\u2026 (24s \u00b7 \u2193 2.0k tokens)\n")
		rec := h.send("did you see my comments")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	})
	// #22872 (the Operator's screenshot): while Claude compacts, it takes a typed message into its queue and shows it above the box ("Queued · ctrl+enter to send now"); the box itself then holds the hint
	// "Press up to edit queued messages", which is not a draft. That hint made the box look occupied, so the send was answered 409 "may not have been sent" for a message the CLI had queued.
	queuedWhileCompacting := func(msg string) string {
		screen := ready("")
		const placeholder = "\u00a0Try \"fix typecheck errors\""
		require.Contains(t, screen, placeholder)
		screen = strings.Replace(screen, placeholder, "\u00a0Press up to edit queued messages", 1)
		rule := strings.Index(screen, "\u2500\u2500\u2500")
		require.Positive(t, rule)
		return screen[:rule] + "\u276f " + msg + "\n  \u23bf  Queued \u00b7 ctrl+enter to send now\n\n+ Compacting conversation\u2026 (9s \u00b7 \u2193 617 tokens)\n\n" + screen[rule:]
	}
	t.Run("claude: compacting, the message queued by the CLI and its box showing the queued hint: sent (#22872)", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.event("compact_start")
		h.term.show(ready(""))
		h.term.onType = func(string) { h.term.show(queuedWhileCompacting("things are looking good")) }
		rec := h.send("things are looking good")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Len(t, typed, 1, "typed once, not again")
	})
	t.Run("claude: compacting on its screen only (no hook event), queued hint in the box: sent (#22872)", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.term.show(ready(""))
		h.term.onType = func(string) { h.term.show(queuedWhileCompacting("things are looking good")) }
		rec := h.send("things are looking good")
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	})
	t.Run("claude: compacting and the message neither queued nor in the box: refused, and the reason is the compaction (#22872)", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.event("compact_start")
		h.term.show(ready(""))
		h.term.onType = func(string) {
			h.term.show(strings.Replace(queuedWhileCompacting("x"), "Press up to edit queued messages", "[Image #1] and a draft", 1))
		}
		rec := h.send("things are looking good")
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "agent_compacting", code(rec))
		assert.Contains(t, rec.Body.String(), "compacting")
	})
	// Task #28771 (the Operator's screenshots): while agy works ("Working..."), a chat message reached its queue (a "▸ <start of the message>... (alt+m to send immediately)" line above the empty box) and the chat said the agent
	// "did not confirm" it. The message is not in the box and the newest hook event of agy need not be a prompt or a tool: the queue line is the evidence.
	agyWorking := func(t *testing.T, queued string) string {
		b, err := os.ReadFile("../../ptymanager/testdata/screens/agy/1.3.5/busy_wide.txt")
		require.NoError(t, err)
		// With a message queued, agy swaps the footer "esc to cancel" for "Press up to edit queued messages" (the real capture queued_wide.txt): no footer that holds the send
		lines := strings.Split(strings.Replace(string(b), "esc to cancel     ", "Press up to edit queued messages", 1), "\n")
		for i, l := range lines {
			if strings.HasPrefix(l, "\u2500") {
				return strings.Join(append(append(append([]string{}, lines[:i]...), queued), lines[i:]...), "\n")
			}
		}
		t.Fatal("agy's busy screen has no rule above its box")
		return ""
	}
	const operatorMsg = "alongside that, go ahead and look at buiding out the pty/mcp/tools and testing as a poc similar to how we tested the security poc"
	const queueLine = "\u25b8 alongside that, go ahead and look at buiding out the pty/... (alt+m to send immediately)"
	t.Run("agy: working, the message queued by agy (a line above its empty box, cut to the width): sent, typed once (#28771)", func(t *testing.T) {
		h := setup(t, "agy", true)
		h.event("stop") // agy's newest event is not a prompt or a tool: the event alone does not say it is busy
		h.term.show(agyWorking(t, "\u25b8 Ok, bed time for me..."))
		h.term.onType = func(string) { h.term.show(agyWorking(t, "\u25b8 Ok, bed time for me...\n"+queueLine)) }
		rec := h.send(operatorMsg)
		assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		typed, _ := h.term.counts()
		assert.Len(t, typed, 1, "typed once, not again")
	})
	t.Run("agy: working, the message neither in the box nor on a queue line: still not confirmed (#28771)", func(t *testing.T) {
		h := setup(t, "agy", true)
		h.event("stop")
		h.term.show(agyWorking(t, "\u25b8 Ok, bed time for me..."))
		// the keystrokes went nowhere: the screen is as it was, the old queue line only
		rec := h.send(operatorMsg)
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "not_confirmed", code(rec))
	})
	t.Run("agy: an earlier message of the same words already queued does not confirm a new one that never arrived (#28771)", func(t *testing.T) {
		h := setup(t, "agy", true)
		h.event("stop")
		h.term.show(agyWorking(t, queueLine)) // the same words are queued already, before this send
		rec := h.send(operatorMsg)
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "not_confirmed", code(rec))
	})
	t.Run("agy: idle (not working) and the message nowhere on the screen: not confirmed (#28771)", func(t *testing.T) {
		h := setup(t, "agy", true)
		h.event("stop")
		h.term.show(agy(t, ""))
		rec := h.send(operatorMsg)
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "not_confirmed", code(rec))
	})
	t.Run("claude: a message to an agent in the middle of a turn, with a menu over its box: not confirmed", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.event("tool_use")
		img := attach(t, h)
		h.term.show(ready(""))
		h.term.onType = func(string) { h.term.show(picker) } // no box to have queued it from: nothing says it was taken
		rec := h.send(img("eeee5555_e.png") + " and this")
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "not_confirmed", code(rec))
	})
	t.Run("claude: a mid-turn agent whose box still holds the message (an image chip and the text): not confirmed (#4794, Security)", func(t *testing.T) {
		h := setup(t, "claude", true)
		h.event("tool_use")
		img := attach(t, h)
		h.term.show(ready(""))
		h.term.onType = func(string) { h.term.show(claude("[Image #1] and this")) } // typed, its Enter lost: still sitting in the box, not found as typed
		rec := h.send(img("ffff6666_f.png") + " and this")
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "not_confirmed", code(rec))
	})
	t.Run("claude: an image and text an idle agent never takes: not confirmed", func(t *testing.T) {
		h := setup(t, "claude", true)
		img := attach(t, h)
		h.term.show(ready(""))
		rec := h.send(img("dddd4444_d.png") + " are you there")
		assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		assert.Equal(t, "not_confirmed", code(rec))
	})
	t.Run("a path that isn't an upload is part of the message, and waits only the usual time", func(t *testing.T) {
		h := setup(t, "claude", true)
		attach(t, h)
		h.gate.set(func(tm *humanSendTimings) { tm.AttachConfirmWait = 5 * time.Second })
		h.term.show(ready(""))
		start := time.Now()
		rec := h.send("/tmp/build.png is missing")
		assert.Equal(t, http.StatusConflict, rec.Code)
		assert.Equal(t, "not_confirmed", code(rec))
		assert.Less(t, time.Since(start), 2*time.Second, "not an attachment's wait")
	})
	// #6258: a slow command (/compact) leaves the box at once and shows nothing for a while; Codex answered 409 "may not have been sent" 6 s before its compaction finished. It is waited for a little longer for any
	// // sign that it ran (the screen moved, an event), and with none it is still not confirmed and never typed again.
	t.Run("a slow command is waited for before it is not confirmed", func(t *testing.T) {
		for _, c := range []struct {
			name, agentType string
			ready           func(t *testing.T, inBox string) string
		}{
			{"claude", "claude", func(t *testing.T, inBox string) string {
				ready := claudeUnnumbered(t, "ready.txt")
				const placeholder = "❯\u00a0Try \"fix typecheck errors\""
				return strings.Replace(ready, placeholder, "❯\u00a0"+inBox, 1)
			}},
			{"codex", "codex", codexReady},
		} {
			t.Run(c.name+": the screen shows it ran only after the ordinary wait: sent, typed once", func(t *testing.T) {
				h := setup(t, c.agentType, false) // an agent whose hooks send no event for a command (Codex's, untrusted): the case that was 409
				h.term.show(c.ready(t, ""))
				h.term.onType = func(string) {
					go func() {
						time.Sleep(3 * h.gate.t().ConfirmWait)
						h.term.show(c.ready(t, "") + "\n✻ Compacting conversation… (6s)")
					}()
				}
				rec := h.send("/compact")
				assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
				typed, enters := h.term.counts()
				assert.Equal(t, []string{"/compact"}, typed, "typed once")
				assert.Zero(t, enters)
			})
			t.Run(c.name+": an event after the ordinary wait: sent", func(t *testing.T) {
				h := setup(t, c.agentType, false) // an agent whose hooks send no event for a command (Codex's, untrusted): the case that was 409
				h.term.show(c.ready(t, ""))
				h.term.onType = func(string) { go func() { time.Sleep(3 * h.gate.t().ConfirmWait); h.event("session_reset") }() }
				rec := h.send("/compact")
				assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			})
			t.Run(c.name+": no sign at all: not confirmed after the longer wait, typed once", func(t *testing.T) {
				h := setup(t, c.agentType, false) // an agent whose hooks send no event for a command (Codex's, untrusted): the case that was 409
				h.term.show(c.ready(t, ""))
				start := time.Now()
				rec := h.send("/compact")
				assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
				assert.Equal(t, "not_confirmed", code(rec))
				assert.GreaterOrEqual(t, time.Since(start), h.gate.t().ConfirmWait+h.gate.t().SlowCommandWait-50*time.Millisecond, "a slow command waits longer than an ordinary message before it is called not confirmed")
				typed, _ := h.term.counts()
				assert.Equal(t, []string{"/compact"}, typed)
			})
		}
		t.Run("an ordinary command is not waited for longer", func(t *testing.T) {
			h := setup(t, "claude", false)
			h.term.show(claudeUnnumbered(t, "ready.txt"))
			h.gate.set(func(tm *humanSendTimings) { tm.SlowCommandWait = 5 * time.Second }) // far above the send's own overhead: only a send that waited the slow wait fails (a 400 ms one left 300 ms of room, which a slow machine used up, #15748)
			start := time.Now()
			rec := h.send("/status")
			_ = rec
			assert.Less(t, time.Since(start), h.gate.t().ConfirmWait+h.gate.t().SlowCommandWait-100*time.Millisecond)
		})
	})
}

// #4794: a message has images attached when it starts with an upload's path (the composer puts them first).
func TestAttachesImages(t *testing.T) {
	old := uploadDir
	t.Cleanup(func() { uploadDir = old })
	uploadDir = "/home/a b/.coral/uploads"
	up := "/home/a b/.coral/uploads/"
	for _, c := range []struct {
		in   string
		want bool
	}{
		{up + "x_1.png hello", true},
		{up + "x_1.png " + up + "y_2.jpg two images", true},
		{up + "x_1.png", true},
		{"hello " + up + "x_1.png", false}, // not in front: the message's own words
		{"/tmp/x.png hello", false},
		{up + "sub/x.png hello", false}, // not an upload (uploads have no folders)
		{up + " hello", false},
		{"plain text", false},
	} {
		assert.Equal(t, c.want, attachesImages(c.in), c.in)
	}
	uploadDir = ""
	assert.False(t, attachesImages(up+"x_1.png hello"), "no uploads folder known")
}

// A slash command is one line: a slash, a name, then nothing or its arguments (#4705).
func TestSlashCommandRe(t *testing.T) {
	for text, want := range map[string]bool{
		"/compact": true, "/clear": true, "/model": true, "/model opus": true, "/review-pr 12": true, "/mcp:tool x": true,
		"/tmp/build.log is missing": false, "/": false, "/ compact": false, "//compact": false, "compact": false,
		" /compact": false, "/compact\nand more": false, "/model opus\nand more": false, "/9lives": false, "": false,
	} {
		assert.Equal(t, want, slashCommandRe.MatchString(text), "%q", text)
	}
}

// The gate bounds the messages waiting for one agent and in all, and a cancelled wait gives up its place (#4587).
func TestHumanSendGateBoundsAndCancel(t *testing.T) {
	var g humanSendGate
	ctx := context.Background()
	leave, err := g.enter(ctx, "a")
	require.NoError(t, err)
	type result struct {
		leave func()
		err   error
	}
	waiting := make(chan result, defaultHumanSendTimings.MaxWaiting)
	for i := 0; i < defaultHumanSendTimings.MaxWaiting; i++ {
		go func() { l, err := g.enter(ctx, "a"); waiting <- result{l, err} }()
	}
	require.Eventually(t, func() bool {
		g.mu.Lock()
		defer g.mu.Unlock()
		return g.agents["a"].count == 1+defaultHumanSendTimings.MaxWaiting
	}, time.Second, time.Millisecond)
	_, err = g.enter(ctx, "a")
	assert.ErrorIs(t, err, errSendBusy, "a fifth waiter for one agent is refused at once")
	l2, err := g.enter(ctx, "b")
	require.NoError(t, err, "another agent is not held up")
	l2()

	// A cancelled waiter gives up its place, and a new one fits again.
	cctx, cancel := context.WithCancel(ctx)
	leave() // one waiter takes the turn; a place frees
	r := <-waiting
	require.NoError(t, r.err)
	got := make(chan error, 1)
	go func() { _, err := g.enter(cctx, "a"); got <- err }()
	require.Eventually(t, func() bool {
		g.mu.Lock()
		defer g.mu.Unlock()
		return g.agents["a"].count == 1+defaultHumanSendTimings.MaxWaiting
	}, time.Second, time.Millisecond)
	cancel()
	assert.ErrorIs(t, <-got, context.Canceled)
	g.mu.Lock()
	assert.Equal(t, defaultHumanSendTimings.MaxWaiting, g.agents["a"].count, "its place is given back")
	g.mu.Unlock()
	r.leave()
	for i := 0; i < defaultHumanSendTimings.MaxWaiting-1; i++ {
		r := <-waiting
		require.NoError(t, r.err)
		r.leave()
	}
	g.mu.Lock()
	assert.Empty(t, g.agents, "nothing kept once every turn ended")
	assert.Zero(t, g.inFlight)
	g.mu.Unlock()

	// In all: defaultHumanSendTimings.MaxInFlight under way across agents, then refused.
	var leaves []func()
	for i := 0; i < defaultHumanSendTimings.MaxInFlight; i++ {
		l, err := g.enter(ctx, fmt.Sprintf("agent-%d", i))
		require.NoError(t, err)
		leaves = append(leaves, l)
	}
	_, err = g.enter(ctx, "one-more")
	assert.ErrorIs(t, err, errSendBusy)
	for _, l := range leaves {
		l()
	}
	_, err = g.enter(ctx, "one-more")
	assert.NoError(t, err)
}

// A gate works to its own limits, not the defaults (#7029, QA's note on #7010): with set(), one agent's waiters are bounded by this gate's MaxWaiting and all agents' by its MaxInFlight.
func TestHumanSendGateKeepsToItsOwnLimits(t *testing.T) {
	var g humanSendGate
	g.set(func(tm *humanSendTimings) { tm.MaxWaiting, tm.MaxInFlight = 1, 2 })
	ctx := context.Background()
	leaveA, err := g.enter(ctx, "a")
	require.NoError(t, err)
	waiting := make(chan error, 1)
	go func() {
		l, err := g.enter(ctx, "a")
		waiting <- err
		if l != nil {
			defer l()
		}
	}() // the one waiter this gate allows an agent beyond the one in turn
	require.Eventually(t, func() bool {
		g.mu.Lock()
		defer g.mu.Unlock()
		return g.agents["a"] != nil && g.agents["a"].count == 2
	}, time.Second, time.Millisecond)
	short, cancelShort := context.WithTimeout(ctx, 500*time.Millisecond) // a gate that ignored its limits would make this waiter wait for the turn: it times out here instead of hanging the test
	defer cancelShort()
	_, err = g.enter(short, "a")
	assert.ErrorIs(t, err, errSendBusy, "this gate's MaxWaiting is 1 (the default is higher): the second waiter is refused")
	// In all: two under way (the one in turn and the waiter) fill MaxInFlight 2, so another agent is refused too, though the default allows 32.
	_, err = g.enter(short, "b")
	assert.ErrorIs(t, err, errSendBusy, "this gate's MaxInFlight is 2")
	leaveA()
	require.NoError(t, <-waiting)
}
