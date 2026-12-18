package main

import (
	"encoding/json"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/pkg/resourcequeue"
	"net/http"
)

// matchedRunPattern reads definitions and matches locally. Only the configured
// pattern name leaves this process; the command is never sent in a claim.
func matchedRunPattern(key, command string) string {
	data, status, err := resourceCall("GET", "", nil)
	if err != nil || status != http.StatusOK {
		return ""
	}
	var reply struct {
		Resources []resView `json:"resources"`
	}
	if json.Unmarshal(data, &reply) != nil {
		return ""
	}
	var all []resourcequeue.Status
	for _, v := range reply.Resources {
		all = append(all, resourcequeue.Status{Resource: resourcequeue.Resource{Key: v.Name, Members: v.Members, Match: v.Match, OverflowFor: v.OverflowFor}})
	}
	pattern, _ := resources.MatchCommand(command, resources.RunPatterns(key, all))
	return pattern
}
