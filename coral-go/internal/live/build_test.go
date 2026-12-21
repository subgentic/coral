package live

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/secrets"
	"github.com/subgentic/coral/pkg/redact"
)

// Coral Live slice 1 (#21014, design note v2): the frame is a closed type built from named fields, the posts are scanned and withheld
// with 5 before and 5 after a hit, a hidden agent's posts and any real name or @mention never reach it.

func hubScan() redact.Redactor { return secrets.HubRedactor(func() bool { return true }) }

func twoAgents() []AgentFacts {
	return []AgentFacts{
		{RealName: "Backend Dev", Role: "backend", Status: StatusWorking, TaskTitle: "Fix the login page", Shown: true},
		{RealName: "Ada Lovelace", Role: "", Status: StatusIdle, Shown: true},
		{RealName: "QA Engineer", Role: "qa", Status: StatusAsleep, Shown: false},
	}
}

func post(author, text string, at int) PostFacts {
	return PostFacts{Author: author, Text: text, At: time.Unix(int64(1700000000+at), 0)}
}

// The frame is a closed list of names. A field added to it fails here until the list, the design note and Security's read change too.
func TestFrameFieldCensus(t *testing.T) {
	names := func(v any) []string {
		var out []string
		rt := reflect.TypeOf(v)
		for i := 0; i < rt.NumField(); i++ {
			out = append(out, rt.Field(i).Name+":"+rt.Field(i).Type.String())
		}
		sort.Strings(out)
		return out
	}
	require.Equal(t, []string{"Agents:[]live.Agent", "Posts:[]live.Post", "Seq:uint64", "Team:string", "V:int"}, names(Frame{}))
	require.Equal(t, []string{"Chat:[]live.Chat", "Name:string", "Role:string", "Status:string", "Task:string"}, names(Agent{}))
	require.Equal(t, []string{"At:int64", "From:string", "Text:string", "W:bool"}, names(Post{}))
	require.Equal(t, []string{"At:int64", "From:string", "Text:string", "W:bool"}, names(Chat{}))
}

// Every field of the input is filled with a unique marker: only the public ones may come out, and a real name only as the shown agent's own Name field (task #28207).
func TestNothingButTheNamedFieldsComesOut(t *testing.T) {
	agents := []AgentFacts{{RealName: "REALNAME-9f3", Role: "pub-role", Status: StatusWorking, TaskTitle: "TITLE-1", Shown: true}}
	f := Build(Input{Agents: agents, Posts: []PostFacts{post("REALNAME-9f3", "hello there", 1)}}, Options{Seq: 7}, hubScan())
	raw, err := json.Marshal(f)
	require.NoError(t, err)
	s := string(raw)
	require.Equal(t, 1, strings.Count(s, "REALNAME-9f3"), "the display name is in the frame once, as the agent's name (task #28207), never in a post or a label")
	require.Equal(t, "REALNAME-9f3", f.Agents[0].Name)
	require.Contains(t, s, `"v":1`)
	require.Contains(t, s, `"seq":7`)
	require.Contains(t, s, "pub-role")
	require.Contains(t, s, "TITLE-1")
	require.NotContains(t, s, "CLI-1", "the CLI is not on the wire")
	require.Equal(t, "pub-role", f.Posts[0].From, "a post is signed with the role")
}

func TestLabelFallsBackToRoleThenAgentN(t *testing.T) {
	f := Build(Input{Agents: twoAgents()}, Options{}, hubScan())
	require.Len(t, f.Agents, 2, "a hidden agent is not in the frame")
	require.Equal(t, "backend", f.Agents[0].Role)
	require.Equal(t, "Agent 2", f.Agents[1].Role, "no role: Agent N by its place among the shown")
	for _, a := range f.Agents {
		require.NotEqual(t, "QA Engineer", a.Role)
		require.NotEqual(t, "qa", a.Role, "a hidden agent's role is not shown")
	}
	require.Equal(t, "asleep", string(StatusAsleep))
}

// Security build MUST 5: a hidden agent's posts are withheld, and a real name or an @mention in a post is replaced or the post is withheld.
func TestHiddenAgentsPostsAndRealNamesAreNotShown(t *testing.T) {
	in := Input{Agents: twoAgents(), Posts: []PostFacts{
		post("QA Engineer", "tests are green", 1),
		post("Backend Dev", "thanks @Ada Lovelace, merging now", 2),
		post("Backend Dev", "@QA Engineer please look", 3),
		post("Backend Dev", "ping @someone-unknown about it", 4),
		post("Backend Dev", "Backend Dev finished the page", 5),
	}}
	f := Build(in, Options{}, hubScan())
	raw, _ := json.Marshal(withoutNames(f))
	for _, bad := range []string{"QA Engineer", "Ada Lovelace", "Backend Dev", "@someone", "@QA", "tests are green"} {
		require.NotContains(t, string(raw), bad)
	}
	require.Contains(t, string(raw), "thanks Agent 2, merging now", "a shown agent's @mention becomes its public label")
	require.Contains(t, string(raw), "backend finished the page", "a real name becomes the public label")
}

