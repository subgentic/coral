// Package outcalls classifies an agent's tool calls by the outside service they reach (task #25490, from the design note of task #25454).
//
// It reads nothing itself: the caller hands it a tool name and, for a shell call, the command (or, for a web fetch, the address). The answer is only a SERVICE NAME ("github-api", "registry:npm", "host:example.com"):
// the command, its arguments and any address are never kept, so nothing here can leak a path, a token or a body. A call that does not leave the computer answers no service.
//
// The rules are a list, not a guess: a command that is not on a list is "unknown" (counted apart, never as outside), and a command that may reach out inside a program it starts (go build fetching modules, an
// interpreter running inline code) is "invisible": the number is a lower bound and the page says so.
package outcalls

import (
	"path"
	"regexp"
	"sort"
	"strings"
)

// Class is what a call turned out to be.
type Class string

const (
	Outside  Class = "outside"  // at least one service named
	Local    Class = "local"    // stays on this computer
	Unknown  Class = "unknown"  // a command the rules do not know
	Internal Class = "internal" // a tool of the agent's own (Read, Edit, ...)
)

// Result is the classification of one tool call.
type Result struct {
	Class     Class
	Services  []string // sorted, unique; set when Class is Outside
	Invisible bool     // the call may reach out in a way the log does not show (a build that fetches modules)
}

// Tool classifies one tool call. tool is the agent's tool name; command is the shell command for a shell tool; target is the address of a web fetch.
func Tool(tool, command, target string) Result {
	r := tool1(tool, command, target)
	r.Services = cleanServices(r.Services)
	return r
}

// MaxServiceLen is the longest service name kept; a name comes from an agent's log, which anything can write to.
const MaxServiceLen = 100

// OtherService is what a name with a character outside the safe set (ASCII letters and digits and . - _ : /), or no name at all, becomes.
const OtherService = "other"

