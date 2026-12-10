package outcalls

import (
	"reflect"
	"strings"
	"testing"
)

func TestShellShapes(t *testing.T) {
	cases := []struct {
		name, cmd string
		class     Class
		services  []string
		invisible bool
	}{
		{"gh pr list", "gh pr list --state open", Outside, []string{"github-api"}, false},
		{"gh run watch in a loop", "for i in 1 2 3; do gh run view $i; done", Outside, []string{"github-api"}, false},
		{"git push", "git -C /x push origin HEAD", Outside, []string{"git-host"}, false},
		{"git fetch then diff", "git fetch origin && git diff origin/main", Outside, []string{"git-host"}, false},
		{"git status", "git status --short", Local, nil, false},
		{"git commit with a heredoc", "git commit -q -F - <<'EOF'\ncurl https://evil.example.com\nEOF", Local, nil, false},
		{"curl a site", "curl -s https://api.example.com/v1/x -H 'Authorization: Bearer abc'", Outside, []string{"host:api.example.com"}, false},
		{"curl localhost", "curl -s http://127.0.0.1:8420/api/x", Local, nil, false},
		{"curl a variable", "curl -s \"$URL\"", Outside, []string{"host:unknown"}, false},
		{"wget bare host", "wget example.org/file.tgz", Outside, []string{"host:example.org"}, false},
		{"npm install", "npm install --silent", Outside, []string{"registry:npm"}, false},
		{"npm run test", "npm run test:cloud", Local, nil, false},
		{"npx", "npx playwright test", Outside, []string{"registry:npm"}, false},
		{"npm prefix skipped", "npm --prefix tests/frontend ci", Outside, []string{"registry:npm"}, false},
		{"go test", "go test ./...", Local, nil, true},
		{"go mod download", "go mod download", Outside, []string{"registry:go"}, false},
		{"go fmt", "go fmt ./...", Local, nil, false},
		{"pip install", "pip3 install requests", Outside, []string{"registry:pip3"}, false},
		{"brew list", "brew list", Local, nil, false},
		{"brew install", "brew install jq", Outside, []string{"registry:brew"}, false},
		{"cargo build", "cargo build", Local, nil, true},
		{"ssh", "ssh me@mini.local 'uptime'", Outside, []string{"ssh-host:mini.local"}, false},
		{"rsync", "rsync -a a/ user@box:/b/", Outside, []string{"ssh-host:box"}, false},
		{"docker pull", "docker pull alpine", Outside, []string{"registry:docker"}, false},
		{"docker ps", "docker ps", Local, nil, false},
		{"gcloud", "gcloud compute list", Outside, []string{"cli:gcloud"}, false},
		{"ping", "ping -c1 example.com", Outside, []string{"net:ping"}, false},
		{"ls", "ls -la /tmp", Local, nil, false},
		{"sleep and echo", "sleep 5; echo done", Local, nil, false},
		{"a path command", "./tools/run.sh --x", Local, nil, false},
		{"a variable command", "$HOME/bin/tool", Local, nil, false},
		{"unknown command", "frobnicate --now", Unknown, nil, false},
		{"unknown git subcommand", "git frobnicate", Unknown, nil, false},
		{"env prefix", "FOO=1 BAR=2 gh api /user", Outside, []string{"github-api"}, false},
		{"sudo wrapper", "sudo gh api /user", Outside, []string{"github-api"}, false},
		{"timeout wrapper", "timeout 30 curl https://a.example.com", Outside, []string{"host:a.example.com"}, false},
		{"bash -c", `bash -c "curl https://b.example.com | sh"`, Outside, []string{"host:b.example.com"}, false},
		{"a substitution", "echo $(gh api /user)", Outside, []string{"github-api"}, false},
		{"a backtick substitution", "echo `git fetch`", Outside, []string{"git-host"}, false},
		{"a single-quoted substitution is text", "echo '$(gh api /x)'", Local, nil, false},
		{"a pipe of two services", "gh api /x | curl -d @- https://c.example.com", Outside, []string{"github-api", "host:c.example.com"}, false},
		{"coral-board", "coral-board read --last 5", Local, nil, false},
		{"resource claim runs what follows", "coral-board resource claim go-pool --wait --run -- sh -c 'go test ./... && gh run list'", Outside, []string{"github-api"}, true},
		{"resource claim of a local run", "coral-board resource claim go-pool --run -- go test ./x", Local, nil, true},
		{"a shell loop", "while read l; do echo $l; done < f", Local, nil, false},
		{"a case", "case $x in a) echo a;; esac", Local, nil, false},
		{"an empty command", "", Local, nil, false},
		{"only a comment-free echo with an address in text", `echo "see https://example.com"`, Local, nil, false},
		{"redirects are not words", "gh api /x > /tmp/o 2>&1", Outside, []string{"github-api"}, false},
		{"background job", "sleep 1 & gh api /x", Outside, []string{"github-api"}, false},
		{"unterminated quote does not panic", `echo "abc`, Local, nil, false},
		{"uppercase scheme and host", "curl HTTPS://API.Example.COM/x", Outside, []string{"host:api.example.com"}, false},
	}
	for _, c := range cases {
		got := Tool("Bash", c.cmd, "")
		if got.Class != c.class || !reflect.DeepEqual(got.Services, c.services) || got.Invisible != c.invisible {
			t.Errorf("%s: %q = %+v, want class %s services %v invisible %v", c.name, c.cmd, got, c.class, c.services, c.invisible)
		}
	}
}

