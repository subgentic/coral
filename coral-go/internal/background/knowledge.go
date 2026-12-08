package background

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/agentsignin"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/executil"
	"github.com/subgentic/coral/internal/fsreplace"
	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/secfile"
	"github.com/subgentic/coral/internal/secrets"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/redact"
)

// KnowledgeBundle holds the OKF output for a team.
type KnowledgeBundle struct {
	TeamName string `json:"team_name"`
	// TeamTitle is what the documents call the team: TeamName is a board id for a team made from a folder (b-kcvwz7n4h7), which a person should not read (#17544).
	TeamTitle string                   `json:"-"`
	CreatedAt string                   `json:"created_at"`
	Agents    map[string]*AgentConcept `json:"agents"`
	Links     []KnowledgeLink          `json:"links"`
	IndexMD   string                   `json:"index_md"`
	// IndexUpdatedAt is index.md's last change (RFC 3339, UTC), set by ReadKnowledgeBundle (task #22445).
	IndexUpdatedAt string `json:"index_updated_at,omitempty"`
	// FailedAgents are the agents whose knowledge could not be extracted in this run: their
	// earlier knowledge file, if any, is kept as it was. CollaborationError is set when the
	// cross-referencing pass failed, so the documents were built without it.
	FailedAgents       []DistillFailure `json:"failed_agents,omitempty"`
	CollaborationError string           `json:"collaboration_error,omitempty"`
	// members: each role's agents by name ("Frontend Dev" -> Frontend Dev, Frontend Dev 2): what a write needs to retire the old per-agent files (#25229). Not part of the answer.
	members map[string][]string
}

// DistillFailure is an agent a distillation run could not distill, and why.
type DistillFailure struct {
	Agent string `json:"agent"`
	Error string `json:"error"`
}

// AgentConcept is a single OKF concept file for an agent.
type AgentConcept struct {
	AgentName string `json:"agent_name"`
	Role      string `json:"role"`
	Pass1Raw  string `json:"pass1_raw"`
	Pass2Raw  string `json:"pass2_raw"`
	FinalMD   string `json:"final_md"`
	// UpdatedAt is the file's last change (RFC 3339, UTC) when read back by ReadKnowledgeBundle: the Knowledge tab's Updated column (task #22445).
	UpdatedAt string `json:"updated_at,omitempty"`
}

// agentMeta holds agent info during distillation.
type agentMeta struct {
	sessionID  string
	name       string
	role       string
	transcript string
}

// KnowledgeLink represents a cross-reference between agents.
type KnowledgeLink struct {
	From        string `json:"from"`
	To          string `json:"to"`
	Relation    string `json:"relation"`
	Description string `json:"description"`
}

// DistillProgress tracks the progress of a distillation run.
type DistillProgress struct {
	Phase     string `json:"phase"`
	Agent     string `json:"agent,omitempty"`
	Total     int    `json:"total"`
	Completed int    `json:"completed"`
	Error     string `json:"error,omitempty"`
}

const maxKnowledgeTranscriptChars = 50000

const pass1Prompt = `You are an agent knowledge extractor. You will be given the full conversation transcript of an AI coding agent that works on a team. The agent's name is "%s" and their role is "%s".

Extract the institutional knowledge this agent has built up. Output markdown with EXACTLY these sections:

## Tools & Commands
What CLI tools, scripts, APIs, or commands does this agent use regularly? Include exact command patterns, flags, and workflows they've developed.

## Processes & Procedures
What step-by-step processes does this agent follow? (e.g., release procedures, testing workflows, build steps, deployment sequences). Be specific — include the actual steps.

## Keys, Configs & Environment
What API keys, environment variables, config files, or credentials does this agent reference? Include variable names and where they're sourced from (DO NOT include actual secret values — just the names and locations).

## Domain Knowledge
What domain-specific knowledge has this agent accumulated? Technical decisions, architectural patterns, gotchas, workarounds, or things they've learned the hard way.

## Working Patterns
How does this agent prefer to work? What approaches have they found effective? What do they avoid?

Be concrete and specific — extract actual commands, file paths, and procedures, not vague summaries. If a section has no relevant content, write "None observed." Keep total output under 800 words.`

const pass2Prompt = `You are analyzing collaboration patterns across a team of AI agents. Below are the individual knowledge extracts for each agent on the team "%s".

For each agent, analyze how they interact with and depend on other agents. Output markdown with these sections:

## Collaboration Map
For each agent, list:
- Who they communicate with and why
- What they hand off to other agents
- What they receive from other agents
- Shared resources or workflows

## Handoff Protocols
Document any established patterns for passing work between agents (e.g., "DevOps signals Artist when a deploy completes", "QA blocks on Dev finishing the PR").

## Shared Resources
List any files, branches, APIs, tools, or systems that multiple agents touch. Note any coordination needed.

## Conflict Zones
Areas where agents might step on each other — shared files, competing git operations, resource contention.

Keep it concrete and actionable. Under 500 words total.

---

%s`

const pass3Prompt = `You are converting agent knowledge into Open Knowledge Format (OKF) documents. OKF uses markdown files with YAML frontmatter where the only required field is "type". Links between concepts use standard markdown links.

I will give you the extracted knowledge for agent "%s" (role: %s) on team "%s", along with collaboration patterns.

Convert this into a single OKF markdown document with this structure:

---
type: Agent Knowledge
title: %s
description: Institutional knowledge for %s on team %s
tags: [%s]
timestamp: %s
---

Then write the body using the knowledge provided. Organize it clearly with ## headings. Where this agent references other agents, tools, or shared resources, use markdown links in the format [concept name](../concept-file.md). For example, if this agent hands work to "Artist", link it as [Artist](./artist.md).

Keep the content factual and actionable — this document will be injected into the agent's context when it restarts, so it should help the agent pick up where it left off.

Here is the agent's extracted knowledge:

%s

Here are the team collaboration patterns:

%s`