// cleanServices caps each name at MaxServiceLen and replaces one with an unsafe character by OtherService; the result is sorted and unique.
func cleanServices(in []string) []string {
	if len(in) == 0 {
		return in
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, s := range in {
		s = cleanService(s)
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	sort.Strings(out)
	return out
}

func cleanService(s string) string {
	if s == "" {
		return OtherService
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '-' || c == '_' || c == ':' || c == '/') {
			return OtherService
		}
	}
	if len(s) > MaxServiceLen {
		s = s[:MaxServiceLen]
	}
	return s
}

func tool1(tool, command, target string) Result {
	switch {
	case tool == "Bash" || tool == "exec_command" || tool == "shell":
		return classifyShell(command)
	case tool == "WebFetch":
		return Result{Class: Outside, Services: []string{"web:" + hostOf(target)}}
	case tool == "WebSearch":
		return Result{Class: Outside, Services: []string{"websearch"}}
	case strings.HasPrefix(tool, "mcp__"):
		parts := strings.Split(tool, "__")
		srv := tool
		if len(parts) > 2 {
			srv = parts[1]
		}
		return Result{Class: Outside, Services: []string{"mcp:" + srv}}
	}
	return Result{Class: Internal}
}

type kind int

const (
	kOutside kind = iota
	kLocal
	kUnknown
	kInvisible
)

type item struct {
	k kind
	v string
}

func classifyShell(cmd string) Result {
	set := map[string]bool{}
	var unknown, invisible bool
	for _, it := range classifyCmd(cmd, 0) {
		switch it.k {
		case kOutside:
			set[it.v] = true
		case kUnknown:
			unknown = true
		case kInvisible:
			invisible = true
		}
	}
	if len(set) > 0 {
		var s []string
		for v := range set {
			s = append(s, v)
		}
		sort.Strings(s)
		return Result{Class: Outside, Services: s, Invisible: invisible}
	}
	if unknown {
		return Result{Class: Unknown, Invisible: invisible}
	}
	return Result{Class: Local, Invisible: invisible}
}

var (
	localHosts = map[string]bool{"localhost": true, "127.0.0.1": true, "0.0.0.0": true, "::1": true, "[::1]": true}
	envAssign  = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*=`)
	httpURL    = regexp.MustCompile(`^(?i:https?|ftp)://`)
	bareHost   = regexp.MustCompile(`^[A-Za-z0-9.-]+\.[a-z]{2,}(:\d+)?(/|$)`)
	localBare  = regexp.MustCompile(`^(localhost|127\.|0\.0\.0\.0|\[::1\])`)
	hostRe     = regexp.MustCompile(`(?i)^(?:[a-z][a-z0-9+.-]*://)?(?:[^/@]*@)?([^/:?#]+|\[[^\]]+\])`)
	sshHostRe  = regexp.MustCompile(`^(?:[^@\s]+@)?([A-Za-z0-9._-]+)(?::|$)`)
	heredocRe  = regexp.MustCompile(`<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)['"]?`)
	forInRe    = regexp.MustCompile(`^\w+\s+in\b`)
	caseArmRe  = regexp.MustCompile(`^[^\s]+\)$`)
	redirRe    = regexp.MustCompile(`^(\d*[<>]+&?\d*|\d*>>?.*)$`)
)

var localCmds = set(`ls cat grep egrep fgrep rg sed awk head tail wc sort uniq tr cut echo printf cd pwd mkdir rm rmdir mv cp touch chmod ln find xargs tee
test [ [[ true false exit return export unset set source . read wait kill sleep date env which type command basename dirname realpath readlink stat file
diff cmp comm paste column jq yq python python3 node go make cargo gofmt goimports shasum md5 md5sum sha256sum base64 xxd od hexdump open tmux ps pgrep lsof
df du uname whoami id hostname tar gzip gunzip zip unzip stty clear less more bash sh zsh nohup time timeout git-lfs sqlite3 plutil defaults say osascript
mktemp tput fold nl rev seq expr bc printenv pbcopy pbpaste screencapture sips ffmpeg ffprobe convert magick codesign xcrun otool lipo install ar nm
ssh-keygen openssl uptime perl ruby pkill killall cb coral coral-board coral-agent coral-hook mock-agent launch-coral sudo`)

var gitLocal = set(`range-diff merge-tree cherry revert status diff log show add commit branch checkout switch restore reset rebase merge stash worktree rev-parse rev-list config remote
tag cherry-pick apply am format-patch blame bisect clean mv rm ls-files ls-tree cat-file describe grep shortlog reflog symbolic-ref update-ref
for-each-ref merge-base name-rev check-ignore init gc fsck count-objects submodule notes archive bundle`)

var gitNet = set(`push fetch pull clone ls-remote`)
var npmLike = set(`npm npx pnpm yarn bun`)
var npmOutside = set(`install i ci add update up upgrade publish view info search outdated audit init create dlx x login whoami ping dist-tag deprecate`)
var wrappers = set(`sudo time nohup env command exec builtin nice caffeinate stdbuf xargs`)
var cloudCLIs = set(`gcloud aws az kubectl terraform vercel netlify fly flyctl heroku wrangler firebase supabase stripe sentry-cli doctl gsutil bq`)
var netTools = set(`ping nslookup dig host traceroute nc ncat telnet nmap whois mtr`)
var pkgMgrs = set(`pip pip3 pipx uv poetry conda gem bundle cargo brew apt apt-get yum dnf port choco winget scoop rustup`)
var pkgOutside = set(`install update upgrade add fetch search info download tap outdated publish sync pull bundle run`)
var pkgLocal = set(`list --version -v version uninstall remove config env cleanup show deps services autoremove`)

// leadingKeyword words begin a command that follows them on the same line ("do gh run view"): the command is classified, not the keyword.
var leadingKeyword = set(`then else do`)
var keywords = set(`done fi esac } ) break continue : ;; then else do return`)

func set(words string) map[string]bool {
	m := map[string]bool{}
	for _, w := range strings.Fields(words) {
		m[w] = true
	}
	return m
}

func hostOf(u string) string {
	m := hostRe.FindStringSubmatch(u)
	if m == nil {
		return "?"
	}
	return strings.ToLower(m[1])
}

// stripHeredocs removes the bodies of here-documents: they are text for a command, not commands.
func stripHeredocs(cmd string) string {
	lines := strings.Split(cmd, "\n")
	var out []string
	for i := 0; i < len(lines); i++ {
		out = append(out, lines[i])
		if m := heredocRe.FindStringSubmatch(lines[i]); m != nil {
			tag := m[2]
			i++
			for i < len(lines) && strings.TrimSpace(lines[i]) != tag {
				i++
			}
		}
	}
	return strings.Join(out, "\n")
}

// splitSegments splits a command into simple commands at ; newline && || | and a background &, with quotes respected.
func splitSegments(s string) []string {
	var segs []string
	var cur []byte
	var q byte
	esc := false
	flush := func() {
		if t := strings.TrimSpace(string(cur)); t != "" {
			segs = append(segs, t)
		}
		cur = cur[:0]
	}
	for j := 0; j < len(s); j++ {
		c := s[j]
		switch {
		case esc:
			cur = append(cur, c)
			esc = false
		case c == '\\' && q != '\'':
			cur = append(cur, c)
			esc = true
		case q != 0:
			cur = append(cur, c)
			if c == q {
				q = 0
			}
		case c == '\'' || c == '"':
			cur = append(cur, c)
			q = c
		case c == ';' || c == '\n':
			flush()
		case c == '&' && j+1 < len(s) && s[j+1] == '&':
			flush()
			j++
		case c == '|':
			flush()
			if j+1 < len(s) && s[j+1] == '|' {
				j++
			}
		case c == '&':
			if (j > 0 && s[j-1] == '>') || (j+1 < len(s) && s[j+1] == '>') {
				cur = append(cur, c)
			} else {
				flush()
			}
		default:
			cur = append(cur, c)
		}
	}
	flush()
	return segs
}

// shlex is a POSIX word split: quotes group, a backslash escapes, an unterminated quote falls back to whitespace splitting.
func shlex(s string) []string {
	var out []string
	var cur []byte
	in := false
	var q byte
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case q == '\'':
			if c == '\'' {
				q = 0
			} else {
				cur = append(cur, c)
			}
		case q == '"':
			switch {
			case c == '"':
				q = 0
			case c == '\\' && i+1 < len(s) && strings.IndexByte("\"\\$`", s[i+1]) >= 0:
				i++
				cur = append(cur, s[i])
			default:
				cur = append(cur, c)
			}
		case c == '\\' && i+1 < len(s):
			i++
			cur = append(cur, s[i])
			in = true
		case c == '\'' || c == '"':
			q = c
			in = true
		case c == ' ' || c == '\t' || c == '\n':
			if in {
				out = append(out, string(cur))
				cur, in = cur[:0], false
			}
		default:
			cur = append(cur, c)
			in = true
		}
	}
	if q != 0 {
		return strings.Fields(s)
	}
	if in {
		out = append(out, string(cur))
	}
	return out
}