func TestCorpusIsWithheldAndNeighboursToo(t *testing.T) {
	var posts []PostFacts
	for i := 0; i < 14; i++ {
		posts = append(posts, post("Backend Dev", fmt.Sprintf("plain note %d", i), i))
	}
	posts[7].Text = "deploy with api_key=" + "sk_live_" + strings.Repeat("a1B2", 6)
	f := Build(Input{Agents: twoAgents(), Posts: posts}, Options{}, hubScan())
	raw, _ := json.Marshal(withoutNames(f))
	require.NotContains(t, string(raw), "sk_live_")
	shown := 0
	for _, p := range f.Posts {
		if !p.W {
			shown++
		}
	}
	require.Equal(t, 3, shown, "14 posts, a hit at 7: 5 before and 5 after are withheld, so 0, 1 and 13 stay")
	require.Equal(t, "plain note 0", f.Posts[0].Text)
	require.Equal(t, "plain note 1", f.Posts[1].Text)
	require.True(t, f.Posts[2].W, "5 before the hit are withheld")
	require.Equal(t, "plain note 13", f.Posts[len(f.Posts)-1].Text)
}

func TestWithheldRunIsOneMarkerWithNoCount(t *testing.T) {
	var posts []PostFacts
	for i := 0; i < 14; i++ {
		posts = append(posts, post("Backend Dev", fmt.Sprintf("plain note %d", i), i))
	}
	posts[7].Text = "token: " + "ghp_" + strings.Repeat("x9Y8", 9)
	f := Build(Input{Agents: twoAgents(), Posts: posts}, Options{}, hubScan())
	markers := 0
	for _, p := range f.Posts {
		if p.W {
			markers++
			require.Equal(t, Post{W: true}, p, "a withheld post is {w:true} and nothing else")
		}
	}
	require.Equal(t, 1, markers, "a run of withheld posts is one marker, so a count does not leak")
}

type errRedactor struct{ redact.Redactor }

func (errRedactor) Text([]byte) ([]byte, error) { return nil, errors.New("rules failed") }

func TestScanErrorWithholdsEverythingFailClosed(t *testing.T) {
	f := Build(Input{Agents: twoAgents(), Posts: []PostFacts{post("Backend Dev", "hello", 1)}}, Options{}, errRedactor{hubScan()})
	require.Len(t, f.Posts, 1)
	require.True(t, f.Posts[0].W)
	require.Empty(t, f.Agents[0].Task, "a task title that cannot be judged is dropped")
	f = Build(Input{Agents: twoAgents(), Posts: []PostFacts{post("Backend Dev", "hello", 1)}}, Options{}, redact.Refuse)
	require.True(t, f.Posts[0].W, "the refusing redactor withholds too")
}

func TestPathsIdsAndControlCharactersAreNotShown(t *testing.T) {
	in := Input{Agents: twoAgents(), Posts: []PostFacts{
		post("Backend Dev", "see coral://artifacts/abc123 for it", 1),
		post("Backend Dev", "edited /Users/someone/work/file.go today", 2),
		post("Backend Dev", "zero\u200bwidth and \u202eright-to-left", 3),
		post("Backend Dev", strings.Repeat("x", 900), 4),
	}}
	f := Build(in, Options{}, hubScan())
	raw, _ := json.Marshal(withoutNames(f))
	s := string(raw)
	require.NotContains(t, s, "coral://")
	require.NotContains(t, s, "/Users/")
	require.NotContains(t, s, "\u200b")
	require.NotContains(t, s, "\u202e")
	require.Equal(t, "see for it", strings.Join(strings.Fields(f.Posts[0].Text), " "), "an id is cut out")
	require.Len(t, []rune(f.Posts[len(f.Posts)-1].Text), 500, "a post is cut at 500 characters")
}

