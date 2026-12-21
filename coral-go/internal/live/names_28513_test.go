package live

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #28513 (Hub #28486): a cut between a letter and its combining mark leaves the bare letter of a name (composed or decomposed); nothing of such a name survives at 120, 500 or the 2000 pre-cut.
func cut28513(t *testing.T, limit int, own, other, text string) string {
	t.Helper()
	a := AgentFacts{RealName: own, Role: "lead", Shown: true}
	if limit == maxTask {
		a.TaskTitle = text
	} else {
		a.Chat = []ChatRow{{From: "agent", Text: text}}
	}
	ags := []AgentFacts{a}
	if other != "" {
		ags = append(ags, AgentFacts{RealName: other, Role: "o", Shown: true})
	}
	f := Build(Input{Agents: ags}, Options{}, hubScan())
	if limit == maxTask {
		return f.Agents[0].Task
	}
	require.NotEmpty(t, f.Agents[0].Chat)
	return f.Agents[0].Chat[0].Text
}

func TestACombiningMarkSplitAtTheCutLeavesNoBareLetterOfAName(t *testing.T) {
	pad := func(n int) string { return strings.Repeat("x", n) }
	type c struct {
		name, own, other, tail string
		back                   int
	} // back: runes of tail kept before the cut
	cases := []c{
		{"own Ana José, split before the accent", "Ana José", "", "Ana Jose\u0301 rest", 8},
		{"own Ana José, composed, after Jos", "Ana José", "", "Ana José rest", 7},
		{"other José Silva, split between words", "Grace", "José Silva", "José Silva rest", 5},
		{"other José Silva, split before the accent", "Grace", "José Silva", "Jose\u0301 Silva rest", 4},
		{"other Élodie, E | combining acute", "Grace", "Élodie", "E\u0301lodie rest", 1},
		{"other Élodie composed, É | lodie", "Grace", "Élodie", "Élodie rest", 1},
	}
	for _, limit := range []int{maxTask, maxText} {
		for _, k := range cases {
			got := cut28513(t, limit, k.own, k.other, pad(limit-k.back-1)+" "+k.tail)
			g := strings.TrimSpace(got)
			require.LessOrEqual(t, len([]rune(got)), limit, "%d %s", limit, k.name)
			if k.other != "" { // another agent's name is replaced by its label before the cut (task #28520): no fragment of it is left anywhere
				require.NotRegexp(t, `(?i)(jos|silva|lodie)|\x{301}|^E$`, g, "%d %s", limit, k.name)
				continue
			}
			require.NotRegexp(t, `(?i)(Ana|Jos|Jose|José|Jose\x{301})$`, g, "%d %s: %q", limit, k.name, g[max(0, len(g)-12):])
		}
		// unrelated words kept: Jose that is not a cut prefix, Adam
		got := cut28513(t, limit, "Ana José", "", pad(limit-6)+" Jose rest of it")
		require.True(t, strings.HasSuffix(got, "Jose"), "%d unrelated Jose kept: %q", limit, got[max(0, len(got)-10):])
		got = cut28513(t, limit, "Ada Lovelace", "", pad(limit-5)+" Adam rest of it")
		require.True(t, strings.HasSuffix(got, "Adam"), "%d unrelated Adam kept", limit)
	}
}

// The 2000-rune first cut lands exactly between a letter and its combining mark (task #28520): replacing a long other-agent name shrinks the text, so what the first cut leaves reaches the final output.
func TestThe2000RunePreCutSplitInsideANameLeavesNoBareLetterInTheFinalText(t *testing.T) {
	long := "Bartholomew Featherstonehaugh" // 29 runes, replaced by a one-letter label
	text := strings.Repeat(long+" ", 66) + strings.Repeat("x", 15) + " " + "Jose\u0301 Silva rest of it"
	rs := []rune(text)
	require.Equal(t, '\u0301', rs[2000], "the combining mark is the rune at index 2000, so the first cut ends in the bare letters Jose")
	require.Equal(t, "Jose", string(rs[1996:2000]))
	f := Build(Input{Agents: []AgentFacts{
		{RealName: "Grace", Role: "lead", Shown: true, Chat: []ChatRow{{From: "agent", Text: text}}},
		{RealName: long, Role: "o", Shown: true},
		{RealName: "José Silva", Role: "qa", Shown: true},
	}}, Options{}, hubScan())
	require.NotEmpty(t, f.Agents[0].Chat)
	got := f.Agents[0].Chat[0].Text
	require.Less(t, len([]rune(got)), 500, "the replacements brought the 2000-rune boundary into the final text")
	require.True(t, strings.Contains(got, "xxxxxxxxxxxxxxx"), "the text before the name is kept: %q", got)
	require.NotRegexp(t, `(?i)(Jos|Jose|José|Silva)$`, strings.TrimSpace(got))
}