func toks(seg string) []string {
	var t []string
	for _, x := range shlex(seg) {
		if redirRe.MatchString(x) && x != "<" {
			continue
		}
		t = append(t, x)
	}
	return t
}

func quoteAll(a []string) string {
	var b strings.Builder
	for i, x := range a {
		if i > 0 {
			b.WriteByte(' ')
		}
		b.WriteString("'" + strings.ReplaceAll(x, "'", `'\''`) + "'")
	}
	return b.String()
}

func classifySeg(seg string, depth int) []item {
	t := toks(seg)
	for len(t) > 0 && (envAssign.MatchString(t[0]) || wrappers[t[0]]) {
		w := t[0]
		t = t[1:]
		if w == "env" {
			for len(t) > 0 && envAssign.MatchString(t[0]) {
				t = t[1:]
			}
		}
	}
	for len(t) > 0 {
		switch t[0] {
		case "(", "{", "!", "then", "do", "else", "if", "while", "until", "for", "elif":
			t = t[1:]
			continue
		}
		break
	}
	if len(t) > 0 {
		t[0] = strings.TrimLeft(t[0], "({")
	}
	if len(t) == 0 {
		return []item{{kLocal, "empty"}}
	}
	c := path.Base(t[0])
	a := t[1:]
	switch c {
	case "timeout":
		if len(a) > 1 {
			return classifySeg(quoteAll(a[1:]), depth+1)
		}
		return []item{{kLocal, "timeout"}}
	case "sh", "bash", "zsh":
		if depth < 4 {
			for k, x := range a {
				switch x {
				case "-c", "-lc", "-ic", "-cl", "-ec", "-xc":
					if k+1 < len(a) {
						return classifyCmd(a[k+1], depth+1)
					}
				}
			}
			if len(a) > 0 && !strings.HasPrefix(a[0], "-") {
				return []item{{kLocal, "script"}}
			}
		}
	case "coral-board", "coral-agent":
		// a resource claim runs the command after "--": that command is the agent's call
		if c == "coral-board" && len(a) >= 2 && a[0] == "resource" && a[1] == "claim" && depth < 4 {
			for i, x := range a {
				if x == "--" {
					if inner := a[i+1:]; len(inner) > 0 {
						return classifyCmd(quoteAll(inner), depth+1)
					}
				}
			}
		}
		return []item{{kLocal, c}}
	case "gh":
		if len(a) > 0 {
			return []item{{kOutside, "github-api"}}
		}
		return []item{{kLocal, "gh"}}
	case "git":
		k := 0
		for k < len(a) && strings.HasPrefix(a[k], "-") {
			if a[k] == "-C" || a[k] == "-c" {
				k += 2
			} else {
				k++
			}
		}
		sub := ""
		if k < len(a) {
			sub = a[k]
		}
		switch {
		case gitNet[sub]:
			return []item{{kOutside, "git-host"}}
		case gitLocal[sub] || sub == "":
			return []item{{kLocal, "git"}}
		}
		return []item{{kUnknown, "git"}}
	case "curl", "wget", "http", "https", "xh":
		var urls []string
		for _, x := range a {
			if httpURL.MatchString(x) {
				urls = append(urls, x)
			}
		}
		if len(urls) == 0 {
			for _, x := range a {
				if bareHost.MatchString(x) || localBare.MatchString(x) {
					urls = append(urls, x)
				}
			}
		}
		if len(urls) == 0 {
			if c == "curl" || c == "wget" {
				return []item{{kOutside, "host:unknown"}} // the address is in a variable
			}
			return []item{{kUnknown, c}}
		}
		var out []item
		for _, u := range urls {
			h := hostOf(u)
			if localHosts[h] || strings.HasPrefix(h, "127.") {
				out = append(out, item{kLocal, "curl-local"})
			} else {
				out = append(out, item{kOutside, "host:" + h})
			}
		}
		return out
	}
	if npmLike[c] {
		for i := 0; i < len(a); i++ {
			if a[i] == "--prefix" && i+1 < len(a) {
				a = append(append([]string{}, a[:i]...), a[i+2:]...)
				i--
			}
		}
		sub := ""
		for _, x := range a {
			if !strings.HasPrefix(x, "-") {
				sub = x
				break
			}
		}
		if c == "npx" || npmOutside[sub] {
			return []item{{kOutside, "registry:npm"}}
		}
		return []item{{kLocal, c}}
	}
	if c == "go" {
		sub := ""
		if len(a) > 0 {
			sub = a[0]
		}
		has := func(w string) bool {
			for _, x := range a {
				if x == w {
					return true
				}
			}
			return false
		}
		switch {
		case sub == "get" || sub == "install",
			sub == "mod" && len(a) > 1 && (a[1] == "download" || a[1] == "tidy" || a[1] == "vendor" || a[1] == "verify"),
			sub == "list" && has("-m") && (has("-u") || has("all")):
			return []item{{kOutside, "registry:go"}}
		case sub == "build" || sub == "test" || sub == "run" || sub == "vet":
			return []item{{kInvisible, "go"}} // may fetch modules
		case set("fmt env version generate clean tool work list doc mod")[sub]:
			return []item{{kLocal, "go"}}
		}
		return []item{{kUnknown, "go"}}
	}
	if pkgMgrs[c] {
		sub := ""
		if len(a) > 0 {
			sub = a[0]
		}
		switch {
		case c == "cargo" && set("build test run check fmt clippy clean")[sub]:
			return []item{{kInvisible, "cargo"}}
		case pkgLocal[sub]:
			return []item{{kLocal, c}}
		case pkgOutside[sub]:
			return []item{{kOutside, "registry:" + c}}
		}
		return []item{{kUnknown, c}}
	}
	switch c {
	case "ssh", "scp", "rsync", "sftp", "mosh":
		for _, x := range a {
			if strings.HasPrefix(x, "-") {
				continue
			}
			if m := sshHostRe.FindStringSubmatch(x); m != nil && (strings.Contains(x, "@") || strings.Contains(x, ":") || c == "ssh") {
				return []item{{kOutside, "ssh-host:" + strings.ToLower(m[1])}}
			}
		}
		return []item{{kOutside, "ssh-host:unknown"}}
	case "docker", "podman":
		sub := ""
		if len(a) > 0 {
			sub = a[0]
		}
		if set("pull push login build compose run search")[sub] {
			return []item{{kOutside, "registry:docker"}}
		}
		return []item{{kLocal, c}}
	}
	switch {
	case cloudCLIs[c]:
		return []item{{kOutside, "cli:" + c}}
	case netTools[c]:
		return []item{{kOutside, "net:" + c}}
	case localCmds[c] || strings.HasPrefix(t[0], "./") || strings.HasPrefix(t[0], "/") || strings.HasPrefix(t[0], "~") || strings.HasPrefix(t[0], "$"):
		return []item{{kLocal, c}}
	case strings.Contains(c, "="):
		return []item{{kLocal, "assign"}}
	}
	return []item{{kUnknown, c}}
}