func TestOnlyTheLast50Posts(t *testing.T) {
	var posts []PostFacts
	for i := 0; i < 80; i++ {
		posts = append(posts, post("Backend Dev", fmt.Sprintf("note %d", i), i))
	}
	f := Build(Input{Agents: twoAgents(), Posts: posts}, Options{}, hubScan())
	require.Len(t, f.Posts, 50)
	require.Equal(t, "note 30", f.Posts[0].Text)
}

func TestFrameDoesNotCarryTimesOrSeqFromTheInputRows(t *testing.T) {
	f := Build(Input{Agents: twoAgents(), Posts: []PostFacts{post("Backend Dev", "hi", 5)}}, Options{Seq: 3}, hubScan())
	require.Equal(t, 1, f.V)
	require.Equal(t, uint64(3), f.Seq)
	require.Equal(t, int64(1700000005), f.Posts[0].At)
}

// Security's MUST 1 on slice 1: a character whose lower case has another length (İ, Ⱥ) before a name must not shift the cut and leak the name or panic.
func TestUnusualCaseCharactersBeforeANameDoNotLeakIt(t *testing.T) {
	for _, pre := range []string{"İ", "İİİ", "Ⱥ", "ȺȺ İ", "ẞ"} {
		in := Input{Agents: twoAgents(), Posts: []PostFacts{
			post("Backend Dev", pre+" thanks Backend Dev and BACKEND dev, also @Ada Lovelace", 1),
			post("Backend Dev", pre+"qa engineer is here", 2), // a hidden agent's name, any case
		}}
		require.NotPanics(t, func() {
			f := Build(in, Options{}, hubScan())
			raw, _ := json.Marshal(withoutNames(f))
			low := strings.ToLower(string(raw))
			for _, bad := range []string{"backend dev", "ada lovelace", "qa engineer"} {
				require.NotContains(t, low, bad, "pre=%q", pre)
			}
		})
	}
}

// MUST 2: the task title takes the same name rule as a post.
func TestTaskTitleNamesAreReplacedOrDropped(t *testing.T) {
	ag := twoAgents()
	ag[0].TaskTitle = "Help Ada Lovelace with the page"
	ag[1].TaskTitle = "Ask QA Engineer to retest"
	f := Build(Input{Agents: ag}, Options{}, hubScan())
	require.Equal(t, "Help Agent 2 with the page", f.Agents[0].Task, "a shown agent's name in a title becomes its role")
	require.Empty(t, f.Agents[1].Task, "a title that names a hidden agent is dropped")
	ag[0].TaskTitle = "Tell @nobody-we-know about it"
	require.Empty(t, Build(Input{Agents: ag}, Options{}, hubScan()).Agents[0].Task, "an unknown @mention drops the title")
}

// SHOULD 1 and 2: the status is one of four words; a role is scanned like any text.
func TestStatusIsOneOfFourWordsAndRoleIsScanned(t *testing.T) {
	ag := twoAgents()
	ag[0].Status = Status("working on /Users/someone/secret")
	ag[0].Role = "api_key=" + "sk_live_" + strings.Repeat("a1B2", 6)
	f := Build(Input{Agents: ag}, Options{}, hubScan())
	require.Equal(t, "idle", f.Agents[0].Status)
	require.Equal(t, "Agent 1", f.Agents[0].Role, "a role with a secret is not shown")
	raw, _ := json.Marshal(withoutNames(f))
	require.NotContains(t, string(raw), "sk_live_")
}

// QA Engineer's items on slice 1 (#21026): split names, role closed like text, short names on word boundaries.
func TestNamesSplitByWhiteSpaceAreStillNames(t *testing.T) {
	for _, split := range []string{"Backend  Dev", "Backend\nDev", "Backend Dev", "backend \t dev", "BACKEND DEV"} {
		f := Build(Input{Agents: twoAgents(), Posts: []PostFacts{post("Ada Lovelace", "thanks "+split+" for it", 1)}}, Options{}, hubScan())
		raw, _ := json.Marshal(withoutNames(f))
		require.NotContains(t, strings.ToLower(string(raw)), "dev", "split=%q", split)
		require.Equal(t, "thanks backend for it", f.Posts[0].Text, "split=%q", split)
	}
	hidden := Build(Input{Agents: twoAgents(), Posts: []PostFacts{post("Ada Lovelace", "ask QA  Engineer", 1)}}, Options{}, hubScan())
	require.True(t, hidden.Posts[0].W, "a hidden agent's name split by spaces withholds the post")
}

