package quota

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

var t0 = time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)

func epoch(d time.Duration) int64 { return t0.Add(d).Unix() }

// rollout writes a synthetic Codex rollout (never a real ~/.codex file).
func rollout(t *testing.T, name string, lines ...string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	require.NoError(t, os.WriteFile(p, []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	return p
}

func tokenCount(ts, plan string, primary, secondary string) string {
	return fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1}},"rate_limits":{"limit_id":"codex","primary":%s,"secondary":%s,"credits":{"has_credits":false},"plan_type":%q}}}`, ts, primary, secondary, plan)
}

func lim(used float64, minutes int, reset int64) string {
	return fmt.Sprintf(`{"used_percent":%v,"window_minutes":%d,"resets_at":%d}`, used, minutes, reset)
}

func codexOf(paths ...string) Codex {
	return Codex{Paths: func(context.Context) []string { return paths }}
}

func TestCodexMapsWindowsByMinutesAndKeepsOnlyTheNumbers(t *testing.T) {
	p := rollout(t, "a.jsonl",
		`{"type":"session_meta","payload":{"cwd":"/secret/path","instructions":"private words"}}`,
		tokenCount("2026-12-22T11:50:00Z", "pro", lim(18, 10080, epoch(48*time.Hour)), "null"),
		tokenCount("2026-12-22T11:59:00Z", "pro", lim(70, 300, epoch(2*time.Hour)), lim(18, 10080, epoch(48*time.Hour))))
	got, err := one(codexOf(p).Read(context.Background(), t0))
	require.NoError(t, err)
	require.NotNil(t, got)
	require.Equal(t, "codex", got.Provider)
	require.Equal(t, "rollout", got.Source)
	require.Equal(t, "2026-12-22T11:59:00Z", got.AsOf)
	require.Len(t, got.Windows, 2)
	require.Equal(t, "5h", got.Windows[0].Window)
	require.InDelta(t, 0.70, got.Windows[0].UsedFraction, 1e-9)
	require.Equal(t, "weekly", got.Windows[1].Window)
	body, _ := json.Marshal(got)
	for _, leak := range []string{"secret", "private", "plus", "plan", "credits", "cwd"} {
		require.NotContains(t, string(body), leak)
	}
}

func TestCodexPrimaryAloneWeeklyIsNotTakenForFiveHours(t *testing.T) {
	p := rollout(t, "a.jsonl", tokenCount("2026-12-22T11:59:00Z", "plus", lim(18, 10080, epoch(48*time.Hour)), "null"))
	got, err := one(codexOf(p).Read(context.Background(), t0))
	require.NoError(t, err)
	require.Len(t, got.Windows, 1)
	require.Equal(t, "weekly", got.Windows[0].Window)
}

func TestCodexHidesAnythingThatIsNotAKnownSubscriptionPlan(t *testing.T) {
	for _, plan := range []string{"free", "", "api", "PRO ", "unknown"} {
		p := rollout(t, "a.jsonl", tokenCount("2026-12-22T11:59:00Z", plan, lim(5, 300, epoch(time.Hour)), "null"))
		got, err := one(codexOf(p).Read(context.Background(), t0))
		require.NoError(t, err)
		require.Nil(t, got, "plan %q is hidden", plan)
	}
	for _, plan := range []string{"plus", "pro", "prolite", "team", "business", "enterprise"} {
		p := rollout(t, "a.jsonl", tokenCount("2026-12-22T11:59:00Z", plan, lim(5, 300, epoch(time.Hour)), "null"))
		got, _ := one(codexOf(p).Read(context.Background(), t0))
		require.NotNil(t, got, plan)
	}
}

func TestCodexDropsAWindowThatHasReset(t *testing.T) {
	p := rollout(t, "a.jsonl", tokenCount("2026-12-22T09:00:00Z", "pro", lim(90, 300, epoch(-time.Hour)), lim(20, 10080, epoch(48*time.Hour))))
	got, err := one(codexOf(p).Read(context.Background(), t0))
	require.NoError(t, err)
	require.Len(t, got.Windows, 1)
	require.Equal(t, "weekly", got.Windows[0].Window)
	// every window reset: nothing at all
	p = rollout(t, "b.jsonl", tokenCount("2026-12-22T09:00:00Z", "pro", lim(90, 300, epoch(-time.Hour)), "null"))
	got, _ = one(codexOf(p).Read(context.Background(), t0))
	require.Nil(t, got)
}

func TestCodexReadsOnlyTheTailAndNeverTheCutFirstLine(t *testing.T) {
	big := strings.Repeat("x", codexTailBytes)
	p := rollout(t, "a.jsonl",
		tokenCount("2026-12-22T11:00:00Z", "pro", lim(1, 300, epoch(time.Hour)), "null"), // older than the tail: not read
		`{"pad":"`+big+`"}`)
	got, err := one(codexOf(p).Read(context.Background(), t0))
	require.NoError(t, err)
	require.Nil(t, got, "a limit line before the tail is not found")
	// a cut line at the start of the tail is not decoded
	p = rollout(t, "b.jsonl", `{"pad":"`+big[:codexTailBytes-1000]+`"}`, tokenCount("2026-12-22T11:00:00Z", "pro", lim(2, 300, epoch(time.Hour)), "null"))
	got, _ = one(codexOf(p).Read(context.Background(), t0))
	require.NotNil(t, got)
}

func TestCodexTakesTheNewestSampleAcrossRollouts(t *testing.T) {
	a := rollout(t, "a.jsonl", tokenCount("2026-12-22T11:00:00Z", "pro", lim(10, 300, epoch(time.Hour)), "null"))
	b := rollout(t, "b.jsonl", tokenCount("2026-12-22T11:30:00Z", "pro", lim(40, 300, epoch(time.Hour)), "null"))
	got, _ := one(codexOf(a, b).Read(context.Background(), t0))
	require.InDelta(t, 0.40, got.Windows[0].UsedFraction, 1e-9)
	got, _ = one(Codex{}.Read(context.Background(), t0))
	require.Nil(t, got)
	got, _ = one(codexOf("/no/such/file").Read(context.Background(), t0))
	require.Nil(t, got)
}

func TestCodexRefusesWildNumbers(t *testing.T) {
	p := rollout(t, "a.jsonl", tokenCount("2026-12-22T11:59:00Z", "pro", lim(250, 300, epoch(time.Hour)), lim(-5, 10080, epoch(100*24*time.Hour))))
	got, _ := one(codexOf(p).Read(context.Background(), t0))
	require.Len(t, got.Windows, 1, "the reset 100 days away is not shown")
	require.Equal(t, 1.0, got.Windows[0].UsedFraction, "clamped")
}

func statusJSON(five, seven string) string {
	return `{"cwd":"/work/secret","transcript_path":"/home/x/t.jsonl","cost":{"total_cost_usd":1.5},"model":{"id":"m"},"rate_limits":{"five_hour":` + five + `,"seven_day":` + seven + `}}`
}

func TestClaudeCaptureKeepsOnlyTheNumbersAndIsPrivate(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "quota")
	in := statusJSON(fmt.Sprintf(`{"used_percentage":42.5,"resets_at":%d}`, epoch(2*time.Hour)), fmt.Sprintf(`{"used_percentage":10,"resets_at":%d}`, epoch(72*time.Hour)))
	require.NoError(t, CaptureClaude(strings.NewReader(in), dir, t0))
	raw, err := os.ReadFile(filepath.Join(dir, claudeFile))
	require.NoError(t, err)
	for _, leak := range []string{"secret", "transcript", "cost", "model", "cwd"} {
		require.NotContains(t, string(raw), leak)
	}
	if runtime.GOOS != "windows" {
		st, _ := os.Stat(filepath.Join(dir, claudeFile))
		require.Equal(t, os.FileMode(0o600), st.Mode().Perm())
		ds, _ := os.Stat(dir)
		require.Equal(t, os.FileMode(0o700), ds.Mode().Perm())
	}
	got, err := one(Claude{Dir: dir}.Read(context.Background(), t0.Add(time.Minute)))
	require.NoError(t, err)
	require.Equal(t, "claude", got.Provider)
	require.Equal(t, "session", got.Source)
	require.Len(t, got.Windows, 2)
	require.InDelta(t, 0.425, got.Windows[0].UsedFraction, 1e-9)
	ents, _ := os.ReadDir(dir)
	require.Len(t, ents, 1, "no temp file is left")
}

func TestClaudeCaptureIgnoresAPayloadWithoutValidRateLimits(t *testing.T) {
	dir := t.TempDir()
	bad := []string{
		`{"cwd":"/x"}`, `not json`, `{"rate_limits":{}}`,
		statusJSON(`{"used_percentage":101,"resets_at":`+fmt.Sprint(epoch(time.Hour))+`}`, `null`),
		statusJSON(`{"used_percentage":5,"resets_at":1}`, `null`),
		statusJSON(`{"used_percentage":-1,"resets_at":`+fmt.Sprint(epoch(time.Hour))+`}`, `null`),
		statusJSON(`{"resets_at":`+fmt.Sprint(epoch(time.Hour))+`}`, `null`),
	}
	for _, in := range bad {
		require.NoError(t, CaptureClaude(strings.NewReader(in), dir, t0), in)
	}
	_, err := os.Stat(filepath.Join(dir, claudeFile))
	require.True(t, os.IsNotExist(err), "nothing was written")
	require.Error(t, CaptureClaude(strings.NewReader(strings.Repeat("x", captureMaxIn+10)), dir, t0), "an oversized input is refused")
}

func TestClaudeReadTreatsTheFileAsUntrusted(t *testing.T) {
	dir := t.TempDir()
	write := func(s string) { require.NoError(t, os.WriteFile(filepath.Join(dir, claudeFile), []byte(s), 0o600)) }
	for _, s := range []string{
		`garbage`, `{"as_of":"x"}`, `{"as_of":"2026-12-22T12:00:00Z","five_hour":{"used_percentage":5,"resets_at":1}}`,
		`{"as_of":"2999-01-01T00:00:00Z","five_hour":{"used_percentage":5,"resets_at":99999999999}}`,
		`{"as_of":"2026-12-22T12:00:00Z","five_hour":{"used_percentage":5,"resets_at":` + fmt.Sprint(epoch(time.Hour)) + `},"extra":"field"}`,
		`{"as_of":"2026-12-22T12:00:00Z","five_hour":{"used_percentage":500,"resets_at":` + fmt.Sprint(epoch(time.Hour)) + `}}`,
		strings.Repeat(" ", claudeFileMax+10),
	} {
		write(s)
		got, err := one(Claude{Dir: dir}.Read(context.Background(), t0))
		require.NoError(t, err)
		require.Nil(t, got, s)
	}
	got, err := one(Claude{Dir: filepath.Join(dir, "missing")}.Read(context.Background(), t0))
	require.NoError(t, err)
	require.Nil(t, got)
}

const agyGood = `{"command":{"data":{"groups":[
 {"name":"Gemini Models","window":"5h","remaining_fraction":0.8,"reset_time":"2026-12-22T15:00:00Z"},
 {"name":"Gemini Models","window":"weekly","remaining_fraction":0.5,"reset_time":"2026-12-25T00:00:00Z"},
 {"name":"Claude and GPT models","buckets":[{"window":"5h","remaining_fraction":0.25,"reset_time":"2026-12-22T14:00:00Z"}]}]}}}`

func agyOf(out string, err error, rec *[]string) Agy {
	return Agy{Bin: func() string { return "/bin/agy" }, Run: func(_ context.Context, bin string, args, env []string) ([]byte, error) {
		if rec != nil {
			*rec = append(append([]string{bin}, args...), env...)
		}
		return []byte(out), err
	}}
}

func TestAgyReadsGroupsWithFixedArgsAndMinimalEnvironment(t *testing.T) {
	t.Setenv("HOME", "/home/x")
	t.Setenv("ANTHROPIC_API_KEY", "sk-secret")
	t.Setenv("XDG_CONFIG_HOME", "/home/x/.config")
	var rec []string
	got, err := one(agyOf(agyGood, nil, &rec).Read(context.Background(), t0))
	require.NoError(t, err)
	require.Equal(t, "agy", got.Provider)
	require.Equal(t, "agy usage", got.Source)
	require.Len(t, got.Windows, 3)
	require.Equal(t, "Gemini Models", *got.Windows[0].Group)
	require.InDelta(t, 0.2, got.Windows[0].UsedFraction, 1e-9)
	require.InDelta(t, 0.75, got.Windows[2].UsedFraction, 1e-9)
	require.Equal(t, "Claude and GPT models", *got.Windows[2].Group)
	joined := strings.Join(rec, " ")
	require.Contains(t, joined, "/bin/agy usage --json")
	require.Contains(t, joined, "HOME=/home/x")
	require.Contains(t, joined, "XDG_CONFIG_HOME=")
	require.NotContains(t, joined, "ANTHROPIC")
	require.NotContains(t, joined, "sk-secret")
}

func TestAgyShowsNothingWithoutPositiveEvidence(t *testing.T) {
	for _, out := range []string{``, `not json`, `{}`, `{"command":{"data":{"groups":[]}}}`,
		`{"command":{"data":{"groups":[{"name":"G","window":"daily","remaining_fraction":0.5,"reset_time":"2026-12-22T15:00:00Z"}]}}}`,
		`{"command":{"data":{"groups":[{"name":"G","window":"5h","reset_time":"2026-12-22T15:00:00Z"}]}}}`,
		`{"command":{"data":{"groups":[{"name":"G","window":"5h","remaining_fraction":0.5,"reset_time":"2026-12-22T11:00:00Z"}]}}}`} {
		got, err := one(agyOf(out, nil, nil).Read(context.Background(), t0))
		require.NoError(t, err)
		require.Nil(t, got, out)
	}
	got, err := one(agyOf(``, errors.New("exit 1: not logged in sk-leak"), nil).Read(context.Background(), t0))
	require.Nil(t, got)
	require.Error(t, err)
	got, err = one(Agy{}.Read(context.Background(), t0))
	require.Nil(t, got)
	require.NoError(t, err)
	got, err = one(Agy{Bin: func() string { return "" }}.Read(context.Background(), t0))
	require.Nil(t, got)
	require.NoError(t, err)
}

func TestAgyGroupNamesAreShortPlainWords(t *testing.T) {
	out := `{"command":{"data":{"groups":[{"name":"<script>alert(1)</script>","window":"5h","remaining_fraction":0.5,"reset_time":"2026-12-22T15:00:00Z"}]}}}`
	got, _ := one(agyOf(out, nil, nil).Read(context.Background(), t0))
	require.Nil(t, got.Windows[0].Group)
}

func TestAgyOutputCapDropsTheExcess(t *testing.T) {
	var c capped
	n, err := c.Write([]byte(strings.Repeat("a", agyOutputMax+500)))
	require.NoError(t, err)
	require.Equal(t, agyOutputMax+500, n)
	require.Equal(t, agyOutputMax, c.buf.Len())
}

func one(ps []Provider, err error) (*Provider, error) {
	if len(ps) == 0 {
		return nil, err
	}
	return &ps[0], err
}

type fake struct {
	name  string
	ttl   time.Duration
	reads atomic.Int32
	p     *Provider
	err   error
	gate  chan struct{}
	start chan struct{} // closed by the first read once it is inside
	once  sync.Once
}

func (f *fake) Name() string         { return f.name }
func (f *fake) TTL() time.Duration   { return f.ttl }
func (f *fake) Floor() time.Duration { return FileFloor }
func (f *fake) Read(context.Context, time.Time) ([]Provider, error) {
	f.reads.Add(1)
	if f.start != nil {
		f.once.Do(func() { close(f.start) })
	}
	if f.gate != nil {
		<-f.gate
	}
	if f.p == nil {
		return nil, f.err
	}
	return []Provider{*f.p}, f.err
}

func prov(name string, reset time.Time) *Provider {
	return &Provider{Provider: name, Source: "s", AsOf: t0.Format(time.RFC3339), Windows: []Window{{Window: "5h", UsedFraction: 0.5, ResetsAt: reset.Format(time.RFC3339)}}}
}

func TestServiceCachesForTheTTLAndHoldsAFloorOnRefresh(t *testing.T) {
	f := &fake{name: "a", ttl: 60 * time.Second, p: prov("codex", t0.Add(time.Hour))}
	s := New(f)
	now := t0
	s.SetClock(func() time.Time { return now })
	res := s.Get(context.Background(), false)
	require.Equal(t, 1, res.V)
	require.Len(t, res.Providers, 1)
	s.Get(context.Background(), false)
	require.EqualValues(t, 1, f.reads.Load(), "inside the TTL")
	now = now.Add(time.Second)
	s.Get(context.Background(), true)
	require.EqualValues(t, 1, f.reads.Load(), "a refresh inside the 3 s floor reads nothing")
	now = now.Add(3 * time.Second)
	s.Get(context.Background(), true)
	require.EqualValues(t, 2, f.reads.Load(), "a refresh past the floor reads")
	now = now.Add(61 * time.Second)
	s.Get(context.Background(), false)
	require.EqualValues(t, 3, f.reads.Load(), "past the TTL")
}

func TestServiceReadsEachProviderOnceForManyAtOnce(t *testing.T) {
	f := &fake{name: "a", ttl: time.Minute, p: prov("codex", t0.Add(time.Hour)), gate: make(chan struct{}), start: make(chan struct{})}
	s := New(f)
	s.SetClock(func() time.Time { return t0 })
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); s.Get(context.Background(), true) }()
	<-f.start // the first read is inside the source
	for i := 0; i < 9; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); s.Get(context.Background(), true) }()
	}
	close(f.gate)
	wg.Wait()
	require.EqualValues(t, 1, f.reads.Load())
}

func TestServiceKeepsTheLastGoodAnswerStaleOnAFailureThenDropsIt(t *testing.T) {
	f := &fake{name: "a", ttl: time.Second, p: prov("agy", t0.Add(3*time.Hour))}
	s := New(f)
	now := t0
	s.SetClock(func() time.Time { return now })
	require.Len(t, s.Get(context.Background(), false).Providers, 1)
	f.p, f.err = nil, ErrTransient // a timeout says nothing about the account
	now = now.Add(20 * time.Minute)
	res := s.Get(context.Background(), false)
	require.Len(t, res.Providers, 1)
	require.True(t, res.Providers[0].Stale)
	require.True(t, res.Stale)
	now = now.Add(20 * time.Minute) // 40 minutes after the last good read
	require.Empty(t, s.Get(context.Background(), false).Providers)
}

// A refused run (signed out, another account) drops the entry at once: the numbers of the subscription the person left are never served stale.
func TestServiceDropsTheEntryAtOnceOnANonTransientFailure(t *testing.T) {
	f := &fake{name: "a", ttl: time.Second, p: prov("agy", t0.Add(3*time.Hour))}
	s := New(f)
	now := t0
	s.SetClock(func() time.Time { return now })
	require.Len(t, s.Get(context.Background(), false).Providers, 1)
	f.p, f.err = nil, errors.New("exit 1")
	now = now.Add(time.Minute)
	require.Empty(t, s.Get(context.Background(), false).Providers)
	f.p, f.err = prov("agy", t0.Add(3*time.Hour)), nil // the new account answers: its own numbers
	now = now.Add(time.Minute)
	require.Len(t, s.Get(context.Background(), true).Providers, 1)
}

func TestAgyTimeoutIsTransientAndARefusedRunIsNot(t *testing.T) {
	a := Agy{Bin: func() string { return "/bin/agy" }, Run: func(ctx context.Context, _ string, _, _ []string) ([]byte, error) {
		return nil, errors.New("exit 1")
	}}
	_, err := a.Read(context.Background(), t0)
	require.Error(t, err)
	require.False(t, errors.Is(err, ErrTransient))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	b := Agy{Bin: func() string { return "/bin/agy" }, Run: func(ctx context.Context, _ string, _, _ []string) ([]byte, error) { return nil, ctx.Err() }}
	_, err = b.Read(ctx, t0)
	require.ErrorIs(t, err, ErrTransient)
	require.Equal(t, SubprocessFloor, Agy{}.Floor())
	require.Equal(t, FileFloor, Codex{}.Floor())
}

func TestServiceForgetsAProviderThatShowsNoSubscription(t *testing.T) {
	f := &fake{name: "a", ttl: time.Second, p: prov("claude", t0.Add(time.Hour))}
	s := New(f)
	now := t0
	s.SetClock(func() time.Time { return now })
	require.Len(t, s.Get(context.Background(), false).Providers, 1)
	f.p = nil // an API-key account now: no stale fallback for it
	now = now.Add(time.Minute)
	require.Empty(t, s.Get(context.Background(), false).Providers)
}

func TestServiceShowsNoPercentageOnceItsWindowHasReset(t *testing.T) {
	f := &fake{name: "a", ttl: time.Hour, p: prov("codex", t0.Add(10*time.Minute))}
	s := New(f)
	now := t0
	s.SetClock(func() time.Time { return now })
	require.Len(t, s.Get(context.Background(), false).Providers, 1)
	now = now.Add(11 * time.Minute) // cached, but past its reset
	require.Empty(t, s.Get(context.Background(), false).Providers)
}

func TestServiceMarksOldNumbersStaleAndHasNoAccountFields(t *testing.T) {
	p := prov("claude", t0.Add(5*time.Hour))
	p.AsOf = t0.Add(-time.Hour).Format(time.RFC3339)
	f := &fake{name: "a", ttl: time.Hour, p: p}
	s := New(f)
	s.SetClock(func() time.Time { return t0 })
	res := s.Get(context.Background(), false)
	require.True(t, res.Providers[0].Stale)
	body, _ := json.Marshal(res)
	var m map[string]any
	require.NoError(t, json.Unmarshal(body, &m))
	require.ElementsMatch(t, []string{"v", "refreshed_at", "stale", "providers"}, keys(m))
	pm := m["providers"].([]any)[0].(map[string]any)
	require.ElementsMatch(t, []string{"provider", "source", "as_of", "stale", "windows"}, keys(pm))
	wm := pm["windows"].([]any)[0].(map[string]any)
	require.ElementsMatch(t, []string{"window", "group", "used_fraction", "resets_at"}, keys(wm))
}

func keys(m map[string]any) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}

// agy 1.6.3's real answer (task #28727, read from the CLI with the numbers kept and the texts dropped): the Gemini group has a 5h and a weekly bucket with reset times; the Claude and GPT group's buckets are
// whole (remaining_fraction 1, an integer) and name no reset time. The group still shows, as unused with no reset line. A bucket with a number below 1 and no reset time is not trusted.
const agyReal = `{"conversation_id":"","status":"SUCCESS","response":"x","duration_seconds":0,"num_turns":0,
 "usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},
 "command":{"name":"usage","data":{"description":"d","groups":[
  {"name":"Gemini Models","description":"d","buckets":[
   {"id":"gemini-weekly","name":"Weekly Limit Remaining","description":"d","window":"weekly","remaining_fraction":0.2576981782913208,"reset_time":"2026-12-25T05:14:41Z"},
   {"id":"gemini-5h","name":"5 Hour Limit Remaining","description":"d","window":"5h","remaining_fraction":0.9813353419303894,"reset_time":"2026-12-22T14:35:23Z"}]},
  {"name":"Claude and GPT models","description":"d","buckets":[
   {"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1},
   {"id":"3p-5h","name":"5 Hour Limit Remaining","window":"5h","remaining_fraction":1}]}]}}}`

func TestAgyReadsTheRealCLIShapeIncludingWholeBucketsWithNoResetTime(t *testing.T) {
	got, err := one(agyOf(agyReal, nil, nil).Read(context.Background(), t0))
	require.NoError(t, err)
	require.Len(t, got.Windows, 4)
	by := map[string]Window{}
	for _, w := range got.Windows {
		by[*w.Group+"/"+w.Window] = w
	}
	require.InDelta(t, 0.7423018217, by["Gemini Models/weekly"].UsedFraction, 1e-6)
	require.Equal(t, "2026-12-25T05:14:41Z", by["Gemini Models/weekly"].ResetsAt)
	require.InDelta(t, 0.0186646581, by["Gemini Models/5h"].UsedFraction, 1e-6)
	require.Equal(t, 0.0, by["Claude and GPT models/weekly"].UsedFraction)
	require.Equal(t, "", by["Claude and GPT models/weekly"].ResetsAt)
	require.Equal(t, 0.0, by["Claude and GPT models/5h"].UsedFraction)
	require.Len(t, liveWindows(got.Windows, t0), 4, "a whole window with no reset time is not dropped as expired")

	partial := `{"command":{"data":{"groups":[{"name":"Claude and GPT models","buckets":[{"window":"5h","remaining_fraction":0.4}]}]}}}`
	ps, _ := agyOf(partial, nil, nil).Read(context.Background(), t0)
	require.Empty(t, ps, "a used bucket with no reset time says nothing trustworthy")
}

// currentCodexLine is the shape a current Codex CLI writes (v2.1.58's day): more rate_limits keys than the reader uses, a plan word "prolite", only a primary window of a week, no secondary.
func currentCodexLine(ts string, used float64, reset int64) string {
	return fmt.Sprintf(`{"timestamp":%q,"ordinal":7,"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1}},"rate_limits":{"limit_id":"codex","limit_name":null,"primary":{"used_percent":%v,"window_minutes":10080,"resets_at":%d},"secondary":null,"credits":null,"individual_limit":null,"plan_type":"prolite","rate_limit_reached_type":null,"spend_control_reached":false}}}`, ts, used, reset)
}

func TestCodexReadsTheCurrentCLIShapeWithAProLitePlanAndOneWeeklyWindow(t *testing.T) {
	p := rollout(t, "a.jsonl", currentCodexLine("2026-12-22T11:59:00Z", 41, epoch(80*time.Hour)))
	got, err := one(codexOf(p).Read(context.Background(), t0))
	require.NoError(t, err)
	require.NotNil(t, got, "a Pro Lite plan is a subscription")
	require.Len(t, got.Windows, 1)
	require.Equal(t, "weekly", got.Windows[0].Window)
	require.InDelta(t, 0.41, got.Windows[0].UsedFraction, 1e-9)
}

// codexHomeWith lays out a synthetic CODEX_HOME: sessions/YYYY/MM/DD/rollout-<stamp>-<id>.jsonl, one rollout per entry ("2026/12/21/rollout-...").
func codexHomeWith(t *testing.T, rel map[string]string) string {
	t.Helper()
	home := t.TempDir()
	for name, body := range rel {
		p := filepath.Join(home, "sessions", filepath.FromSlash(name))
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o700))
		require.NoError(t, os.WriteFile(p, []byte(body+"\n"), 0o600))
	}
	return home
}