// extractSubst replaces $(...) and `...` outside single quotes with X and returns the inner commands.
func extractSubst(cmd string) (string, []string) {
	var inner []string
	var out []byte
	var q byte
	n := len(cmd)
	for i := 0; i < n; {
		c := cmd[i]
		switch {
		case c == '\\' && q != '\'' && i+1 < n:
			out = append(out, cmd[i:i+2]...)
			i += 2
		case q == '\'':
			out = append(out, c)
			if c == '\'' {
				q = 0
			}
			i++
		case c == '\'' && q == 0:
			q = '\''
			out = append(out, c)
			i++
		case c == '"':
			if q == '"' {
				q = 0
			} else {
				q = '"'
			}
			out = append(out, c)
			i++
		case strings.HasPrefix(cmd[i:], "$(") && !strings.HasPrefix(cmd[i:], "$(("):
			d, j := 1, i+2
			for j < n && d > 0 {
				switch cmd[j] {
				case '(':
					d++
				case ')':
					d--
				}
				j++
			}
			end := j - 1
			if end < i+2 {
				end = i + 2
			}
			inner = append(inner, cmd[i+2:end])
			out = append(out, 'X')
			i = j
		case c == '`':
			j := strings.IndexByte(cmd[i+1:], '`')
			if j < 0 {
				out = append(out, c)
				i++
				continue
			}
			inner = append(inner, cmd[i+1:i+1+j])
			out = append(out, 'X')
			i += j + 2
		default:
			out = append(out, c)
			i++
		}
	}
	return string(out), inner
}

func classifyCmd(cmd string, depth int) []item {
	var res []item
	cmd = stripHeredocs(cmd)
	if depth < 6 && (strings.Contains(cmd, "$(") || strings.Contains(cmd, "`")) {
		var inner []string
		cmd, inner = extractSubst(cmd)
		for _, x := range inner {
			res = append(res, classifyCmd(x, depth+1)...)
		}
	}
	for _, s := range splitSegments(cmd) {
		f := strings.Fields(s)
		w := ""
		if len(f) > 0 {
			w = f[0]
		}
		switch {
		case (keywords[w] && (len(f) == 1 || !leadingKeyword[w])) || strings.HasSuffix(w, "()"),
			(w == "for" || w == "case" || w == "select" || w == "function") && strings.Contains(s+" ", " in"),
			forInRe.MatchString(s), caseArmRe.MatchString(s), strings.HasSuffix(s, ";;"):
			res = append(res, item{kLocal, "shell-syntax"})
			continue
		}
		res = append(res, classifySeg(s, depth)...)
	}
	return res
}