func TestARoleThatNamesSomeoneIsNotShown(t *testing.T) {
	ag := twoAgents()
	ag[0].Role = "Ada Lovelace's helper"
	f := Build(Input{Agents: ag}, Options{}, hubScan())
	require.Equal(t, "Agent 1", f.Agents[0].Role)
	ag[0].Role = "see coral://artifacts/abc"
	require.Equal(t, "Agent 1", Build(Input{Agents: ag}, Options{}, hubScan()).Agents[0].Role, "an id in a role is not shown")
}

func TestShortNamesAreMatchedOnWordBoundariesOnly(t *testing.T) {
	ag := []AgentFacts{{RealName: "Al", Role: "lead", Status: StatusIdle, Shown: true}, {RealName: "Bo", Role: "qa", Status: StatusIdle, Shown: false}}
	f := Build(Input{Agents: ag, Posts: []PostFacts{post("Al", "Al also thanks Alexander and Al.", 1), post("Al", "a bold move", 2)}}, Options{}, hubScan())
	require.Equal(t, "lead also thanks Alexander and lead.", f.Posts[0].Text, "'also' and 'Alexander' are not garbled")
	require.False(t, f.Posts[1].W, "a hidden short name inside 'bold' is not a mention")
}

// QA's SHOULD: one name inside another ("Ada" and "Ada Lovelace"): the longer is replaced first, so no half of it goes out.
func TestNestedNamesReplaceTheLongerFirst(t *testing.T) {
	ag := []AgentFacts{{RealName: "Ada", Role: "lead", Status: StatusIdle, Shown: true}, {RealName: "Ada Lovelace", Role: "builder", Status: StatusIdle, Shown: true}}
	for i := 0; i < 20; i++ { // map order differs between runs
		f := Build(Input{Agents: ag, Posts: []PostFacts{post("Ada", "one Ada Lovelace shipped it, thanks Ada", 1)}}, Options{}, hubScan())
		require.Equal(t, "one builder shipped it, thanks lead", f.Posts[0].Text)
	}
}

// Task #28487: the role is checked whole before any cut. A team launch takes the display name as both id and job title (display-derived); a manual join keeps its own title (independent).
func roleOf(t *testing.T, a AgentFacts, others ...AgentFacts) string {
	t.Helper()
	a.Shown = true
	f := Build(Input{Agents: append([]AgentFacts{a}, others...)}, Options{}, hubScan())
	require.NotEmpty(t, f.Agents)
	return f.Agents[0].Role
}

func TestARoleIsCheckedWholeBeforeAnyCut(t *testing.T) {
	long := strings.Repeat("Backend", 8) // 56 characters: over maxName
	// display-derived: the id and the title are the same long name; Name leaves it out, and Role must not echo a cut of it
	f := Build(Input{Agents: []AgentFacts{{RealName: long, Role: long, Shown: true}}}, Options{}, hubScan())
	require.Equal(t, "", f.Agents[0].Name, "a display name over 40 characters is left out")
	require.Equal(t, "Agent 1", f.Agents[0].Role, "and its role is Agent N, not the first 40 characters of it")
	// the same for a name outside the closed charset
	f = Build(Input{Agents: []AgentFacts{{RealName: "ops<b>@acme", Role: "ops<b>@acme", Shown: true}}}, Options{}, hubScan())
	require.Equal(t, "", f.Agents[0].Name)
	require.Equal(t, "Agent 1", f.Agents[0].Role, "display-derived and outside the charset: not echoed through role")
	// a valid display-derived name is shown as role too
	require.Equal(t, "Backend Dev", roleOf(t, AgentFacts{RealName: "Backend Dev", Role: "Backend Dev"}))
	// independent titles: kept when valid and short, left out when over 40 (never cut)
	require.Equal(t, "QA Reviewer 2", roleOf(t, AgentFacts{RealName: "agent-7f3a", Role: "QA Reviewer 2"}))
	require.Equal(t, "Agent 1", roleOf(t, AgentFacts{RealName: "agent-7f3a", Role: long}), "an independent title over 40 is not truncated into the frame")
	require.Equal(t, strings.Repeat("a", 40), roleOf(t, AgentFacts{RealName: "agent-7f3a", Role: strings.Repeat("a", 40)}), "exactly 40 is kept")
}

func TestARoleThatHoldsAWithheldOwnNameIsLeftOut(t *testing.T) {
	// the name fails displayName (an email-like id), so a role that carries it must not carry it out
	require.Equal(t, "Agent 1", roleOf(t, AgentFacts{RealName: "ops@acme.dev", Role: "lead for ops@acme.dev"}))
	require.Equal(t, "Agent 1", roleOf(t, AgentFacts{RealName: "ops@acme.dev", Role: "OPS@ACME.DEV"}))
}