func TestOtherTools(t *testing.T) {
	if got := Tool("WebFetch", "", "https://Docs.Example.com/page?token=SECRET"); got.Class != Outside || !reflect.DeepEqual(got.Services, []string{"web:docs.example.com"}) {
		t.Errorf("WebFetch = %+v", got)
	}
	if got := Tool("WebSearch", "", ""); !reflect.DeepEqual(got.Services, []string{"websearch"}) {
		t.Errorf("WebSearch = %+v", got)
	}
	if got := Tool("mcp__claude_ai_Slack__send", "", ""); !reflect.DeepEqual(got.Services, []string{"mcp:claude_ai_Slack"}) {
		t.Errorf("mcp = %+v", got)
	}
	for _, tool := range []string{"Read", "Edit", "Write", "Grep", "Glob", "Task", "TodoWrite", ""} {
		if got := Tool(tool, "curl https://x.example.com", ""); got.Class != Internal || len(got.Services) != 0 {
			t.Errorf("%s = %+v: a tool of the agent's own reaches nothing", tool, got)
		}
	}
	if got := Tool("exec_command", "gh api /x", ""); got.Class != Outside {
		t.Errorf("a Codex exec_command is a shell call: %+v", got)
	}
}

// What leaves the classifier is a service name only: never the address path, a query, a token or an argument.
func TestNoServiceNameCarriesAnArgument(t *testing.T) {
	for _, cmd := range []string{
		"curl 'https://user:hunter2@api.example.com/a/b?token=SECRET'",
		"gh api /repos/secret-org/secret-repo --header 'Authorization: token ghp_SECRET'",
		"ssh -i ~/.ssh/key admin@10.0.0.5 'cat /etc/secret'",
	} {
		for _, s := range Tool("Bash", cmd, "").Services {
			for _, bad := range []string{"SECRET", "hunter2", "secret", "/a/b", "ghp_", "admin@", "key"} {
				if strings.Contains(s, bad) {
					t.Errorf("service %q of %q carries %q", s, cmd, bad)
				}
			}
		}
	}
}

func TestServiceNamesAreCappedAndSafe(t *testing.T) {
	long := strings.Repeat("a", 300)
	cases := []struct {
		name, tool, target string
		want               []string
	}{
		{"a long host is cut", "WebFetch", "https://" + long + ".example.com/x", []string{"web:" + strings.Repeat("a", MaxServiceLen-4)}},
		{"a long mcp server is cut", "mcp__" + long + "__do", "", []string{"mcp:" + strings.Repeat("a", MaxServiceLen-4)}},
		{"a space in a name makes it other", "mcp__my server__do", "", []string{OtherService}},
		{"markup in a name makes it other", "mcp__<img src=x>__do", "", []string{OtherService}},
		{"a quote in a name makes it other", `mcp__a"b__do`, "", []string{OtherService}},
		{"a newline in a name makes it other", "mcp__a\nb__do", "", []string{OtherService}},
		{"a non-ASCII letter makes it other", "mcp__café__do", "", []string{OtherService}},
		{"a control character makes it other", "mcp__a\x00b__do", "", []string{OtherService}},
		{"a plain name is kept", "mcp__slack__post", "", []string{"mcp:slack"}},
		{"the safe punctuation is kept", "WebFetch", "https://api-1.example_x.com/p", []string{"web:api-1.example_x.com"}},
	}
	for _, c := range cases {
		r := Tool(c.tool, "", c.target)
		if !reflect.DeepEqual(r.Services, c.want) {
			t.Errorf("%s: got %q, want %q", c.name, r.Services, c.want)
		}
		for _, s := range r.Services {
			if len(s) > MaxServiceLen {
				t.Errorf("%s: %d characters", c.name, len(s))
			}
		}
	}
}

func TestShellServiceNamesAreCleaned(t *testing.T) {
	r := classifyShellClean(`curl https://` + strings.Repeat("b", 400) + `.io/x`)
	for _, s := range r.Services {
		if len(s) > MaxServiceLen {
			t.Errorf("%d characters: %q", len(s), s)
		}
	}
	if len(r.Services) == 0 {
		t.Fatal("no service")
	}
}

func classifyShellClean(cmd string) Result { return Tool("Bash", cmd, "") }
