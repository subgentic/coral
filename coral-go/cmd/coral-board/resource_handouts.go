package main

import (
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Handouts in the CLI (task #24837): `resource define --handout port=range:8450-8489/10` (a range cut into parts of 10, one per slot), `--handout folder=template:/tmp/ts-{slot}`, `--handout seat=list:a,b,c`.

// parseHandout reads one --handout value: name=range:from-to/each, name=template:text-with-{slot} or name=list:a,b,c.
func parseHandout(s string) (resourcequeue.Handout, error) {
	bad := fmt.Errorf("--handout wants name=range:8450-8489/10, name=template:/tmp/ts-{slot} or name=list:a,b,c, not %q", s)
	name, rest, ok := strings.Cut(s, "=")
	kind, val, ok2 := strings.Cut(rest, ":")
	if !ok || !ok2 || name == "" || val == "" {
		return resourcequeue.Handout{}, bad
	}
	h := resourcequeue.Handout{Name: name, Kind: kind}
	switch kind {
	case resourcequeue.HandoutRange:
		span, each, ok := strings.Cut(val, "/")
		lo, hi, ok2 := strings.Cut(span, "-")
		from, e1 := strconv.Atoi(lo)
		to, e2 := strconv.Atoi(hi)
		n, e3 := strconv.Atoi(each)
		if !ok || !ok2 || e1 != nil || e2 != nil || e3 != nil {
			return h, bad
		}
		h.From, h.To, h.Each = from, to, n
	case resourcequeue.HandoutTemplate:
		h.Template = val
	case resourcequeue.HandoutList:
		h.List = strings.Split(val, ",")
	default:
		return h, bad
	}
	return h, nil
}

// handoutDefWords is a handout as it is defined, for resource info and status: "port 8450-8489, 10 each".
func handoutDefWords(h resourcequeue.Handout) string {
	switch h.Kind {
	case resourcequeue.HandoutRange:
		return fmt.Sprintf("%s: ports %d-%d, %d each", h.Name, h.From, h.To, h.Each)
	case resourcequeue.HandoutTemplate:
		return h.Name + ": " + h.Template
	}
	return h.Name + ": " + strings.Join(h.List, ", ")
}

// printHandouts says what the grant handed the holder (a statement, not a fence) and how a command gets it.
func printHandouts(hv []resourcequeue.HandoutValue) {
	if len(hv) == 0 {
		return
	}
	names := make([]string, 0)
	for k := range resourcequeue.HandoutEnv(hv) {
		names = append(names, k)
	}
	sort.Strings(names)
	fmt.Printf("Handed to you: %s. Use these, not others. A claim --run sets %s for its command.\n", plainText(resourcequeue.HandoutWords(hv)), strings.Join(names, ", "))
}

// handoutExports is the env as `export` text for a command that runs on another machine; a handout is letters, digits and . _ / : - only, so the text is safe in a shell.
func handoutExports(env map[string]string) string {
	if len(env) == 0 {
		return ""
	}
	keys := make([]string, 0, len(env))
	for k := range env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	b.WriteString("export")
	for _, k := range keys {
		b.WriteString(" " + k + "=" + env[k])
	}
	return b.String() + "; "
}

// handoutEnviron is os.Environ with the handouts added.
func handoutEnviron(env map[string]string) []string {
	out := os.Environ()
	for k, v := range env {
		out = append(out, k+"="+v)
	}
	return out
}