func TestRolesKeepTheStricterRefusals(t *testing.T) {
	me := AgentFacts{RealName: "agent-7f3a"}
	for name, role := range map[string]string{
		"a path":             "/Users/someone/work",
		"a coral id":         "coral://artifacts/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		"a secret":           "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
		"another agent name": "reviewer for Ada Lovelace",
	} {
		a := me
		a.Role = role
		require.Equal(t, "Agent 1", roleOf(t, a, AgentFacts{RealName: "Ada Lovelace", Shown: true}), name)
	}
}

// The Hub checks every role the same way (v1 carries no provenance), so a manual title outside the shape is Agent N, a valid one is kept, and what was refused never comes back through a label.
func TestAManualTitleOutsideTheShapeIsAgentNAndAValidOneIsKept(t *testing.T) {
	id := "agent-7f3a" // an independent title: it differs from the id
	for name, role := range map[string]string{
		"a slash":              "Frontend/Dev",
		"a parenthesis":        "Frontend Dev (UI)",
		"markup":               "<b>lead</b>",
		"a control character":  "lead\x07dev",
		"a leading symbol":     "-lead",
		"over 40 characters":   strings.Repeat("a", 41),
		"over 40 in the runes": strings.Repeat("é", 41),
	} {
		require.Equal(t, "Agent 1", roleOf(t, AgentFacts{RealName: id, Role: role}), name)
	}
	for _, role := range []string{"QA Reviewer 2", "Backend Dev", "Éva Ström 2", strings.Repeat("é", 40)} {
		require.Equal(t, role, roleOf(t, AgentFacts{RealName: id, Role: role}), role)
	}
}

func TestRefusedRoleTextDoesNotReappearThroughALabel(t *testing.T) {
	refused := "Frontend/Dev"
	in := Input{Agents: []AgentFacts{
		{RealName: "agent-7f3a", Role: refused, Shown: true},
		{RealName: "agent-9c1d", Role: "Backend Dev", Shown: true, TaskTitle: "ask agent-7f3a about the login page",
			Chat: []ChatRow{{From: "agent-7f3a", Text: "did @agent-7f3a see it?"}}},
	}, Posts: []PostFacts{post("agent-7f3a", "hello", 1)}}
	f := Build(in, Options{}, hubScan())
	require.Equal(t, "Agent 1", f.Agents[0].Role)
	require.Contains(t, f.Agents[1].Task, "Agent 1", "the task names it by its fallback label")
	for _, a := range f.Agents {
		require.NotContains(t, a.Task, refused)
		for _, c := range a.Chat {
			require.NotContains(t, c.Text, refused)
			require.NotContains(t, c.From, refused)
		}
	}
	for _, p := range f.Posts {
		require.NotContains(t, p.From, refused)
	}
}