func TestCodexShowsUsageFromTheNewestRolloutsOnDiskWithNoLiveAgent(t *testing.T) {
	line := currentCodexLine("2026-12-22T11:59:00Z", 55, epoch(70*time.Hour))
	home := codexHomeWith(t, map[string]string{
		"2026/12/22/rollout-2026-12-22T10-00-00-aaaa.jsonl": line,
		"2026/12/20/rollout-2026-12-20T10-00-00-bbbb.jsonl": "not json at all",
	})
	paths := RecentCodexRollouts(home)
	require.Len(t, paths, 2)
	require.Contains(t, paths[0], "2026-12-22", "newest first")
	got, err := one(codexOf(paths...).Read(context.Background(), t0))
	require.NoError(t, err)
	require.NotNil(t, got)
	require.InDelta(t, 0.55, got.Windows[0].UsedFraction, 1e-9)
}

func TestRecentCodexRolloutsIsBoundedAndNeverFollowsALinkOrReadsOtherFiles(t *testing.T) {
	files := map[string]string{}
	for d := 1; d <= 6; d++ { // six day folders: only the newest three are looked in
		for i := 0; i < 10; i++ { // ten rollouts a day: only eight
			files[fmt.Sprintf("2026/12/%02d/rollout-2026-12-%02dT10-%02d-00-id%d.jsonl", d, d, i, i)] = "{}"
		}
	}
	files["2026/12/06/notes.txt"] = "x"                             // not a rollout
	files["2026/12/06/rollout-link.txt"] = "x"                      // wrong extension
	files["20261/12/06/rollout-2026-12-06T10-00-00-x.jsonl"] = "{}" // not a year folder
	home := codexHomeWith(t, files)
	if runtime.GOOS != "windows" {
		require.NoError(t, os.Symlink(filepath.Join(home, "sessions", "2026", "12", "05"), filepath.Join(home, "sessions", "2026", "12", "99")))
		require.NoError(t, os.Symlink("/etc/hosts", filepath.Join(home, "sessions", "2026", "12", "06", "rollout-2026-12-06T23-59-59-link.jsonl")))
	}
	paths := RecentCodexRollouts(home)
	require.Len(t, paths, 3*codexRecentFiles)
	for _, p := range paths {
		require.Contains(t, p, "rollout-")
		require.NotContains(t, p, "link")
		require.NotContains(t, p, string(filepath.Separator)+"99"+string(filepath.Separator))
		require.NotContains(t, p, "2026-12-03")
	}
	require.Nil(t, RecentCodexRollouts(filepath.Join(t.TempDir(), "missing")))
	require.Nil(t, RecentCodexRollouts(""))
}

func TestCodexHomeFollowsTheEnvironment(t *testing.T) {
	t.Setenv("CODEX_HOME", "/somewhere/codex")
	require.Equal(t, "/somewhere/codex", CodexHome())
}
