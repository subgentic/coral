// Package codexplugins reads installed Codex plugin identities. It never trusts
// a manifest's author/display name, writes Codex config, or executes a plugin.
package codexplugins

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/pelletier/go-toml/v2"
	"github.com/subgentic/coral/internal/safefs"
)

type Plugin struct {
	ID          string `json:"id"`
	PublisherID string `json:"publisher_id"`
	Publisher   string `json:"publisher"`
	Source      string `json:"source"`
	Root        string `json:"-"`
	Home        string `json:"-"`
	Relative    string `json:"-"`
	Hooks       []Hook `json:"-"`
}

type Hook struct{ Key, Hash string }

var component = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*$`)
var hookPath = regexp.MustCompile(`^[A-Za-z0-9_./-]+$`)
var ownerName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}$`)
var snake = regexp.MustCompile(`([a-z0-9])([A-Z])`)

// GitHubSource accepts only explicit GitHub repository origins, with no user
// credentials, query, fragment, port or encoded path. The returned publisher
// key binds a grant to the GitHub owner, never the mutable marketplace name.
func GitHubSource(raw string) (source, publisher, label string) {
	if strings.HasPrefix(raw, "git@github.com:") {
		raw = "https://github.com/" + strings.TrimPrefix(raw, "git@github.com:")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != "github.com" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.RawPath != "" {
		return
	}
	parts := strings.Split(strings.TrimSuffix(strings.TrimSuffix(u.Path, "/"), ".git"), "/")
	if len(parts) != 3 || parts[0] != "" || !ownerName.MatchString(parts[1]) || !component.MatchString(parts[2]) || strings.Contains(parts[2], "..") {
		return
	}
	return "https://github.com/" + strings.ToLower(parts[1]+"/"+parts[2]), "github.com/" + strings.ToLower(parts[1]), parts[1]
}

// Discover is intentionally limited to enabled Git marketplaces whose installed
// checkout origin agrees with the user's configured source. Unsupported sources
// stay subject to Codex's normal hook review. configPath is the person's Codex
// config, supplied by the server, never a request or project setting.
func Discover(configPath string) []Plugin {
	root, err := safefs.OpenRoot(filepath.Dir(configPath))
	if err != nil {
		return nil
	}
	defer root.Close()
	b, err := root.ReadFile(filepath.Base(configPath), 4<<20)
	if err != nil {
		return nil
	}
	var cfg struct {
		Plugins map[string]struct {
			Enabled bool `toml:"enabled"`
		} `toml:"plugins"`
		Marketplaces map[string]struct {
			Type   string `toml:"source_type"`
			Source string `toml:"source"`
		} `toml:"marketplaces"`
	}
	if toml.Unmarshal(b, &cfg) != nil || len(cfg.Plugins) > 128 {
		return nil
	}
	var out []Plugin
	for id, enabled := range cfg.Plugins {
		if !enabled.Enabled {
			continue
		}
		parts := strings.Split(id, "@")
		if len(parts) != 2 || !safeComponent(parts[0]) || !safeComponent(parts[1]) {
			continue
		}
		m := cfg.Marketplaces[parts[1]]
		if m.Type != "git" {
			continue
		}
		source, publisher, label := GitHubSource(m.Source)
		if source == "" {
			continue
		}
		base := filepath.Join("plugins", "cache", parts[1], parts[0])
		// Listing is rooted too: no repository-controlled path or symlink can
		// turn this into an inventory of a different folder.
		versions, err := rootEntries(root.Dir(), base)
		if err != nil {
			continue
		}
		sort.Slice(versions, func(i, j int) bool { return versionLess(versions[i], versions[j]) })
		if len(versions) == 0 {
			continue
		}
		p, ok := readPlugin(root, filepath.Join(base, versions[len(versions)-1]), id, parts[0], source)
		if !ok {
			continue
		}
		p.PublisherID, p.Publisher, p.Source = publisher, label, source
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func safeComponent(s string) bool {
	return component.MatchString(s) && !strings.Contains(s, "..") && safefs.CheckName(s) == nil
}

func versionLess(a, b string) bool {
	x, y := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < len(x) && i < len(y); i++ {
		n, e := strconv.Atoi(x[i])
		m, f := strconv.Atoi(y[i])
		if e == nil && f == nil && n != m {
			return n < m
		}
		if (e != nil || f != nil) && x[i] != y[i] {
			return x[i] < y[i]
		}
	}
	return len(x) < len(y)
}

func readPlugin(r *safefs.Root, relative, id, name, source string) (Plugin, bool) {
	origin, err := r.ReadFile(filepath.Join(relative, ".git/config"), 64<<10)
	if err != nil || gitOrigin(string(origin)) != source {
		return Plugin{}, false
	}
	b, err := r.ReadFile(filepath.Join(relative, ".codex-plugin/plugin.json"), 1<<20)
	if err != nil {
		return Plugin{}, false
	}
	var manifest struct {
		Name  string `json:"name"`
		Hooks string `json:"hooks"`
	}
	if json.Unmarshal(b, &manifest) != nil || manifest.Name != name || !strings.HasPrefix(manifest.Hooks, "./") {
		return Plugin{}, false
	}
	hookFile := strings.TrimPrefix(manifest.Hooks, "./")
	if !filepath.IsLocal(hookFile) || !hookPath.MatchString(hookFile) || filepath.ToSlash(filepath.Clean(hookFile)) != hookFile {
		return Plugin{}, false
	}
	b, err = r.ReadFile(filepath.Join(relative, filepath.FromSlash(hookFile)), 1<<20)
	if err != nil {
		return Plugin{}, false
	}
	var doc struct {
		Hooks map[string][]map[string]any `json:"hooks"`
	}
	if json.Unmarshal(b, &doc) != nil {
		return Plugin{}, false
	}
	p := Plugin{ID: id, Root: filepath.Join(r.Dir(), relative), Home: r.Dir(), Relative: relative}
	for event, groups := range doc.Hooks {
		for gi, g := range groups {
			hs, ok := g["hooks"].([]any)
			if !ok {
				return Plugin{}, false
			}
			for hi, h := range hs {
				handler, ok := h.(map[string]any)
				if !ok {
					return Plugin{}, false
				}
				hash, ok := IdentityHash(event, g, handler)
				if !ok {
					return Plugin{}, false
				}
				p.Hooks = append(p.Hooks, Hook{fmt.Sprintf("%s:%s:%s:%d:%d", id, hookFile, eventLabel(event), gi, hi), hash})
			}
		}
	}
	sort.Slice(p.Hooks, func(i, j int) bool { return p.Hooks[i].Key < p.Hooks[j].Key })
	return p, len(p.Hooks) > 0
}

func gitOrigin(config string) string {
	in := false
	found := ""
	for _, line := range strings.Split(config, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			in = line == `[remote "origin"]`
			continue
		}
		if in {
			k, v, ok := strings.Cut(line, "=")
			if ok && strings.TrimSpace(k) == "url" {
				s, _, _ := GitHubSource(strings.TrimSpace(v))
				if found != "" || s == "" {
					return ""
				}
				found = s
			}
		}
	}
	return found
}

func eventLabel(s string) string { return strings.ToLower(snake.ReplaceAllString(s, "${1}_${2}")) }

// IdentityHash is Codex's normalized declaration identity, without expanding
// ${PLUGIN_ROOT}. Unknown fields/types fail closed instead of trusting a hash
// whose meaning may have changed in a future CLI.
func IdentityHash(event string, group, handler map[string]any) (string, bool) {
	known := map[string]bool{"SessionStart": true, "UserPromptSubmit": true, "PreToolUse": true, "PostToolUse": true, "PermissionRequest": true, "Stop": true, "Notification": true, "SessionEnd": true, "PreCompact": true, "PostCompact": true, "SubagentStart": true, "SubagentStop": true, "Interrupt": true}
	if !known[event] {
		return "", false
	}
	for k := range group {
		if k != "matcher" && k != "hooks" {
			return "", false
		}
	}
	h := map[string]any{"type": "command", "async": false, "timeout": float64(600)}
	for k, v := range handler {
		switch k {
		case "type", "command", "async", "timeout":
			h[k] = v
		default:
			return "", false
		}
	}
	if h["type"] != "command" {
		return "", false
	}
	if cmd, ok := h["command"].(string); !ok || strings.TrimSpace(cmd) == "" {
		return "", false
	}
	if _, ok := h["async"].(bool); !ok {
		return "", false
	}
	if timeout, ok := h["timeout"].(float64); !ok || timeout < 1 || timeout > 3600 || timeout != float64(int(timeout)) {
		return "", false
	}
	id := map[string]any{"event_name": eventLabel(event), "hooks": []any{h}}
	if m, ok := group["matcher"]; ok {
		if _, ok := m.(string); !ok {
			return "", false
		}
		id["matcher"] = m
	}
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if enc.Encode(id) != nil {
		return "", false
	}
	sum := sha256.Sum256(bytes.TrimSuffix(b.Bytes(), []byte("\n")))
	return "sha256:" + hex.EncodeToString(sum[:]), true
}