// The comparison set coral-hub and Backend Dev agreed on (Hub #28486, task #28487): the same raw labels, withheld names and team text, with the decision for each.
func TestSharedComparisonSetLabelsAndContainment(t *testing.T) {
	red := hubScan()
	e := "\u00e9"
	labels := []struct {
		name, raw string
		keep      bool
	}{
		{"decomposed e + U+0301", "Cafe\u0301", false}, // a combining mark is outside the closed charset: refused, never composed into something that passes
		{"zero-width space inside", "Al\u200Bice", false},
		{"a trailing symbol", "Lead#", false},
		{"41 x é", strings.Repeat(e, 41), false},
		{"40 x é", strings.Repeat(e, 40), true},
		{"digits only", "123", true},
		{"mixed case", "MiXeD", true},
		{"composed é", "Caf" + e, true},
		{"Agent 2", "Agent 2", true},
	}
	for _, c := range labels {
		got := displayName(red, c.raw)
		if c.keep {
			require.Equal(t, c.raw, got, c.name+": kept as a display name")
			require.Equal(t, c.raw, roleOf(t, AgentFacts{RealName: "agent-7f3a", Role: c.raw}), c.name+": kept as a manual role")
		} else {
			require.Equal(t, "", got, c.name+": refused as a display name")
			require.Equal(t, "Agent 1", roleOf(t, AgentFacts{RealName: "agent-7f3a", Role: c.raw}), c.name+": Agent N as a manual role")
		}
	}
	// a scanner refusal is a separate reason: a secret passes the charset and the scan says no
	require.Equal(t, "", displayName(red, "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"))

	// withheld names (they fail displayName), compared as whole words after cleaning, NFKC and case folding
	for name, c := range map[string]struct{ real, role string }{
		"ALICE against a zero-width name": {"Al\u200Bice", "ALICE Backend"},
		"CAFÉ against a decomposed name":  {"Cafe\u0301", "CAF" + strings.ToUpper(e) + " Lead"},
		"the name in the other case":      {"Cafe\u0301", "café lead"},
		"a fullwidth form of the name":    {"Al\u200Bice", "\uff21\uff2c\uff29\uff23\uff25 Lead"},
	} {
		require.Equal(t, "Agent 1", roleOf(t, AgentFacts{RealName: c.real, Role: c.role}), name+": the withheld name does not leave through the role")
	}
	require.Equal(t, "Alicetown Backend", roleOf(t, AgentFacts{RealName: "Al\u200Bice", Role: "Alicetown Backend"}), "negative control: part of a longer word is not the name")
	// another agent's name, in any form, is left out of this agent's role
	require.Equal(t, "Agent 1", roleOf(t, AgentFacts{RealName: "agent-7f3a", Role: "reviewer for ADA LOVELACE"}, AgentFacts{RealName: "Ada Lovelace", Shown: true}))
	require.Equal(t, "Agent 1", roleOf(t, AgentFacts{RealName: "agent-7f3a", Role: "for Jos" + e + " Ramirez"}, AgentFacts{RealName: "Jose\u0301 Ramirez", Shown: true}))
	// an agent's own SHOWN name stays in its own role
	require.Equal(t, "Ada Lovelace", roleOf(t, AgentFacts{RealName: "Ada Lovelace", Role: "Ada Lovelace"}))

	// the same for the team text
	team := func(team, real string) string {
		return Build(Input{Team: team, Agents: []AgentFacts{{RealName: real, Shown: false}}}, Options{}, red).Team
	}
	require.Equal(t, "", team("ALICE Backend", "Al\u200Bice"), "team text holding a hidden agent's name")
	require.Equal(t, "", team("CAF"+strings.ToUpper(e)+" Lead", "Cafe\u0301"))
	require.Equal(t, "Alicetown Backend", team("Alicetown Backend", "Al\u200Bice"), "negative control for the team")
	require.Equal(t, "Platform Team", team("Platform Team", "Al\u200Bice"))
}

// Task #28494 (coral-hub, Hub #28486): the matcher folds case by Unicode simple case folding (Greek final sigma) and treats "_" as a word separator.
func TestWithheldNameMatchFoldsFinalSigmaAndSplitsOnUnderscore(t *testing.T) {
	red := hubScan()
	team := func(team, real string) string {
		return Build(Input{Team: team, Agents: []AgentFacts{{RealName: real, Shown: false}}}, Options{}, red).Team
	}
	sigma := "\u039f\u0394\u03a5\u03a3\u03a3\u0395\u03a5\u03a3\u200b" // capital letters with a zero-width space: withheld
	require.Equal(t, "", displayName(red, sigma))
	for _, w := range []string{"\u03bf\u03b4\u03c5\u03c3\u03c3\u03b5\u03c5\u03c2", "\u03bf\u03b4\u03c5\u03c3\u03c3\u03b5\u03c5\u03c3", "\u039f\u0394\u03a5\u03a3\u03a3\u0395\u03a5\u03a3"} { // final sigma, plain sigma, capitals
		require.Equal(t, "Agent 1", roleOf(t, AgentFacts{RealName: sigma, Role: w + " Lead"}), "role %q", w)
		require.Equal(t, "", team(w+" Lead", sigma), "team %q", w)
	}
	for _, role := range []string{"Alice_Backend", "Backend_Alice", "alice-backend"} {
		require.Equal(t, "Agent 1", roleOf(t, AgentFacts{RealName: "Al\u200Bice", Role: role}), "role %q", role)
		require.Equal(t, "", team(role, "Al\u200Bice"), "team %q", role)
	}
	// negative controls
	require.Equal(t, "Alicetown Backend", roleOf(t, AgentFacts{RealName: "Al\u200Bice", Role: "Alicetown Backend"}))
	require.Equal(t, "Alicetown Backend", team("Alicetown Backend", "Al\u200Bice"))
	require.Equal(t, "Alicetown_Backend", roleOf(t, AgentFacts{RealName: "Al\u200Bice", Role: "Alicetown_Backend"}))
	require.Equal(t, "Platform Team", team("Platform Team", sigma))
}

