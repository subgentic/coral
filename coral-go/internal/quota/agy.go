package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/executil"
)

const (
	agyDeadline  = 5 * time.Second
	agyOutputMax = 256 << 10
)

// Agy asks the Antigravity CLI for its usage with fixed arguments: no user input reaches the command line, standard input is empty, the call ends after five seconds, the output is capped, and the
// environment keeps only what the CLI needs to find its own login (the home folder and the XDG folders). Its output and error text are parsed and then dropped: never logged, never returned.
type Agy struct {
	Bin func() string // the CLI, resolved the way Coral's own agent launch resolves it, at each look; "" when there is none
	// Run runs the command and returns its standard output; nil uses the real CLI. For tests.
	Run func(ctx context.Context, bin string, args, env []string) ([]byte, error)
}

func (Agy) Name() string         { return "agy" }
func (Agy) TTL() time.Duration   { return 300 * time.Second }
func (Agy) Floor() time.Duration { return SubprocessFloor }

var agyArgs = []string{"usage", "--json"}

// agyEnv is the whole environment the CLI gets.
func agyEnv(environ []string) []string {
	var env []string
	for _, kv := range environ {
		k, _, ok := strings.Cut(kv, "=")
		if !ok {
			continue
		}
		switch {
		case k == "HOME", k == "USERPROFILE", k == "APPDATA", k == "LOCALAPPDATA", strings.HasPrefix(k, "XDG_"):
			env = append(env, kv)
		}
	}
	return env
}

type capped struct {
	buf bytes.Buffer
}

func (c *capped) Write(p []byte) (int, error) {
	if room := agyOutputMax - c.buf.Len(); room > 0 {
		if len(p) > room {
			c.buf.Write(p[:room])
		} else {
			c.buf.Write(p)
		}
	}
	return len(p), nil // the rest is dropped, not an error: the command keeps running to its deadline
}

func (a Agy) run(ctx context.Context, bin string) ([]byte, error) {
	env := agyEnv(os.Environ())
	if a.Run != nil {
		return a.Run(ctx, bin, agyArgs, env)
	}
	cmd := executil.Command(ctx, bin, agyArgs...)
	cmd.Stdin = nil
	cmd.Dir = os.TempDir()
	cmd.Env = env
	var out capped
	cmd.Stdout = &out
	cmd.Stderr = nil // dropped
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	return out.buf.Bytes(), nil
}

// agyWindow is one bucket of agy's answer. The group's name sits on the group or on the bucket; a bucket may be a field of the group itself or one of its buckets/windows.
type agyBucket struct {
	Window            string   `json:"window"`
	RemainingFraction *float64 `json:"remaining_fraction"`
	ResetTime         string   `json:"reset_time"`
}

type agyGroup struct {
	agyBucket
	Name        string      `json:"name"`
	Group       string      `json:"group"`
	DisplayName string      `json:"display_name"`
	Title       string      `json:"title"`
	Buckets     []agyBucket `json:"buckets"`
	Windows     []agyBucket `json:"windows"`
}

func (g agyGroup) label() string {
	for _, s := range []string{g.Name, g.DisplayName, g.Title, g.Group} {
		if s = cleanLabel(s); s != "" {
			return s
		}
	}
	return ""
}

// cleanLabel keeps a group name only if it is short plain words, since it reaches the dashboard.
func cleanLabel(s string) string {
	s = strings.TrimSpace(s)
	if s == "" || len([]rune(s)) > 40 {
		return ""
	}
	for _, r := range s {
		if !(r == ' ' || r == '-' || r == '_' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z') {
			return ""
		}
	}
	return s
}

func (a Agy) Read(ctx context.Context, now time.Time) ([]Provider, error) {
	if a.Bin == nil {
		return nil, nil
	}
	bin := a.Bin()
	if bin == "" {
		return nil, nil
	}
	cctx, cancel := context.WithTimeout(ctx, agyDeadline)
	defer cancel()
	out, err := a.run(cctx, bin)
	if err != nil {
		if cctx.Err() != nil {
			return nil, ErrTransient // it did not answer in time: says nothing about the account
		}
		return nil, err // a refused run (signed out, no plan): the entry is dropped at once
	}
	var v struct {
		Command struct {
			Data struct {
				Groups []agyGroup `json:"groups"`
			} `json:"data"`
		} `json:"command"`
	}
	if json.Unmarshal(out, &v) != nil {
		return nil, nil // not the answer it should be: shows nothing
	}
	var ws []Window
	for _, g := range v.Command.Data.Groups {
		buckets := append(append([]agyBucket{g.agyBucket}, g.Buckets...), g.Windows...)
		for _, b := range buckets {
			name := map[string]string{"5h": "5h", "weekly": "weekly"}[b.Window]
			if name == "" || b.RemainingFraction == nil {
				continue
			}
			resetsAt := ""
			if b.ResetTime != "" || *b.RemainingFraction < 1 {
				reset, err := time.Parse(time.RFC3339, b.ResetTime)
				if err != nil || !plausibleReset(reset, now) {
					continue
				}
				resetsAt = reset.UTC().Format(time.RFC3339)
			} // else: a bucket that is whole (nothing used) names no reset time, as agy 1.6.3 answers for the Claude and GPT models group; it is shown as unused, with no reset line
			w := Window{Window: name, UsedFraction: clamp01(1 - *b.RemainingFraction), ResetsAt: resetsAt}
			if l := g.label(); l != "" {
				w.Group = &l
			}
			ws = append(ws, w)
		}
	}
	if len(ws) == 0 {
		return nil, nil // no valid 5h/weekly bucket: no evidence of a subscription, hidden
	}
	return []Provider{{Provider: "agy", Source: "agy usage", AsOf: now.UTC().Format(time.RFC3339), Windows: ws}}, nil
}
