package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/resources"
)

// resource spread [--since 4h] [--json] (task #24213, the design note's section 7): where the test commands ran, who waited too long while a capable box stood free, and any fallback to a heavier queue after a setup
// fault. The server does the counting (resources.BuildSpread); this prints it. Names and counts only.
func resourceSpread(rest []string) {
	fs := flag.NewFlagSet("resource spread", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	since := fs.String("since", "4h", "how far back, such as 4h or 90m")
	asJSON := fs.Bool("json", false, "print the report as JSON")
	if fs.Parse(rest) != nil || fs.NArg() != 0 {
		fmt.Fprintln(os.Stderr, resourceUsageText)
		exitFn(1)
		return
	}
	data, status, err := apiCallRawAt("/api", "GET", "/resource-spread?since="+url.QueryEscape(*since), nil, 30*time.Second)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not read the spread report", err, status, data)
		return
	}
	if *asJSON {
		fmt.Println(string(data))
		return
	}
	var r resources.SpreadReport
	if json.Unmarshal(data, &r) != nil {
		resourceFail("Could not read the spread report", nil, status, data)
		return
	}
	fmt.Print(spreadText(r, *since))
}

func spreadText(r resources.SpreadReport, since string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Spread over the last %s (to %s UTC)\n\n", since, r.Until.UTC().Format("15:04"))
	fmt.Fprintf(&b, "%-14s %-6s %-9s %-6s %s\n", "BOX", "SLOTS", "HELD NOW", "RUNS", "TEST COMMANDS")
	for _, x := range r.Boxes {
		var kinds []string
		for k, n := range x.ByKind {
			kinds = append(kinds, fmt.Sprintf("%s %d", k, n))
		}
		sort.Strings(kinds)
		fmt.Fprintf(&b, "%-14s %-6d %-9d %-6d %d  %s\n", x.Box, x.Slots, x.Held, x.Runs, x.TestRuns, strings.Join(kinds, ", "))
	}
	b.WriteString("\n")
	ok := func(v bool) string {
		if v {
			return "ok"
		}
		return "NOT MET"
	}
	fmt.Fprintf(&b, "1. Test commands ran on %d box(es); the goal is 3 or more: %s\n", r.BoxesUsed, ok(r.AcceptedBoxes))
	fmt.Fprintf(&b, "2. Waits over 5 minutes while a capable, healthy box had a free slot: %d: %s\n", len(r.LongWaits), ok(r.AcceptedWaits))
	for i, w := range r.LongWaits {
		if i == 5 {
			fmt.Fprintf(&b, "   ... and %d more (--json)\n", len(r.LongWaits)-5)
			break
		}
		state := "ended"
		if !w.Ended {
			state = "still waiting"
		}
		fmt.Fprintf(&b, "   %s waited %d min (%s) while %s was free\n", w.Resource, w.WaitedS/60, state, w.FreeBox)
	}
	fmt.Fprintf(&b, "3. Runs that fell back to a heavier queue after a setup fault: %d: %s (setup faults: %d)\n", len(r.Fallbacks), ok(r.AcceptedFalls), r.SetupFaults)
	for _, f := range r.Fallbacks {
		fmt.Fprintf(&b, "   %s after a fault on %s\n", f.Resource, f.Box)
	}
	if r.Dropped > 0 {
		fmt.Fprintf(&b, "\n%d change(s) were not recorded since the file opened: the numbers may be low.\n", r.Dropped)
	}
	return b.String()
}
