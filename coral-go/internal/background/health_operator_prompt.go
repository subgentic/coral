package background

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/teamhealth"
)

// Prompts only the Operator may answer (task #27280). A Claude Code account menu ("Exit / Change login / Continue as another account"), a sign-in, a folder trust, an API key entry or a usage-limit choice holds an agent
// with no hook event and no transcript line, so the health check called it "silent on its task" and the Orchestrator found it only by peeking. The check reads the screen, as it does for a usage limit, and says what the
// agent waits on. Coral never answers one, and never types anything into it.

// screenOperatorPrompt reads the kind of Operator-only prompt open on an agent's screen ("" for none), through a per-agent cache of limitScreenTTL. A runtime that cannot show a screen sees none. The kind is one of
// ptymanager's fixed phrases: no account, address or organisation of the screen goes any further than this function.
func screenOperatorPrompt(rt AgentRuntime) func(ctx context.Context, a AgentInfo) string {
	sr, ok := rt.(screenReader)
	if !ok {
		return nil
	}
	type seen struct {
		at   time.Time
		kind string
	}
	var mu sync.Mutex
	cache := map[string]seen{}
	return func(ctx context.Context, a AgentInfo) string {
		mu.Lock()
		c, hit := cache[a.SessionID]
		mu.Unlock()
		if hit && time.Since(c.at) < limitScreenTTL {
			return c.kind
		}
		screen, err := sr.AgentScreen(ctx, naming.SessionName(a.AgentType, a.SessionID), a.AgentType, a.SessionID)
		if err != nil {
			return ""
		}
		kind := ptymanager.OperatorPromptOnScreen(a.AgentType, screen)
		now := time.Now()
		mu.Lock()
		for k, v := range cache {
			if now.Sub(v.at) > screenCacheMaxAge {
				delete(cache, k) // an ended session's entry does not stay for ever
			}
		}
		cache[a.SessionID] = seen{now, kind}
		mu.Unlock()
		return kind
	}
}

// operatorPromptOf is the kind of Operator-only prompt a is held at, or "".
func (m *BoardHealthMonitor) operatorPromptOf(ctx context.Context, a AgentInfo) string {
	if m.operatorPrompt == nil {
		return ""
	}
	return m.operatorPrompt(ctx, a)
}

// blockedOrAtPrompt is a usage-limit gate that also holds a message back from an agent at an Operator-only prompt: the nudges type into a terminal, and nothing automatic may be typed into a sign-in or a trust question.
func blockedOrAtPrompt(limit func(context.Context, AgentInfo) (time.Duration, bool), prompt func(context.Context, AgentInfo) string) func(context.Context, AgentInfo) (time.Duration, bool) {
	if prompt == nil {
		return limit
	}
	return func(ctx context.Context, a AgentInfo) (time.Duration, bool) {
		if prompt(ctx, a) != "" {
			return 0, true
		}
		if limit == nil {
			return 0, false
		}
		return limit(ctx, a)
	}
}

// operatorPromptOpen is a prompt a notice is open for: the message that asked the Operator, and the kind it asked about.
type operatorPromptOpen struct {
	msgID int64
	kind  string
}

// noticeOperatorPrompts puts one Needs you item in front of the Operator for each agent held at a prompt only they may answer: it names the agent and the kind of prompt (a fixed phrase), never an account or an address.
// The same prompt is one item however many scans see it; a different kind is a new item; and the item is closed when the prompt is gone from the screen.
func (m *BoardHealthMonitor) noticeOperatorPrompts(ctx context.Context, project string, bySession map[string]AgentInfo) {
	if m.operatorPrompt == nil || m.postNotice == nil {
		return
	}
	subs, err := m.store.ListSubscribers(ctx, project)
	if err != nil {
		return
	}
	subs = withoutTerminals(subs, bySession)
	for _, sub := range subs {
		key := project + "|" + sub.SessionName
		a, live := bySession[sub.SessionName]
		kind := ""
		if live {
			kind = m.operatorPromptOf(ctx, a)
		}
		m.mu.Lock()
		if m.promptOpen == nil {
			m.promptOpen = map[string]operatorPromptOpen{}
		}
		open, had := m.promptOpen[key]
		m.mu.Unlock()
		if had && kind != open.kind { // gone, or a different prompt: this item is finished
			if err := m.store.CloseAsk(ctx, project, open.msgID, "Coral", "the prompt is gone from the agent's screen"); err != nil {
				m.logger.Warn("operator prompt item could not be closed", "project", project, "error", err)
			}
			m.mu.Lock()
			delete(m.promptOpen, key)
			m.mu.Unlock()
			had = false
		}
		if had || kind == "" {
			continue
		}
		text := fmt.Sprintf("@Operator %s is waiting on you: %s. It is held at a prompt only you may answer, so it is not silent or stuck. Answer it in the agent's terminal; Coral types nothing into it.", teamhealth.Name(sub.SubscriberID), kind)
		msg, err := m.postNotice(ctx, project, limitNoticeSender, text)
		if err != nil {
			m.logger.Warn("operator prompt notice could not be posted", "project", project, "agent", sub.SubscriberID, "error", err)
			continue
		}
		if err := m.store.RecordAsk(ctx, project, msg, []string{"Operator"}); err != nil {
			m.logger.Warn("operator prompt notice could not be asked", "project", project, "error", err)
			continue
		}
		m.mu.Lock()
		m.promptOpen[key] = operatorPromptOpen{msgID: msg.ID, kind: kind}
		m.mu.Unlock()
	}
}