// numberedAgent: a name that ends in a number, "Frontend Dev 2" or the "Frontend Dev (2)" a repeated name gets.
var numberedAgent = regexp.MustCompile(`^(.*\S)\s+(?:\(\d+\)|\d+)$`)

// knowledgeRoleName is the name of the role an agent's knowledge belongs to (#25229): the name without its trailing number ("Frontend Dev 2" is "Frontend Dev", "QA Engineer 4" is "QA Engineer"). A name with no number
// stays as it is ("Frontend Dev Teams UI"), and so does a name that is only a number ("42"). Any trailing number goes, so "Agent 007" is "Agent".
func knowledgeRoleName(name string) string {
	n := strings.TrimSpace(name)
	for {
		m := numberedAgent.FindStringSubmatch(n)
		if m == nil {
			return n
		}
		n = m[1]
	}
}

type knowledgeGroup struct {
	name, role string
	members    []agentMeta
}

// groupKnowledgeAgents groups agents by role, in the order each role first appears. A role is an orchestrator if any of its agents is.
func groupKnowledgeAgents(agents []agentMeta) []*knowledgeGroup {
	var out []*knowledgeGroup
	at := map[string]*knowledgeGroup{}
	for _, a := range agents {
		name := knowledgeRoleName(a.name)
		g := at[name]
		if g == nil {
			g = &knowledgeGroup{name: name, role: a.role}
			at[name] = g
			out = append(out, g)
		}
		if a.role == "orchestrator" {
			g.role = a.role
		}
		g.members = append(g.members, a)
	}
	return out
}

func inferRole(prompt string) string {
	if selfIsOrchestrator.MatchString(prompt) {
		return "orchestrator"
	}
	return "worker"
}

// selfIsOrchestrator: the prompt says the agent itself is one. A worker's prompt names the Orchestrator it reports to, which made it one in the index (#17544).
var selfIsOrchestrator = regexp.MustCompile(`(?i)\b(you are|you're|you will be|your role is)\s+(the|an?)\s+(team\s+)?(lead\s+)?(orchestrator|coordinator)`)

// knowledgeTeamTitle is teamTitle with the team's folder looked up (ts may be nil).
func knowledgeTeamTitle(ctx context.Context, ts *store.TeamStore, teamName string) string {
	if ts != nil {
		if team, _ := ts.GetTeam(ctx, teamName); team != nil {
			return teamTitle(teamName, team.WorkingDir)
		}
	}
	return teamTitle(teamName, "")
}

var boardIDName = regexp.MustCompile(`^b-[a-z0-9]{6,}$`)

// teamTitle is the team's name as a person reads it: a board id (a team made from a folder has no name of its own) becomes the folder's name, or "This team" with none (#17544).
func teamTitle(name, workingDir string) string {
	if !boardIDName.MatchString(name) {
		return cleanTeamTitle(name)
	}
	if base := filepath.Base(strings.TrimRight(workingDir, "/\\")); workingDir != "" && base != "." && base != "/" && base != "" {
		return cleanTeamTitle(base)
	}
	return "This team"
}

// MaxTeamTitle is the longest title the documents carry.
const MaxTeamTitle = 80

// cleanTeamTitle is a name that goes into a document's front matter and into the model's prompts (#18034, Security on #17544): one line, with no control, format or line-separator character (a newline in a team's
// name or folder would have started a new front-matter field or a new instruction), at most MaxTeamTitle characters; "This team" when nothing is left.
func cleanTeamTitle(s string) string {
	s = strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '\r' || r == '\t':
			return ' '
		case r < 0x20 || r == 0x7f || (r >= 0x80 && r < 0xa0) || unicode.In(r, unicode.Cf, unicode.Zl, unicode.Zp):
			return -1
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	if rs := []rune(s); len(rs) > MaxTeamTitle {
		s = strings.TrimSpace(string(rs[:MaxTeamTitle]))
	}
	if s == "" {
		return "This team"
	}
	return s
}

var frontMatterStart = regexp.MustCompile(`(?m)^---[ \t]*\n(?:[^\n]*\n){0,6}?type:`)

// cleanKnowledgeDoc is the document a model wrote and nothing it said about writing it (#17544): what comes before the front matter (an apology, "here it is") goes, and so does the code
// fence round the document. Words with no front matter in them are no document: "" (the caller assembles one from the extracted knowledge instead).
func cleanKnowledgeDoc(s string) string {
	loc := frontMatterStart.FindStringIndex(s)
	if loc == nil {
		return ""
	}
	fenced := strings.Contains(s[:loc[0]], "```")
	out := s[loc[0]:]
	if fenced {
		if i := strings.LastIndex(out, "```"); i >= 0 && strings.TrimSpace(out[i+3:]) == "" {
			out = strings.TrimRight(out[:i], " \t\n") + "\n"
		}
	}
	return out
}

// DistillTeamKnowledge runs the three-pass knowledge distillation pipeline for a team.
func DistillTeamKnowledge(ctx context.Context, ss *store.SessionStore, ts *store.TeamStore, teamName, coralDir string, progressFn func(DistillProgress)) (*KnowledgeBundle, error) {
	return distillTeam(ctx, ss, ts, teamName, "", coralDir, progressFn)
}

// ErrKnowledgeAgentNotOnTeam: the session asked for is not an agent of this team (unknown, or on another team or none): the same answer for each, so a caller learns nothing about other sessions (#19560).
var ErrKnowledgeAgentNotOnTeam = errors.New("that agent is not on this team")

