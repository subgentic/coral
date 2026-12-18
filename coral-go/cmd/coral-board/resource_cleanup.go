package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
)

// Task #24838 (queues slice 4): the setup and cleanup lines of a resource, shown and decided here.

type resDirty struct {
	Slot   int    `json:"slot"`
	Failed bool   `json:"failed"`
	Why    string `json:"why"`
}

// printSetupCleanup says what runs for the holder: setup (the box's prelude, before a run through claim --run or heavy run) and cleanup (when the slot goes back). The text is shell the Operator wrote, so it is
// shown only to the Operator at this computer (the server hides it from the rest); everyone else is told that it exists.
func printSetupCleanup(v resView) {
	switch {
	case v.Prelude != "":
		fmt.Println("  setup: " + plainText(cleanLine(v.Prelude)) + "  (runs before a claim --run or heavy run command; do it yourself after a hand claim)")
	case v.HasPrelude:
		fmt.Println("  setup: the Operator set one; it runs before a claim --run or heavy run command (after a hand claim, ask the Operator for it)")
	}
	switch {
	case v.Cleanup != "":
		fmt.Println("  cleanup: " + plainText(cleanLine(v.Cleanup)) + "  (Coral runs it when your slot goes back, however it goes back)")
	case v.HasCleanup:
		fmt.Println("  cleanup: Coral runs the Operator's line when your slot goes back, however it goes back")
	}
	switch {
	case v.CleanupProposed != "":
		fmt.Println("  cleanup proposed, waiting for the Operator: " + plainText(cleanLine(v.CleanupProposed)) + "  (coral-board resource approve-cleanup " + plainText(v.Name) + ")")
	case v.HasProposal:
		fmt.Println("  a cleanup is proposed and waits for the Operator's approval; nothing runs until then")
	}
	for _, d := range v.Dirty {
		if d.Failed {
			fmt.Printf("  slot %d is CLOSED: its cleanup failed (%s). coral-board resource clean %s runs it again\n", d.Slot, plainText(d.Why), plainText(v.Name))
		} else {
			fmt.Printf("  slot %d is being cleaned; it is handed out again when that is done\n", d.Slot)
		}
	}
}

func cleanLine(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 160 {
		s = s[:160] + "..."
	}
	return s
}

// resourceCleanup is `resource clean|approve-cleanup|deny-cleanup <name>`.
func resourceCleanup(sub string, rest []string) {
	name := resourceName(rest, sub)
	switch sub {
	case "clean":
		data, status, err := resourceCall("POST", "/"+name+"/clean", map[string]string{})
		if err != nil || status != http.StatusOK {
			resourceFail("Could not run the cleanup", err, status, data)
			return
		}
		fmt.Println("Cleanup started for the closed slots of " + plainText(rest[0]) + ": coral-board resource status " + plainText(rest[0]) + " shows when they open.")
	case "deny-cleanup":
		data, status, err := resourceCall("POST", "/"+name+"/cleanup/deny", map[string]string{})
		if err != nil || status != http.StatusOK {
			resourceFail("Could not drop the proposal", err, status, data)
			return
		}
		fmt.Println("The cleanup proposal for " + plainText(rest[0]) + " is dropped.")
	case "approve-cleanup":
		v, ok := readResView(name)
		if !ok {
			return
		}
		if v.CleanupProposed == "" {
			fmt.Fprintln(os.Stderr, "Nothing to approve: "+plainText(rest[0])+" has no cleanup proposal waiting (or you are neither the Operator at this computer nor the team's Orchestrator seat).")
			exitFn(1)
			return
		}
		fmt.Println("Approving this exact line for " + plainText(rest[0]) + ": " + plainText(v.CleanupProposed))
		data, status, err := resourceCall("POST", "/"+name+"/cleanup/approve", map[string]string{"text": v.CleanupProposed})
		if err != nil || status != http.StatusOK {
			resourceFail("Could not approve", err, status, data)
			return
		}
		fmt.Println("Approved. It runs when a slot of " + plainText(rest[0]) + " goes back.")
	}
}

// readResView reads one resource as the server shows it to this caller.
func readResView(name string) (resView, bool) {
	var v resView
	data, status, err := resourceCall("GET", "/"+name, nil)
	if err != nil || status != http.StatusOK {
		resourceFail("Could not read the resource", err, status, data)
		return v, false
	}
	if json.Unmarshal(data, &v) != nil {
		fmt.Fprintln(os.Stderr, "Could not read the resource: the answer was not understood")
		exitFn(1)
		return v, false
	}
	return v, true
}