// Task #28500 (coral-hub, Hub #28486): a name that is not shown on purpose is replaced or withheld in its own agent's task and chat, and names are replaced before any cut.
func TestAWithheldOwnNameIsNotKeptInItsOwnTaskOrChat(t *testing.T) {
	zw := "Al\u200Bice" // fails displayName: not shown on purpose
	build := func(task string, chat ...string) Agent {
		rows := make([]ChatRow, len(chat))
		for i, c := range chat {
			rows[i] = ChatRow{From: "agent", Text: c}
		}
		f := Build(Input{Agents: []AgentFacts{{RealName: zw, Role: "tester", Shown: true, TaskTitle: task, Chat: rows}}}, Options{}, hubScan())
		require.Len(t, f.Agents, 1)
		return f.Agents[0]
	}
	// literal and cleaned/folded/composed forms: replaced by the label or withheld, never left as the name
	for _, text := range []string{"Al\u200Bice is fixing it", "alice is fixing it", "ALICE is fixing it", "\uff21\uff2c\uff29\uff23\uff25 is fixing it"} {
		a := build(text, text)
		require.NotContains(t, strings.ToLower(a.Task), "alice", "task %q", text)
		require.NotContains(t, a.Task, "\u200b")
		for _, c := range a.Chat {
			require.NotContains(t, strings.ToLower(c.Text), "alice", "chat %q", text)
		}
	}
	// a negative lookalike stays
	a := build("Alicetown deploy", "Alicetown deploy")
	require.Equal(t, "Alicetown deploy", a.Task)
	require.Equal(t, "Alicetown deploy", a.Chat[0].Text)
	// a name shown on purpose stays in its own task and chat
	f := Build(Input{Agents: []AgentFacts{{RealName: "Ada Lovelace", Role: "tester", Shown: true, TaskTitle: "Ada Lovelace fixes it", Chat: []ChatRow{{From: "agent", Text: "Ada Lovelace here"}}}}}, Options{}, hubScan())
	require.Equal(t, "Ada Lovelace fixes it", f.Agents[0].Task)
	require.Equal(t, "Ada Lovelace here", f.Agents[0].Chat[0].Text)
}

func TestANameStraddlingTheTaskOrChatCutDoesNotSurviveAsAPrefix(t *testing.T) {
	pad := func(n int) string { return strings.Repeat("x ", n/2) }
	agents := func(task string, chat string) []AgentFacts {
		return []AgentFacts{
			{RealName: "Ada Lovelace", Role: "lead", Shown: true, TaskTitle: task, Chat: []ChatRow{{From: "agent", Text: chat}}},
			{RealName: "Bob Marley", Role: "tester", Shown: true},
			{RealName: "Alice", Role: "hidden helper", Shown: false},
		}
	}
	// another shown agent's name, whole, begins before the 120-character task cut: it is replaced first, so the label is what is cut
	f := Build(Input{Agents: agents(pad(116)+"Bob Marley fixes it", "ok")}, Options{}, hubScan())
	require.NotContains(t, f.Agents[0].Task, "Bob")
	require.NotContains(t, f.Agents[0].Task, "Mar")
	require.LessOrEqual(t, len([]rune(f.Agents[0].Task)), maxTask)
	// a hidden agent's name that ends exactly at the cut is withheld whole; one cut in the middle loses its first half too
	f = Build(Input{Agents: agents(pad(116)+"Alice", "ok")}, Options{}, hubScan())
	require.NotContains(t, f.Agents[0].Task, "Alice")
	f = Build(Input{Agents: agents(pad(116)+"Alicetown", "ok")}, Options{}, hubScan())
	require.Equal(t, 0, strings.Count(f.Agents[0].Task, "Ali")-strings.Count(f.Agents[0].Task, "Alicetown"), "a lookalike is not mistaken for the name")
	for _, tail := range []string{"Ali", "Alic", "Bo", "Bob Mar"} {
		f = Build(Input{Agents: agents(strings.Repeat("y", 150), pad(maxText-len(tail))+tail+"ce is here")}, Options{}, hubScan())
		for _, c := range f.Agents[0].Chat {
			require.NotRegexp(t, `(?i)(ali|alic|bo|bob mar)$`, strings.TrimSpace(c.Text), "chat cut after %q", tail)
		}
	}
	// the same name in the task text cut mid-word at the task cut
	task := pad(maxTask-3) + "Alice rest of it"
	f = Build(Input{Agents: agents(task, "ok")}, Options{}, hubScan())
	require.NotRegexp(t, `(?i)\b(al|ali|alic|alice)$`, strings.TrimSpace(f.Agents[0].Task))
	// the posts follow the same rule
	f = Build(Input{Agents: agents("t", "c"), Posts: []PostFacts{{Author: "person", Text: pad(maxText-3) + "Alice runs it"}}}, Options{}, hubScan())
	for _, p := range f.Posts {
		require.NotRegexp(t, `(?i)\b(al|ali|alic|alice)$`, strings.TrimSpace(p.Text))
	}
}