// DistillAgentKnowledge distills ONE agent of a team into the team's knowledge (#19560, the Operator): its own transcript through the same redaction, limits and passes, writing only its
// own document; the team's index and the other agents' documents stay as they are, and the collaboration pass (it needs more than one agent) is not repeated.
func DistillAgentKnowledge(ctx context.Context, ss *store.SessionStore, ts *store.TeamStore, teamName, sessionID, coralDir string, progressFn func(DistillProgress)) (*KnowledgeBundle, error) {
	if strings.TrimSpace(sessionID) == "" {
		return nil, ErrKnowledgeAgentNotOnTeam
	}
	return distillTeam(ctx, ss, ts, teamName, sessionID, coralDir, progressFn)
}

// OnlyKnowledgeAgent is the one agent of agents whose session is sessionID, or ErrKnowledgeAgentNotOnTeam.
func onlyKnowledgeAgent(agents []agentMeta, sessionID string) ([]agentMeta, error) {
	for _, a := range agents {
		if a.sessionID == sessionID {
			return []agentMeta{a}, nil
		}
	}
	return nil, ErrKnowledgeAgentNotOnTeam
}

// otherAgentsOfRole are the agents of all that share the role of the one whose session is sessionID, without it (#25229).
func otherAgentsOfRole(all []agentMeta, sessionID string) []agentMeta {
	role := ""
	for _, a := range all {
		if a.sessionID == sessionID {
			role = knowledgeRoleName(a.name)
		}
	}
	var out []agentMeta
	for _, a := range all {
		if role != "" && a.sessionID != sessionID && knowledgeRoleName(a.name) == role {
			out = append(out, a)
		}
	}
	return out
}

// KnowledgeAgentOnTeam says whether sessionID is one of the agents a distillation of the team covers; the route asks before it starts a run (no job for a foreign agent).
func KnowledgeAgentOnTeam(ctx context.Context, ss *store.SessionStore, ts *store.TeamStore, teamName, sessionID string) bool {
	agents, err := teamKnowledgeAgentsMeta(ctx, ss, ts, teamName, false)
	if err != nil {
		return false
	}
	_, err = onlyKnowledgeAgent(agents, sessionID)
	return err == nil
}

func distillTeam(ctx context.Context, ss *store.SessionStore, ts *store.TeamStore, teamName, onlySession, coralDir string, progressFn func(DistillProgress)) (*KnowledgeBundle, error) {
	if !ValidKnowledgeTeam(teamName) {
		return nil, ErrBadKnowledgeTeam
	}
	settings, serr := ss.GetSettingsForCLI(ctx)
	if serr != nil { // never run the CLI found on PATH instead of the configured one (#4350)
		return nil, fmt.Errorf("reading Coral's settings: %w", serr)
	}
	claudePath, err := checkClaudeCLI(ctx, settings)
	if err != nil {
		return nil, err
	}

	callTimeout := knowledgeCallTimeoutFromSettings(settings)
	ctx, stop := context.WithTimeout(ctx, knowledgeRunLimit)
	defer stop()

	bundle := &KnowledgeBundle{
		TeamName:  teamName,
		TeamTitle: knowledgeTeamTitle(ctx, ts, teamName),
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
		Agents:    make(map[string]*AgentConcept),
	}

	agents, err := teamKnowledgeAgentsMeta(ctx, ss, ts, teamName, onlySession == "")
	if err != nil {
		return nil, err
	}
	if onlySession != "" {
		all := agents
		if agents, err = onlyKnowledgeAgent(agents, onlySession); err != nil {
			return nil, err
		}
		agents[0].transcript = redactedTranscript(agentTranscript(ctx, ss, onlySession))
		if agents[0].transcript == "" { // nothing to learn from: its earlier document stays, not replaced by one that says there was nothing
			return nil, errors.New("this agent has no session transcript to distill yet")
		}
		// The document is its role's (#25229): the role's other agents are read too, so one agent's run does not replace what the others taught it.
		for _, other := range otherAgentsOfRole(all, onlySession) {
			other.transcript = redactedTranscript(agentTranscript(ctx, ss, other.sessionID))
			agents = append(agents, other)
		}
	}
	call := func(prompt, content string) (string, error) {
		if ctx.Err() != nil {
			return "", fmt.Errorf("distilling took longer than %d minutes and was stopped: %w", int(knowledgeRunLimit/time.Minute), ErrKnowledgeTimeout)
		}
		return callClaudeForKnowledge(ctx, claudePath, callTimeout, prompt, content)
	}
	if onlySession != "" {
		return distillAgentsOpts(bundle, agents, call, coralDir, writeAgentKnowledge, progressFn, true)
	}
	return distillAgents(bundle, agents, call, coralDir, progressFn)
}

// teamKnowledgeAgents lists the agents a team's distillation covers (#4074): every agent on the
// team's board now, awake or asleep, including ones launched onto the board after the team was
// (they have no roster row), and, for a stopped team, the roster members that stopped with it.
// A member stopped on its own has left the team and is not distilled.
func teamKnowledgeAgents(ctx context.Context, ss *store.SessionStore, ts *store.TeamStore, teamName string) ([]agentMeta, error) {
	return teamKnowledgeAgentsMeta(ctx, ss, ts, teamName, true)
}

