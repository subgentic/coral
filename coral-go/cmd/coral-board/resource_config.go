package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/resources"
)

// `resource import` and `resource settings` (task #29236, design-14170 areas 10 and 4): a declarative resources file, and the queue's timing. Both go through the same API the other resource commands use.

const resourceConfigUsage = `  resource import <file|-> [--dry-run]            The Operator or an Orchestrator: define the resources and queue settings a resources.yml names, as resource define would (--dry-run changes nothing and says what would happen)
  resource settings [--json] [--default-lease 30m] [--wait-stale 30s] [--claim-window 2m] [--idle-grace 3m] [--entries-per-agent 3] [--aging-step 3m|off] [--aging-cap 30]
                                                  Show the queue's timing, or change the ones named (the Operator or an Orchestrator). A resource's own --lease and --idle-grace win`

func resourceImport(rest []string) {
	fs := flag.NewFlagSet("resource import", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	dry := fs.Bool("dry-run", false, "check the file and say what would happen; change nothing")
	// the file comes first, as in `resource define <name> ...`
	var file string
	if len(rest) > 0 && !strings.HasPrefix(rest[0], "-") || (len(rest) > 0 && rest[0] == "-") {
		file, rest = rest[0], rest[1:]
	}
	if fs.Parse(rest) != nil || file == "" || fs.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "Usage: coral-board resource import <file|-> [--dry-run]")
		exitFn(1)
		return
	}
	var data []byte
	var err error
	if file == "-" {
		data, err = io.ReadAll(io.LimitReader(os.Stdin, resources.MaxConfigFile+1))
	} else {
		data, err = os.ReadFile(file)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "Could not read the file: "+err.Error())
		exitFn(1)
		return
	}
	if len(data) > resources.MaxConfigFile {
		fmt.Fprintf(os.Stderr, "The file is larger than %d KB.\n", resources.MaxConfigFile>>10)
		exitFn(1)
		return
	}
	path := "/resource-import"
	if *dry {
		path += "?check=1"
	}
	out, status, err := apiCallRawAt("/api", "POST", path, map[string]string{"yaml": string(data)}, 30*time.Second)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not import "+file, err, status, out)
		return
	}
	var res resources.ImportResult
	if json.Unmarshal(out, &res) != nil {
		resourceFail("Could not read the answer", nil, status, out)
		return
	}
	fmt.Print(importText(res))
}

func importText(res resources.ImportResult) string {
	var b strings.Builder
	verb := map[bool]map[string]string{
		false: {"created": "Created", "updated": "Updated"},
		true:  {"created": "Would create", "updated": "Would update"},
	}
	for _, it := range res.Resources {
		fmt.Fprintf(&b, "%s %s.\n", verb[res.DryRun][it.Action], it.Name)
	}
	switch {
	case res.SettingsChanged && res.DryRun:
		b.WriteString("Would change the queue settings.\n")
	case res.SettingsChanged:
		b.WriteString("Changed the queue settings.\n")
	}
	if len(res.Resources) == 0 && !res.SettingsChanged {
		b.WriteString("The file names nothing to change.\n")
	}
	return b.String()
}

func resourceSettings(rest []string) {
	fs := flag.NewFlagSet("resource settings", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	asJSON := fs.Bool("json", false, "print the settings as JSON")
	set := map[string]*string{}
	for _, f := range [][2]string{{"default-lease", "default_lease"}, {"wait-stale", "wait_stale"}, {"claim-window", "claim_window"}, {"idle-grace", "idle_grace"}, {"aging-step", "aging_step"}} {
		set[f[1]] = fs.String(f[0], "", "a length of time such as 30m")
	}
	perAgent := fs.Int("entries-per-agent", 0, "entries one agent may have waiting per resource")
	ageCap := fs.Int("aging-cap", 0, "the most points aging adds")
	if fs.Parse(rest) != nil || fs.NArg() != 0 {
		fmt.Fprintln(os.Stderr, resourceConfigUsage)
		exitFn(1)
		return
	}
	patch := map[string]any{}
	for k, v := range set {
		if *v != "" {
			patch[k] = *v
		}
	}
	if *perAgent != 0 {
		patch["entries_per_agent"] = *perAgent
	}
	if *ageCap != 0 {
		patch["aging_cap"] = *ageCap
	}
	method, body := "GET", any(nil)
	if len(patch) > 0 {
		method, body = "PUT", patch
	}
	out, status, err := apiCallRawAt("/api", method, "/resource-settings", body, 30*time.Second)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not read or change the queue settings", err, status, out)
		return
	}
	if *asJSON {
		fmt.Println(string(out))
		return
	}
	var got struct {
		Settings map[string]any `json:"settings"`
	}
	if json.Unmarshal(out, &got) != nil {
		resourceFail("Could not read the queue settings", nil, status, out)
		return
	}
	if len(patch) > 0 {
		fmt.Println("Changed the queue settings.")
	}
	for _, k := range []string{"default_lease", "wait_stale", "claim_window", "idle_grace", "entries_per_agent", "aging_step", "aging_cap"} {
		fmt.Printf("%-18s %v\n", k, got.Settings[k])
	}
}
