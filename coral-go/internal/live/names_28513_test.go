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
			require.NotRegexp(t, `(?i)(Ana|Jos|Jose|José|Jose\x{301}|E|É|E\x{301}|Silva)$`, g, "%d %s: %q", limit, k.name, g[max(0, len(g)-12):])
		}
		// unrelated words kept: Jose that is not a cut prefix, Adam
		got := cut28513(t, limit, "Ana José", "", pad(limit-6)+" Jose rest of it")
		require.True(t, strings.HasSuffix(got, "Jose"), "%d unrelated Jose kept: %q", limit, got[max(0, len(got)-10):])
		got = cut28513(t, limit, "Ada Lovelace", "", pad(limit-5)+" Adam rest of it")
		require.True(t, strings.HasSuffix(got, "Adam"), "%d unrelated Adam kept", limit)
	}
	// the 2000-rune first cut falls between a letter and its mark
	text := strings.Repeat("Grace ", 331) + "Jose\u0301 Silva rest" // 1986 runes then the name: the cut at 2000 lands inside it
	require.NotRegexp(t, `(?i)(Jos|Jose|José|Silva)$`, strings.TrimSpace(cut28513(t, maxText, "Grace", "José Silva", text)))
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