// teamKnowledgeAgentsMeta is teamKnowledgeAgents, with the transcripts read only when withTranscripts (a run of one agent reads just its own).
func teamKnowledgeAgentsMeta(ctx context.Context, ss *store.SessionStore, ts *store.TeamStore, teamName string, withTranscripts bool) ([]agentMeta, error) {
	live, err := ss.GetBoardSessions(ctx, teamName)
	if err != nil {
		return nil, err
	}
	var team *store.Team
	if ts != nil {
		team, _ = ts.GetTeam(ctx, teamName)
	}

	var agents []agentMeta
	counted := map[string]bool{}
	names := map[string]int{}
	add := func(sessionID, name, prompt string) {
		counted[sessionID] = true
		// Two agents with one name would share one document: the second gets a suffix.
		names[name]++
		if n := names[name]; n > 1 {
			name = fmt.Sprintf("%s (%d)", name, n)
		}
		transcript := ""
		if withTranscripts {
			transcript = redactedTranscript(agentTranscript(ctx, ss, sessionID))
		}
		agents = append(agents, agentMeta{sessionID: sessionID, name: name, role: inferRole(prompt), transcript: transcript})
	}
	for _, ls := range live {
		name := ls.AgentName
		if ls.DisplayName != nil && *ls.DisplayName != "" {
			name = *ls.DisplayName
		}
		prompt := ""
		if ls.Prompt != nil {
			prompt = *ls.Prompt
		}
		add(ls.SessionID, name, prompt)
	}
	if team != nil && team.Status == "stopped" && team.StoppedAt != nil {
		for _, m := range team.Members {
			if m.SessionID == nil || counted[*m.SessionID] || m.Status != "stopped" ||
				m.StoppedAt == nil || *m.StoppedAt != *team.StoppedAt {
				continue
			}
			var cfg struct {
				Prompt string `json:"prompt"`
			}
			json.Unmarshal([]byte(m.AgentConfigJSON), &cfg)
			add(*m.SessionID, m.AgentName, cfg.Prompt)
		}
	}

	if len(agents) == 0 {
		return nil, fmt.Errorf("team %q not found", teamName)
	}
	return agents, nil
}

// agentTranscript is a session's transcript, or, while a restarted or resumed session has none
// yet, the newest one along its resume chain.
func agentTranscript(ctx context.Context, ss *store.SessionStore, sessionID string) string {
	if t, err := loadTranscript(ctx, ss, sessionID); err == nil && t != "" {
		return t
	}
	lineage, _ := ss.GetSessionAncestry(ctx, sessionID)
	for _, item := range lineage {
		if item.SessionID == sessionID {
			continue
		}
		if t, err := loadTranscript(ctx, ss, item.SessionID); err == nil && t != "" {
			return t
		}
	}
	return ""
}

// knowledgeRedactor is the redactor agent knowledge goes through (#4414), replaceable in tests.
var knowledgeRedactor = func() redact.Redactor { return secrets.Redactor() }

