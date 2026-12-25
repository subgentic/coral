package secrets

import (
	"math/rand"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// QA on #5158: places the gate must still look at. Each text is one the rules redact over the whole text, so the gated spans must equal them.
func TestKeywordGateKeepsWhatTheRulesFindInOddText(t *testing.T) {
	v := "Xk9mQ2vL7pR4tZ8wN3bY"
	for name, text := range map[string]string{
		"a long s (U+017F) in the name, which (?i) folds to s":                                  "paſſword=" + v,
		"a Kelvin sign (U+212A) in the name, which folds to k":                                  "api_Key=" + v,
		"a Kelvin sign in token":                                                                "toKen: " + v,
		"a long s in mysql":                                                                     "myſql -u r -p" + v,
		"white space between the separator and the value":                                       "api_key=" + strings.Repeat(" ", 9000) + v,
		"newlines between the separator and the value":                                          "token:" + strings.Repeat("\n", 9000) + v,
		"a flag name of 60 characters":                                                          "tool --" + strings.Repeat("a-", 30) + "password " + v,
		"a flag name of 100 characters":                                                         "tool --" + strings.Repeat("ab-", 34) + "token " + v,
		"a name chain over the look-back whose first word says password, an 11-character value": "x" + "PASSWORD" + strings.Repeat("a-", 600) + "x-api-key=mysql--user\r\nrest",
		"a --flag after a carriage return or a form feed":                                       "tool\r--password " + v + "\f--token " + v,
	} {
		sameCoverage(t, name, text)
		sameCoverage(t, name+" in lines", "pre\n"+text+"\npost: 1\n")
	}
}

// Random text built from the pieces the rules read, with the odd ones (long blanks, long names, two letters that fold, form feeds) the gate's own test leaves out.
func TestKeywordGateOnOddRandomText(t *testing.T) {
	t.Parallel() // pure and read-only on the redactor: runs after the timing tests, together (#354)
	pieces := []string{"api_key", "token", "TOKEN", "x-api-key", "password", "PASSWORD", "secret", "DB_PASSWORD", "PGPASSWORD", "STRIPE_KEY", "key", "sig", "auth",
		"Authorization", "Cookie", "Set-Cookie", "curl", "-u", "--user", "mysql", "mysqldump", "-p", "sshpass", "--password", "--token", "--api-key", "--", "-",
		"bearer", "=", ":", "\uFF1D", "%3D", "%253D", "%3F", "%3A", "%253A", "%20", "+", "&quot;", "&#34;", "&#x22;", "&apos;", "&#39;", "&amp;", "&", "?", ";", " ", "  ", "\t", "\n", "\r\n", "\f", "\u00a0", `"`, "'", `\"`, `\\`, "<", ">", "%", "_", ".",
		"\u017f", "\u212a", "pa\u017f\u017fword", "Zq8Lm2Xv9Rt4Wk7Pd3Hs", "abcdefgh", "a1", "x", strings.Repeat(" ", 2000), strings.Repeat("a-", 40),
		strings.Repeat("ab_", 30), strings.Repeat("x", 1100), strings.Repeat("\n", 50), "\u00e9", "A_KEY", "_KEY", "KEY", "export "}
	r := rand.New(rand.NewSource(51580))
	n := 4000
	if v, err := strconv.Atoi(os.Getenv("KEYWORD_GATE_ITERATIONS")); err == nil {
		n = v // a longer run on demand (QA ran 60000)
	}
	for i := 0; i < n; i++ {
		var b strings.Builder
		for n := 3 + r.Intn(30); n > 0; n-- {
			b.WriteString(pieces[r.Intn(len(pieces))])
		}
		sameCoverage(t, "odd random", b.String())
	}
}

// The gate reads a text of nothing but names once: each name's window ends at the first byte a value cannot hold, and without a memory of the
// stretch already scanned that was one scan to the end of the text per name (256 KiB of "token=" took 3.7 s; a Scanner gives the detector 16 KiB at a time,
// so it showed as speed, not a hang).
func TestKeywordGateIsLinearOnTextOfNames(t *testing.T) {
	if raceEnabled {
		t.Skip("the time is not read under -race")
	}
	for _, unit := range []string{"token=", "key:", "token%3D", "api_key=v;", "--password=x"} {
		if ratio, ok := growthRatio(func(text string) { keywordSpans(text) }, unit, growthSmall, growthBig, growthRuns); ok && ratio > maxLinearGrowth {
			t.Errorf("%q repeated: sixteen times the text took %.1f times as long (linear is 16, quadratic 256)", unit, ratio)
		}
	}
}

// The check is relative, not a wall-clock budget (#21793: a loaded CI runner took 1.81 s against a fixed 1.5 s; #21894: a loaded runner then showed 10.8 against a bound of 9 on texts only four times apart): the same run
// times a short text and one sixteen times as long and compares them. Linear is a ratio of 16 and quadratic 256; the bound sits between them, far from both, so a noisy machine has to be 4 times off to fail it.
// The runs alternate (short, long, short, long ...) and each size keeps its best, so a load that comes and goes cannot slow only one of the two sizes for every run.
const (
	maxLinearGrowth = 64.0
	growthSmall     = 16 << 10
	growthBig       = 256 << 10
	growthRuns      = 7
)

// growthRatio times run on small and big bytes of repeated unit, alternating the two sizes for reps rounds and keeping the best of each, and returns big/small. ok is false when the small run is too quick to measure:
// nothing quadratic is that quick at this size.
func growthRatio(run func(string), unit string, small, big, reps int) (ratio float64, ok bool) {
	texts := [2]string{strings.Repeat(unit, small/len(unit)), strings.Repeat(unit, big/len(unit))}
	// A clock that ticks in a millisecond or more (Windows: #29381) reads a quick small run as nothing. So the small text is run batch times per reading and the reading divided by batch: the same work per call, a
	// reading far above a tick, and the big text still runs once per reading.
	// batch doubles until a reading of it takes 20 ms by the clock itself, so a clock that reads a quick call as 0 only costs a few more doublings, never a guess that is far too long.
	batch := 1
	for ; batch < 4096; batch *= 2 {
		start := time.Now()
		for j := 0; j < batch; j++ {
			run(texts[0])
		}
		if time.Since(start) >= 20*time.Millisecond {
			break
		}
	}
	var best [2]time.Duration
	for i := 0; i < reps; i++ {
		for k, text := range texts {
			n := 1
			if k == 0 {
				n = batch
			}
			start := time.Now()
			for j := 0; j < n; j++ {
				run(text)
			}
			if d := time.Since(start) / time.Duration(n); i == 0 || d < best[k] {
				best[k] = d
			}
		}
	}
	if best[0]*time.Duration(batch) < time.Millisecond {
		return 0, false
	}
	return float64(best[1]) / float64(best[0]), true
}

// standInSink takes the stand-ins' result so the compiler cannot drop their loops (on Windows the old loops read as 0 ns, so the check had nothing to compare: #21920).
var standInSink int

// scanFrom is the work the stand-ins do per byte: each step depends on the one before, so it is neither dropped nor vectorised and costs about a nanosecond.
func scanFrom(text string, from int) int {
	n := from
	for j := from; j < len(text); j++ {
		n = n*31 + int(text[j])
	}
	return n
}

// The mutant: a scan that goes back to the end of the text once per name (what the gate did before it remembered the stretch scanned) is quadratic, and the relative check says so.
// Its small run must be measurable (ok), and not being measurable fails the test: a check that cannot measure must never pass for one that caught the mutant.
func TestTheGrowthCheckCatchesAQuadraticScan(t *testing.T) {
	if raceEnabled {
		t.Skip("the time is not read under -race")
	}
	quadratic := func(text string) {
		n := 0
		for i := 0; i < len(text); i += 12 { // one name every twelve bytes
			n += scanFrom(text, i) // each scans to the end
		}
		standInSink = n
	}
	ratio, ok := growthRatio(quadratic, "token=", 8<<10, 128<<10, 2) // smaller texts than the real check: the stand-in is quadratic and must stay quick (about a second for the long one)
	if !ok || ratio <= maxLinearGrowth {
		t.Fatalf("a quadratic scan was not caught: ratio %.1f measurable=%v", ratio, ok)
	}
	linear := func(text string) { standInSink = scanFrom(text, 0) }
	// Sizes where one pass is several milliseconds, far above any clock's step, so the ratio is always read.
	ratio, ok = growthRatio(linear, "token=", 4<<20, 64<<20, 5)
	if !ok {
		t.Fatalf("the linear stand-in was too quick to measure: ratio %.1f", ratio)
	}
	if ratio > maxLinearGrowth {
		t.Fatalf("a linear scan was called quadratic: ratio %.1f", ratio)
	}
}
