package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// runBegan is when this command began: a run's wait is measured from it (the claim is this process's first act).
var runBegan = time.Now()

// ranOnText is the first line of a routed run (design note section 5.1, task #24197): where it ran, which slot, and how long it waited. slot and slots 0 leave the slot out (not known).
func ranOnText(box string, slot, slots int, waited time.Duration) string {
	var b strings.Builder
	b.WriteString("[coral] ran on " + plainText(box))
	if slot > 0 && slots > 0 {
		fmt.Fprintf(&b, ", slot %d of %d", slot, slots)
	}
	fmt.Fprintf(&b, ", waited %d s", int(waited.Round(time.Second)/time.Second))
	return b.String()
}

// printRanOn prints that line for the run that was just granted box (a pool's member, or the resource itself). The slot is read from the box's own resource: the place of this agent's hold among its holders.
// A box that cannot be read still gets its line, without the slot.
func printRanOn(box, me string) {
	slot, slots := 0, 0
	if data, status, err := resourceCall("GET", "/"+box, nil); err == nil && status == http.StatusOK {
		var v struct {
			Slots   int `json:"slots"`
			Holders []struct {
				Agent string `json:"agent"`
			} `json:"holders"`
		}
		if json.Unmarshal(data, &v) == nil {
			slots = v.Slots
			for i, h := range v.Holders {
				if h.Agent == me {
					slot = i + 1
				}
			}
			if slot == 0 && len(v.Holders) > 0 && slots > 0 { // the pool's entry may be under another name: the newest hold is this one
				slot = len(v.Holders)
			}
		}
	}
	fmt.Println(ranOnText(box, slot, slots, time.Since(runBegan)))
}