// redactKnowledge is s with every secret Coral's rules find replaced. Knowledge comes from agent
// transcripts and board text, is kept for good, shown on the dashboard and put into later agents'
// prompts, so it is redacted where it enters (the transcript sent for distilling), where it is
// written and where it is read (files written before this). An error means it couldn't be checked:
// the caller then keeps nothing.
func redactKnowledge(s string) (string, error) {
	if s == "" {
		return "", nil
	}
	out, err := knowledgeRedactor().Text([]byte(s))
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// redactedTranscript is a transcript ready to send for distilling: redacted, or "" (as if there
// were none) when it couldn't be checked.
func redactedTranscript(t string) string {
	out, err := redactKnowledge(t)
	if err != nil {
		return ""
	}
	return out
}

// distillAgents runs the three passes over the agents with call (the Claude CLI) and writes
// the bundle. An agent whose extraction fails is reported in FailedAgents and keeps its
// earlier knowledge; when every extraction fails, the run fails and nothing is written.
func distillAgents(bundle *KnowledgeBundle, agents []agentMeta, call func(prompt, content string) (string, error), coralDir string, progressFn func(DistillProgress)) (*KnowledgeBundle, error) {
	return distillAgentsWith(bundle, agents, call, coralDir, writeKnowledgeBundle, progressFn)
}

// distillAgentsWith is distillAgents with the place the finished bundle goes: the team's live knowledge for a person's run, a candidate beside it for an automatic one (#13928).
func distillAgentsWith(bundle *KnowledgeBundle, agents []agentMeta, call func(prompt, content string) (string, error), coralDir string, write func(coralDir string, bundle *KnowledgeBundle) error, progressFn func(DistillProgress)) (*KnowledgeBundle, error) {
	return distillAgentsOpts(bundle, agents, call, coralDir, write, progressFn, false)
}

// distillAgentsOpts is distillAgentsWith; single is a run of one agent (#19560): the collaboration pass, which compares agents, is not made.
func distillAgentsOpts(bundle *KnowledgeBundle, agents []agentMeta, call func(prompt, content string) (string, error), coralDir string, write func(coralDir string, bundle *KnowledgeBundle) error, progressFn func(DistillProgress), single bool) (*KnowledgeBundle, error) {
	teamName := bundle.TeamName
	shown := bundle.TeamTitle
	if shown == "" {
		shown = teamName
	}
	total := len(agents)

	// ── Pass 1: Individual agent knowledge extraction ──
	failed := map[string]bool{}
	attempted := 0
	var timedOut error // the first call that ran out of time: every later call is skipped with its error (#15272)
	inner := call
	call = func(prompt, content string) (string, error) {
		if timedOut != nil {
			return "", timedOut
		}
		out, err := inner(prompt, content)
		if errors.Is(err, ErrKnowledgeTimeout) {
			timedOut = err
		}
		return out, err
	}
	memberRaw := map[string]string{} // what pass 1 said of each agent, by agent name
	for i, a := range agents {
		if progressFn != nil {
			progressFn(DistillProgress{Phase: "extracting", Agent: a.name, Total: total, Completed: i})
		}
		if a.transcript == "" {
			continue
		}
		attempted++
		prompt := fmt.Sprintf(pass1Prompt, a.name, a.role)
		result, err := call(prompt, a.transcript)
		if err != nil {
			failed[a.name] = true
			bundle.FailedAgents = append(bundle.FailedAgents, DistillFailure{Agent: a.name, Error: err.Error()})
			continue
		}
		memberRaw[a.name] = result
	}
	if attempted > 0 && len(bundle.FailedAgents) == attempted {
		// Nothing new to write: keep the team's earlier knowledge as a whole.
		return nil, fmt.Errorf("no agent's knowledge could be extracted (%d of %d failed): %s",
			attempted, attempted, bundle.FailedAgents[0].Error)
	}

	// One entry per role, not per numbered agent (#25229): Frontend Dev, Frontend Dev 2 and Frontend Dev 3 are one document, built from what pass 1 said of each of them.
	groups := groupKnowledgeAgents(agents)
	bundle.members = map[string][]string{}
	roleFailed := map[string]bool{}
	for _, g := range groups {
		concept := &AgentConcept{AgentName: g.name, Role: g.role}
		var parts []string
		tried, lost := 0, 0
		for _, m := range g.members {
			bundle.members[g.name] = append(bundle.members[g.name], m.name)
			if m.transcript == "" {
				continue
			}
			tried++
			if failed[m.name] {
				lost++
				continue
			}
			parts = append(parts, memberRaw[m.name])
			if len(g.members) > 1 {
				parts[len(parts)-1] = fmt.Sprintf("### From %s\n\n%s", m.name, memberRaw[m.name])
			}
		}
		switch {
		case tried == 0:
			concept.Pass1Raw = "No session transcript available for this agent."
		case lost == tried: // not the error text: this goes into the other agents' documents
			concept.Pass1Raw = "Knowledge extraction failed for this agent in this run."
			roleFailed[g.name] = true
		default:
			concept.Pass1Raw = strings.Join(parts, "\n\n")
			if lost > 0 {
				concept.Pass1Raw += fmt.Sprintf("\n\n(Extraction failed for %d of this role's agents in this run.)", lost)
			}
		}
		bundle.Agents[g.name] = concept
	}
	failed = roleFailed
	agents = make([]agentMeta, 0, len(groups))
	for _, g := range groups {
		agents = append(agents, agentMeta{name: g.name, role: g.role})
	}
	total = len(agents)

	// ── Pass 2: Cross-reference collaboration patterns ──
	if progressFn != nil {
		progressFn(DistillProgress{Phase: "cross-referencing", Total: total, Completed: total})
	}

	var agentSummaries strings.Builder
	for _, a := range agents {
		concept := bundle.Agents[a.name]
		fmt.Fprintf(&agentSummaries, "### Agent: %s (Role: %s)\n\n%s\n\n---\n\n", a.name, a.role, concept.Pass1Raw)
	}

	collabResult := "No collaboration analysis is available for this run."
	if !single {
		collabPrompt := fmt.Sprintf(pass2Prompt, teamName, agentSummaries.String())
		res, err := call(collabPrompt, "")
		if err != nil {
			bundle.CollaborationError = err.Error()
		} else {
			collabResult = res
		}
	}

	// Store pass2 on all agents
	for _, concept := range bundle.Agents {
		concept.Pass2Raw = collabResult
	}

	// Parse links from collaboration result
	bundle.Links = parseCollabLinks(collabResult, agents)

	// ── Pass 3: Convert to OKF format ──
	now := time.Now().UTC().Format(time.RFC3339)
	for i, a := range agents {
		if progressFn != nil {
			progressFn(DistillProgress{Phase: "formatting", Agent: a.name, Total: total, Completed: i})
		}
		if failed[a.name] {
			// Its earlier file (if any) stays; nothing new was learned about it.
			delete(bundle.Agents, a.name)
			continue
		}

		concept := bundle.Agents[a.name]
		slug := slugify(a.name)
		tags := fmt.Sprintf("%s, %s, %s", a.role, teamName, slug)

		prompt := fmt.Sprintf(pass3Prompt,
			a.name, a.role, shown,
			a.name, a.name, shown,
			tags, now,
			concept.Pass1Raw, collabResult)

		result, err := call(prompt, "")
		if doc := cleanKnowledgeDoc(result); err != nil || doc == "" {
			// Fallback: assemble OKF manually from pass1+pass2
			concept.FinalMD = assembleOKFFallback(a.name, a.role, shown, now, concept.Pass1Raw, collabResult)
		} else {
			concept.FinalMD = doc
		}
	}

	// Build index.md: a failed agent is listed only if it has earlier knowledge to link to.
	indexed := make([]agentMeta, 0, len(agents))
	for _, a := range agents {
		if !failed[a.name] || LoadAgentKnowledge(coralDir, teamName, a.name) != "" {
			indexed = append(indexed, a)
		}
	}
	bundle.IndexMD = buildIndexMD(teamName, now, indexed, bundle)

	// Write to disk
	if err := write(coralDir, bundle); err != nil {
		return bundle, fmt.Errorf("knowledge distilled but failed to write: %w", err)
	}

	if progressFn != nil {
		progressFn(DistillProgress{Phase: "complete", Total: total, Completed: total})
	}

	return bundle, nil
}

// ErrKnowledgeTimeout: a call to the CLI ran out of time (its own limit, or the whole run's). A run makes no further call after one (#15272): a CLI that does not answer once will not answer
// the next call either, and each would cost its full limit.
var ErrKnowledgeTimeout = errors.New("the CLI call timed out")

// knowledgeRunLimit is the longest a whole distillation may take; it ends with an error that says so (#15272).
const knowledgeRunLimit = 10 * time.Minute

// ErrBadKnowledgeTeam: a team name that can't name a knowledge folder (#3518).
var ErrBadKnowledgeTeam = errors.New("invalid team name for knowledge")

// ValidKnowledgeTeam reports whether name can name a team's knowledge folder: one plain path
// component, so every read and write stays inside <coral>/agent_knowledge (#3518); no ':'
// either (a Windows alternate data stream).
func ValidKnowledgeTeam(name string) bool {
	return name != "" && len(name) <= 128 && name != "." && name != ".." &&
		!strings.ContainsAny(name, "/\\:\x00") && filepath.Base(name) == name &&
		safefs.CheckName(name) == nil // a Windows device name, or a trailing dot or space (#3671)
}

// knowledgeTeamDir is a team's knowledge folder, or ErrBadKnowledgeTeam.
func knowledgeTeamDir(coralDir, teamName string) (string, error) {
	if !ValidKnowledgeTeam(teamName) {
		return "", ErrBadKnowledgeTeam
	}
	dir := filepath.Join(coralDir, "agent_knowledge", teamName)
	keepLegacyAgentFilesAgentFiles(dir)
	return dir, nil
}

// ReadKnowledgeBundle reads an existing knowledge bundle from disk.
func ReadKnowledgeBundle(coralDir, teamName string) (*KnowledgeBundle, error) {
	dir, err := knowledgeTeamDir(coralDir, teamName)
	if err != nil {
		return nil, err
	}
	indexPath := filepath.Join(dir, "index.md")
	indexInfo, err := os.Stat(indexPath)
	if os.IsNotExist(err) {
		return nil, nil
	}

	bundle := &KnowledgeBundle{
		TeamName: teamName,
		Agents:   make(map[string]*AgentConcept),
	}
	if indexInfo != nil {
		bundle.IndexUpdatedAt = modTime(indexInfo)
	}

	indexData, err := os.ReadFile(indexPath)
	if err != nil {
		return nil, err
	}
	// Redacted on the way out too, for files written before knowledge was redacted (#4414).
	if bundle.IndexMD, err = redactKnowledge(string(indexData)); err != nil {
		return nil, fmt.Errorf("knowledge could not be checked for secrets: %w", err)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}

	for _, e := range entries {
		if e.IsDir() || e.Name() == "index.md" || e.Name() == "collaboration.md" || !strings.HasSuffix(e.Name(), ".md") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		md, err := redactKnowledge(string(data))
		if err != nil {
			continue // unchecked knowledge is not shown
		}
		name := strings.TrimSuffix(e.Name(), ".md")
		updated := ""
		if info, err := e.Info(); err == nil {
			updated = modTime(info)
		}
		bundle.Agents[name] = &AgentConcept{
			AgentName: name,
			FinalMD:   md,
			UpdatedAt: updated,
		}
	}

	return bundle, nil
}

// modTime is a file's last change as RFC 3339 in UTC.
func modTime(info os.FileInfo) string { return info.ModTime().UTC().Format(time.RFC3339) }

// LoadAgentKnowledge reads the OKF knowledge file for a specific agent on a team.
func LoadAgentKnowledge(coralDir, teamName, agentName string) string {
	slug := slugify(agentName)
	dir, err := knowledgeTeamDir(coralDir, teamName)
	if err != nil {
		return ""
	}
	path := filepath.Join(dir, slug+".md")
	data, err := os.ReadFile(path)
	if err != nil { // "Frontend Dev 2" reads the document of its role, "Frontend Dev" (#25229)
		role := slugify(knowledgeRoleName(agentName))
		if role == "" || role == slug {
			return ""
		}
		if data, err = os.ReadFile(filepath.Join(dir, role+".md")); err != nil {
			return ""
		}
	}
	// Redacted on the way out too (files written before #4414); unchecked knowledge is none.
	md, err := redactKnowledge(string(data))
	if err != nil {
		return ""
	}
	return md
}

// WriteKnowledgeFile writes a single agent's knowledge file to disk, redacted; redacted says
// whether a secret was replaced.
func WriteKnowledgeFile(coralDir, teamName, agentName, content string) (redacted bool, err error) {
	dir, err := knowledgeTeamDir(coralDir, teamName)
	if err != nil {
		return false, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return false, err
	}
	slug := slugify(agentName)
	md, err := redactKnowledge(content) // #4414: never written unredacted
	if err != nil {
		return false, fmt.Errorf("knowledge not written: it could not be checked for secrets: %w", err)
	}
	return md != content, secfile.WriteFileNoFollow(filepath.Join(dir, slug+".md"), []byte(md), 0o600)
}

// WriteKnowledgeIndex writes the team's index.md knowledge file.
func WriteKnowledgeIndex(coralDir, teamName, content string) error {
	dir, err := knowledgeTeamDir(coralDir, teamName)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	md, err := redactKnowledge(content) // #4414: never written unredacted
	if err != nil {
		return fmt.Errorf("knowledge not written: it could not be checked for secrets: %w", err)
	}
	return secfile.WriteFileNoFollow(filepath.Join(dir, "index.md"), []byte(md), 0o600)
}

const (
	// KnowledgeTimeoutSettingKey is the user setting for the per-call
	// timeout in seconds. Minimum 30s.
	KnowledgeTimeoutSettingKey = setreg.KnowledgeTimeoutS
)

// knowledgeCallTimeoutFromSettings resolves the per-call timeout from user
// settings. Falls back to the default when unset or invalid.
func knowledgeCallTimeoutFromSettings(settings map[string]string) time.Duration {
	return time.Duration(setreg.Int(settings, KnowledgeTimeoutSettingKey)) * time.Second
}

// checkClaudeCLI verifies the Claude CLI is installed and can run
// non-interactively. Returns the path or an error.
func checkClaudeCLI(ctx context.Context, settings map[string]string) (string, error) {
	claudePath, err := agent.FindCLI(settings, at.Claude)
	if err != nil {
		return "", err
	}
	checkCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := executil.Command(checkCtx, claudePath, "--version")
	cmd.Env = agent.CLIEnv(os.Environ(), claudePath) // an npm-installed CLI runs with its own node (#5899)
	setSysProcAttr(cmd)
	executil.NoCwdSearch(cmd) // Windows: a claude.cmd shim looks for node in the current folder first, so a repository's node.exe would run
	out, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("claude CLI not ready (may need authentication): %s", strings.TrimSpace(string(out)))
	}
	// Signed out: the run ends at once, before any call (#5469). Fresh, so a person who has just signed in is not refused on an old answer.
	if err := agentsignin.RequireFresh(ctx, at.Claude, claudePath); err != nil {
		return "", err
	}
	return claudePath, nil
}

