package clihelp

import (
	"fmt"
	"reflect"
	"strings"
	"unicode"
)

// MergedBlockedBy reads every value of a repeated --blocked-by (#341) and joins them: in the order given, each task once. An empty value
// adds nothing; a value ParseBlockedBy refuses is an error, so the caller refuses the command before anything is sent. No value gives nil.
func MergedBlockedBy(values []string) (any, error) {
	var parsed []any
	for _, v := range values {
		if v == "" {
			continue
		}
		d, err := ParseBlockedBy(v)
		if err != nil {
			return nil, err
		}
		parsed = append(parsed, d)
	}
	return mergeBlockedBy(parsed), nil
}

// MergedNames reads every value of a repeated comma-separated list flag (--outputs, --reviewers, --notify): names trimmed, in the order
// given, each once (fold: a name differing only in case is the same one, as member names are). An empty value adds nothing. A value that
// names nothing (",", " , ") or a name with a control or format character is an error, so the caller refuses it before anything is sent:
// a slip must not become "no reviewers". No names gives nil.
func MergedNames(flag string, values []string, fold bool) ([]string, error) {
	var out []string
	seen := map[string]bool{}
	for _, v := range values {
		if v == "" {
			continue
		}
		named := false
		for _, name := range strings.Split(v, ",") {
			if name = strings.TrimSpace(name); name == "" {
				continue
			}
			if strings.IndexFunc(name, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }) >= 0 {
				return nil, fmt.Errorf("--%s takes names separated by commas; %q has a control or invisible character", flag, name)
			}
			named = true
			key := name
			if fold {
				key = strings.ToLower(name)
			}
			if !seen[key] {
				seen[key] = true
				out = append(out, name)
			}
		}
		if !named {
			return nil, fmt.Errorf("--%s takes names separated by commas (\"A,B\"), got %q", flag, v)
		}
	}
	return out, nil
}

// mergeBlockedBy joins the values of a repeated --blocked-by, in the order given, each task once. One value is sent as it was parsed. A JSON object
// (it can name a condition) takes the place of a bare number for the same task; two different objects are both sent, for the server to judge.
func mergeBlockedBy(values []any) any {
	switch len(values) {
	case 0:
		return nil
	case 1:
		return values[0]
	}
	var out []any
	add := func(item any) {
		id, isObject := blockedByTask(item)
		for i, have := range out {
			haveID, haveObject := blockedByTask(have)
			switch {
			case reflect.DeepEqual(have, item), id != 0 && id == haveID && !isObject:
				return
			case id != 0 && id == haveID && !haveObject:
				out[i] = item
				return
			}
		}
		out = append(out, item)
	}
	for _, v := range values {
		switch list := v.(type) {
		case []int64:
			for _, n := range list {
				add(float64(n)) // as JSON reads a number, so 2 and [2] are the same task
			}
		case []any:
			for _, item := range list {
				add(item)
			}
		}
	}
	if out == nil {
		return []any{}
	}
	return out
}

// blockedByTask is the task of this board a dependency names (0 when it names none, or names a board: that is only ever an exact duplicate of itself)
// and whether it is written as an object.
func blockedByTask(item any) (float64, bool) {
	if object, ok := item.(map[string]any); ok {
		if _, otherBoard := object["board_id"]; otherBoard {
			return 0, true
		}
		id, _ := object["task_id"].(float64)
		return id, true
	}
	id, _ := item.(float64)
	return id, false
}