// Both keys absent: no name, no team, a valid independent role; the withheld own name (and its 120-character prefix) must not leave through Task.
func TestNoNameNoTeamValidRoleDoesNotEmitTheWithheldOwnNameInTask(t *testing.T) {
	long := "Al\u200Bice " + strings.Repeat("work ", 40) // over the 120-character task cut
	f := Build(Input{Agents: []AgentFacts{{RealName: "Al\u200Bice", Role: "Backend", Shown: true, TaskTitle: long, Chat: []ChatRow{{From: "agent", Text: "Alice here"}}}}}, Options{}, hubScan())
	a := f.Agents[0]
	require.Equal(t, "", f.Team)
	require.Equal(t, "", a.Name)
	require.Equal(t, "Backend", a.Role)
	require.NotContains(t, strings.ToLower(a.Task), "alice")
	require.NotContains(t, strings.ToLower(a.Task), "ali ")
	for _, c := range a.Chat {
		require.NotContains(t, strings.ToLower(c.Text), "alice")
	}
}

// Task #28503 (coral-hub, Hub #28486): a multi-word name cut inside a word or between its words leaves nothing of it, the agent's own shown name too (a Hub may hide it later and cannot strip a truncated one),
// and the 2000-character first cut does not leave a half name in the final text; an intact name and unrelated words are kept.
func TestAMultiWordNameCutAtTheTaskOrChatLimitLeavesNothingOfIt(t *testing.T) {
	pad := func(n int) string { return strings.Repeat("x ", n/2) }
	own := "Ada Lovelace"
	build := func(limit int, text string) string {
		a := AgentFacts{RealName: own, Role: "lead", Shown: true}
		if limit == maxTask {
			a.TaskTitle = text
		} else {
			a.Chat = []ChatRow{{From: "agent", Text: text}}
		}
		f := Build(Input{Agents: []AgentFacts{a, {RealName: "Grace Hopper", Role: "G", Shown: true}}}, Options{}, hubScan())
		if limit == maxTask {
			return f.Agents[0].Task
		}
		require.NotEmpty(t, f.Agents[0].Chat)
		return f.Agents[0].Chat[0].Text
	}
	for _, limit := range []int{maxTask, maxText} {
		// the shown own name: inside its first word, between its words, inside its second word
		for name, c := range map[string]struct {
			pre  int
			tail string
		}{
			"inside the first word":  {limit - 2, "Ada Lovelace rest"},
			"between the words":      {limit - 4, "Ada Lovelace rest"},
			"inside the second word": {limit - 8, "Ada Lovelace rest"},
		} {
			got := build(limit, pad(c.pre)+c.tail)
			require.LessOrEqual(t, len([]rune(got)), limit, "%d %s", limit, name)
			require.NotRegexp(t, `(?i)(ad|ada|ada\s+l|ada\s+love|ada\s+lovel)$`, strings.TrimSpace(got), "%d %s: no part of the name is left", limit, name)
		}
		// the whole name ends exactly at the cut, and unrelated words that only look like its start
		require.True(t, strings.HasSuffix(strings.TrimSpace(build(limit, pad(limit-14)+" Ada Lovelace rest")), "Ada Lovelace"), "%d: an intact own name is kept", limit)
		require.True(t, strings.HasSuffix(build(limit, pad(limit-4)+"Adam rest of it"), "Adam"), "%d: an unrelated word is kept", limit)
		// another agent's name in a form no literal match finds (fullwidth), cut between its words
		full := "\uff27\uff52\uff41\uff43\uff45 \uff28\uff4f\uff50\uff50\uff45\uff52" // Grace Hopper in fullwidth letters
		got := build(limit, pad(limit-6)+full)
		require.False(t, strings.HasSuffix(strings.TrimSpace(got), full[:strings.Index(full, " ")]), "%d: a first word of a fullwidth name is not left at the cut", limit)
	}
	// the 2000-character first cut: replacements shrink the text, so the half name it leaves would show in the final chat
	text := strings.Repeat("Grace Hopper ", 153) + "Ada Lovelace rest" // the name starts at 1989: the 2000-character first cut falls inside it
	got := build(maxText, text)
	require.NotContains(t, got, "Lovel")
	require.NotRegexp(t, `Ada\s*$`, got)
}