// callClaudeForKnowledge calls Claude with a system prompt and optional content.
func callClaudeForKnowledge(ctx context.Context, claudePath string, timeout time.Duration, systemPrompt, content string) (string, error) {
	input := systemPrompt
	if content != "" {
		if len(content) > maxKnowledgeTranscriptChars {
			half := maxKnowledgeTranscriptChars / 2
			content = content[:half] + "\n\n[... middle of transcript truncated ...]\n\n" + content[len(content)-half:]
		}
		input = systemPrompt + "\n\n---\n\nSession transcript:\n\n" + content
	}

	if err := agentsignin.Require(ctx, at.Claude, claudePath); err != nil {
		return "", err
	}
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	// The prompt and the transcript go on stdin, never in argv, where any local user
	// could read them in the process list while the call runs (#3519).
	cmd := executil.Command(callCtx, claudePath,
		"--print",
		"--model", "sonnet",
		"--no-session-persistence",
	)
	cmd.Env = agent.CLIEnv(os.Environ(), claudePath) // an npm-installed CLI runs with its own node (#5899)
	cmd.Stdin = strings.NewReader(input)
	setSysProcAttr(cmd)
	executil.NoCwdSearch(cmd) // Windows: a claude.cmd shim looks for node in the current folder first, so a repository's node.exe would run
	out, err := cmd.CombinedOutput()
	if err != nil {
		detail := strings.TrimSpace(string(out))
		if callCtx.Err() == context.DeadlineExceeded {
			return "", fmt.Errorf("claude CLI timed out after %v (may need authentication): %w", timeout, ErrKnowledgeTimeout)
		}
		if detail != "" {
			return "", fmt.Errorf("claude CLI failed: %w: %s", err, detail)
		}
		return "", fmt.Errorf("claude CLI failed: %w", err)
	}
	return strings.TrimSpace(string(out)), nil
}

