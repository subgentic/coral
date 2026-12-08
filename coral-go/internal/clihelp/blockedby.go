package clihelp

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// ParseBlockedBy reads a --blocked-by value (CLI sprint item d). It takes task numbers the way people write them, "2", "2,3", "2 3", "#2 #3"
// or "#2, #3", and the JSON the API takes: [2,3] or [{"task_id":2,"condition":"success","required_artifacts":["build"]}]. The result is what
// the API's blocked_by takes: a list of numbers, or the JSON as given. A value that is neither is an error that shows both forms, so the
// caller refuses it before anything is sent.
func ParseBlockedBy(v string) (any, error) {
	s := strings.TrimSpace(v)
	if s == "" {
		return nil, blockedByError(v)
	}
	if strings.HasPrefix(s, "[") || strings.HasPrefix(s, "{") {
		var deps any
		if err := json.Unmarshal([]byte(s), &deps); err != nil {
			return nil, fmt.Errorf("%w (%v)", blockedByError(v), err)
		}
		if _, ok := deps.([]any); !ok {
			return nil, blockedByError(v) // one object is written as a list of one: [{"task_id":2}]
		}
		return deps, nil
	}
	var ids []int64
	for _, word := range strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == ' ' || r == '\t' || r == '\n' || r == '\r' }) {
		n, err := strconv.ParseInt(strings.TrimPrefix(word, "#"), 10, 64)
		if err != nil || n <= 0 {
			return nil, blockedByError(v)
		}
		ids = append(ids, n)
	}
	if len(ids) == 0 { // only separators (",", ", ,"): no task named, which must not become "no blocker"
		return nil, blockedByError(v)
	}
	return ids, nil
}

func blockedByError(v string) error {
	return fmt.Errorf(`--blocked-by takes task numbers (2,3 or "2 3" or "#2 #3") or JSON ([2,3] or [{"task_id":2,"condition":"success"}]), got %q`, v)
}