// A name ending exactly at the cut is kept; one rune either side is judged by the same rule.
func TestAnExactEndNameIsKeptAndOneRuneEitherSideIsJudged(t *testing.T) {
	for _, limit := range []int{maxTask, maxText} {
		name := "Ada Lovelace"
		for _, off := range []int{-1, 0, 1} { // name ends at limit+off
			prefix := strings.Repeat("x", limit+off-len(name)-1) + " "
			text := prefix + name + " rest"
			require.Equal(t, limit+off, len([]rune(prefix+name)), "fixture ends at limit%+d", off)
			got := cut28513(t, limit, "Ada Lovelace", "", text)
			if off <= 0 {
				require.True(t, strings.HasSuffix(strings.TrimSpace(got), "Ada Lovelace"), "%d%+d: whole name kept: %q", limit, off, got[len(got)-14:])
			} else {
				require.NotRegexp(t, `(?i)(Ada|Ada\s+Lovelac|Ada\s+Lovelace)$`, strings.TrimSpace(got), "%d%+d: last letter cut", limit, off)
			}
		}
	}
}

// Another shown agent's name in decomposed form inside the selected agent's text, when that agent is hidden or its name withheld.
func TestADecomposedOtherAgentNameInTextIsSubstitutedOrWithheld(t *testing.T) {
	for _, shown := range []bool{false} { // a shown agent's eligible name is public anyway
		f := Build(Input{Agents: []AgentFacts{
			{RealName: "Grace", Role: "lead", Shown: true, TaskTitle: "ask Jose\u0301 Silva to review", Chat: []ChatRow{{From: "agent", Text: "ping Jose\u0301 Silva now"}}},
			{RealName: "José Silva", Role: "qa", Shown: shown},
		}}, Options{}, hubScan())
		a := f.Agents[0]
		require.NotContains(t, strings.ToLower(a.Task), "jose", "shown=%v task %q", shown, a.Task)
		for _, c := range a.Chat {
			require.NotContains(t, strings.ToLower(c.Text), "jose", "shown=%v chat %q", shown, c.Text)
		}
	}
}

// Task #28520 (Hub #28486): another agent's real name written in an equivalent Unicode form or case inside a task, a chat line or a post is replaced by its public label, or the text is withheld; unrelated words stay.
func TestAnotherAgentsNameInAnEquivalentFormIsReplacedOrWithheld(t *testing.T) {
	forms := map[string]string{
		"literal":          "José Silva",
		"decomposed":       "Jose\u0301 Silva",
		"fullwidth":        "\uff2a\uff4f\uff53\u00e9 \uff33\uff49\uff4c\uff56\uff41",
		"upper decomposed": "JOSE\u0301 SILVA",
		"zero width":       "Jo\u200bsé Silva",
	}
	classes := map[string]struct {
		real  string
		shown bool
	}{
		"shown eligible": {"José Silva", true},
		"shown omitted":  {"José Silva!", true}, // fails the display-name charset: left out
		"hidden":         {"José Silva", false},
	}
	for cname, cl := range classes {
		for fname, form := range forms {
			in := Input{
				Agents: []AgentFacts{
					{RealName: "Grace", Role: "lead", Shown: true, TaskTitle: "ask " + form + " to review", Chat: []ChatRow{{From: "agent", Text: "ping " + form + " now"}}},
					{RealName: cl.real, Role: "qa", Shown: cl.shown},
				},
				Posts: []PostFacts{{Author: "Grace", Text: "thanks " + form + " done"}},
			}
			f := Build(in, Options{}, hubScan())
			texts := []string{f.Agents[0].Task}
			for _, c := range f.Agents[0].Chat {
				texts = append(texts, c.Text)
			}
			for _, p := range f.Posts {
				texts = append(texts, p.Text)
			}
			for _, x := range texts {
				require.False(t, holdsWords(canonWords(x), canonWords("José Silva")), "%s/%s: the name is not left in any equivalent form: %q", cname, fname, x)
				require.NotContains(t, x, "Jose\u0301", "%s/%s", cname, fname)
			}
			if cl.shown {
				require.Equal(t, "ask qa to review", f.Agents[0].Task, "%s/%s: replaced by the public label", cname, fname)
				require.Len(t, f.Agents[0].Chat, 1)
				require.Equal(t, "ping qa now", f.Agents[0].Chat[0].Text, "%s/%s", cname, fname)
				require.Len(t, f.Posts, 1)
				require.Equal(t, "thanks qa done", f.Posts[0].Text, "%s/%s", cname, fname)
			} else {
				require.Equal(t, "", f.Agents[0].Task, "%s/%s: a hidden name withholds the text", cname, fname)
			}
		}
	}
	// final sigma and simple case folding
	for _, form := range []string{"ΟΔΥΣΣΕΎΣ", "οδυσσεύσ", "Οδυσσεύς", "ΟΔΥΣΣΕΥ\u0301Σ"} {
		f := Build(Input{Agents: []AgentFacts{
			{RealName: "Grace", Role: "lead", Shown: true, TaskTitle: "ask " + form + " now"},
			{RealName: "Οδυσσεύς", Role: "qa", Shown: true},
		}}, Options{}, hubScan())
		require.Equal(t, "ask qa now", f.Agents[0].Task, form)
	}
	// unrelated words that only look like the name are kept
	f := Build(Input{Agents: []AgentFacts{
		{RealName: "Grace", Role: "lead", Shown: true, TaskTitle: "Adam and Jose and Silvana met Silva"},
		{RealName: "José Silva", Role: "qa", Shown: true},
	}}, Options{}, hubScan())
	require.Equal(t, "Adam and Jose and Silvana met Silva", f.Agents[0].Task)
}