// writeKnowledgeBundle writes the OKF bundle to disk.
func writeKnowledgeBundle(coralDir string, bundle *KnowledgeBundle) error {
	dir, err := knowledgeTeamDir(coralDir, bundle.TeamName)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}

	// Everything is redacted before anything is written: a document that can't be checked stops
	// the write (#4414).
	index, err := redactKnowledge(bundle.IndexMD)
	if err != nil {
		return fmt.Errorf("knowledge not written: it could not be checked for secrets: %w", err)
	}
	finals := make(map[string]string, len(bundle.Agents))
	for name, concept := range bundle.Agents {
		md, err := redactKnowledge(concept.FinalMD)
		if err != nil {
			return fmt.Errorf("knowledge not written: it could not be checked for secrets: %w", err)
		}
		finals[name], concept.FinalMD = md, md
	}
	bundle.IndexMD = index

	// Write index.md
	if err := secfile.WriteFileNoFollow(filepath.Join(dir, "index.md"), []byte(index), 0o600); err != nil {
		return err
	}

	// Write each agent's OKF file
	for name, md := range finals {
		slug := slugify(name)
		path := filepath.Join(dir, slug+".md")
		if err := secfile.WriteFileNoFollow(path, []byte(md), 0o600); err != nil {
			return err
		}
	}
	retireNumberedKnowledge(dir, bundle)
	return nil
}

// retireNumberedKnowledge moves the old per-agent documents of a role ("frontend-dev-2.md") into a retired/ folder beside them once the role's own document ("frontend-dev.md") has been written (#25229). Nothing is
// deleted: a person's edit of one stays there. Only a plain file named for an agent of a role in this run is moved, never the role's own document, and a retired folder that is not a plain folder is left alone.
func retireNumberedKnowledge(dir string, bundle *KnowledgeBundle) {
	retired := filepath.Join(dir, "retired")
	for role, members := range bundle.members {
		if _, written := bundle.Agents[role]; !written || slugify(role) == "" {
			continue
		}
		for _, m := range members {
			slug := slugify(m)
			if slug == "" || slug == slugify(role) {
				continue
			}
			from := filepath.Join(dir, slug+".md")
			if info, err := os.Lstat(from); err != nil || !info.Mode().IsRegular() {
				continue
			}
			if info, err := os.Lstat(retired); err == nil && !info.IsDir() {
				return
			} else if err != nil && os.MkdirAll(retired, 0o700) != nil {
				return
			}
			to := filepath.Join(retired, slug+".md")
			for n := 2; ; n++ { // never over an earlier retired file
				if _, err := os.Lstat(to); err != nil {
					break
				}
				to = filepath.Join(retired, fmt.Sprintf("%s-%d.md", slug, n))
			}
			_ = fsreplace.Rename(from, to)
		}
	}
}

// writeAgentKnowledge writes the documents of the agents in the bundle and nothing else: a run of one agent leaves the team's index and the other documents as they are (#19560). Every document is
// redacted before any is written, as writeKnowledgeBundle does.
func writeAgentKnowledge(coralDir string, bundle *KnowledgeBundle) error {
	dir, err := knowledgeTeamDir(coralDir, bundle.TeamName)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	finals := make(map[string]string, len(bundle.Agents))
	for name, concept := range bundle.Agents {
		md, err := redactKnowledge(concept.FinalMD)
		if err != nil {
			return fmt.Errorf("knowledge not written: it could not be checked for secrets: %w", err)
		}
		finals[name], concept.FinalMD = md, md
	}
	// An agent name is a person's text: only its slug (letters, digits, '-' and '_', no separator, no dot, no device name) reaches a path, and a name with none is refused.
	for name, md := range finals {
		slug := slugify(name)
		if slug == "" {
			return fmt.Errorf("knowledge not written: agent name %q has no letters or digits to name a file", name)
		}
		if err := secfile.WriteFileNoFollow(filepath.Join(dir, slug+".md"), []byte(md), 0o600); err != nil {
			return err
		}
	}
	retireNumberedKnowledge(dir, bundle)
	return nil
}

// buildIndexMD generates the OKF index document for the team.
func buildIndexMD(teamName, timestamp string, agents []agentMeta, bundle *KnowledgeBundle) string {
	var b strings.Builder
	shown := bundle.TeamTitle
	if shown == "" {
		shown = teamName
	}
	fmt.Fprintf(&b, "---\ntype: Team Knowledge Bundle\ntitle: %s\n", shown)
	fmt.Fprintf(&b, "description: Distilled institutional knowledge for %s\n", shown)

	var tagParts []string
	for _, a := range agents {
		tagParts = append(tagParts, slugify(a.name))
	}
	fmt.Fprintf(&b, "tags: [%s]\n", strings.Join(tagParts, ", "))
	fmt.Fprintf(&b, "timestamp: %s\n---\n\n", timestamp)

	fmt.Fprintf(&b, "# %s — Team Knowledge\n\n", shown)
	fmt.Fprintf(&b, "Auto-distilled from agent session histories.\n\n")

	fmt.Fprintf(&b, "## Agents\n\n")
	for _, a := range agents {
		slug := slugify(a.name)
		fmt.Fprintf(&b, "- [%s](./%s.md) — %s\n", a.name, slug, a.role)
	}

	if len(bundle.Links) > 0 {
		fmt.Fprintf(&b, "\n## Collaboration Links\n\n")
		for _, link := range bundle.Links {
			fromSlug := slugify(link.From)
			toSlug := slugify(link.To)
			fmt.Fprintf(&b, "- [%s](./%s.md) → [%s](./%s.md): %s\n",
				link.From, fromSlug, link.To, toSlug, link.Description)
		}
	}

	return b.String()
}

// parseCollabLinks extracts agent-to-agent links from the collaboration analysis.
func parseCollabLinks(collabResult string, agents []agentMeta) []KnowledgeLink {
	var links []KnowledgeLink
	agentNames := make(map[string]bool)
	for _, a := range agents {
		agentNames[strings.ToLower(a.name)] = true
	}

	lines := strings.Split(collabResult, "\n")
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "- ") && !strings.HasPrefix(line, "* ") {
			continue
		}
		// Look for "Agent → Agent" or "Agent -> Agent" patterns
		for _, sep := range []string{" → ", " -> ", " hands off to ", " signals ", " depends on ", " communicates with "} {
			if idx := strings.Index(line, sep); idx > 0 {
				before := extractAgentName(line[:idx], agentNames)
				after := extractAgentName(line[idx+len(sep):], agentNames)
				if before != "" && after != "" && before != after {
					links = append(links, KnowledgeLink{
						From:        before,
						To:          after,
						Relation:    strings.TrimSpace(sep),
						Description: strings.TrimLeft(line, "-* "),
					})
				}
			}
		}
	}
	return links
}

// extractAgentName finds the first known agent name in a text fragment.
func extractAgentName(text string, known map[string]bool) string {
	text = strings.TrimSpace(text)
	// Try exact match first
	for name := range known {
		if strings.EqualFold(text, name) {
			return text
		}
	}
	// Try finding a known name as a word
	words := strings.Fields(text)
	for _, w := range words {
		clean := strings.Trim(w, ".,;:\"'()[]")
		if known[strings.ToLower(clean)] {
			return clean
		}
	}
	return ""
}

// Slugify converts a name to a URL-safe slug.
func Slugify(name string) string {
	return slugify(name)
}

// slugify is an agent's file name in the knowledge folder. A hand-written note is note-<slug>.md (knowledge_note.go): an agent named "note-x" would have written the same file and been read as a note, so an agent's slug
// that starts with "note-" gets a '_' at the end. A note's name never ends in '_' (noteSlug), so the two can never be the same file (#17974).
func slugify(name string) string {
	slug := slugifyBase(name)
	if strings.HasPrefix(slug, NoteFilePrefix) {
		slug += "_"
	}
	return slug
}

func slugifyBase(name string) string {
	s := strings.ToLower(name)
	s = strings.ReplaceAll(s, " ", "-")
	var clean strings.Builder
	for _, c := range s {
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' {
			clean.WriteRune(c)
		}
	}
	// A slug names a file (<slug>.md): one that is a Windows device name ("con", "nul", "com1")
	// gets a '_', the same for every read and write (#3671).
	slug := clean.String()
	if slug != "" && safefs.CheckName(slug) != nil {
		slug += "_"
	}
	return slug
}

func assembleOKFFallback(agentName, role, teamName, timestamp, pass1, collab string) string {
	slug := slugify(agentName)
	return fmt.Sprintf(`---
type: Agent Knowledge
title: %s
description: Institutional knowledge for %s on team %s
tags: [%s, %s, %s]
timestamp: %s
---

# %s

%s

## Collaboration

%s
`, agentName, agentName, teamName, role, teamName, slug, timestamp, agentName, pass1, collab)
}
