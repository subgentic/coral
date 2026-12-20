//go:build unix

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func gitAt(t *testing.T, dir string) func(args ...string) (string, bool) {
	return func(args ...string) (string, bool) {
		out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.email=a@b", "-c", "user.name=a"}, args...)...).Output()
		return string(out), err == nil
	}
}

// repoWithOrigin makes a bare origin and a clone with one pushed commit; it returns the clone's git and the pushed sha.
func repoWithOrigin(t *testing.T) (func(args ...string) (string, bool), string) {
	t.Helper()
	root := t.TempDir()
	origin, work := filepath.Join(root, "origin.git"), filepath.Join(root, "work")
	for _, c := range [][]string{{"init", "-q", "--bare", origin}, {"init", "-q", "-b", "main", work}} {
		if out, err := exec.Command("git", c...).CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", c, out)
		}
	}
	g := gitAt(t, work)
	os.WriteFile(filepath.Join(work, "a"), []byte("1"), 0o644)
	for _, c := range [][]string{{"remote", "add", "origin", origin}, {"add", "a"}, {"commit", "-q", "-m", "one"}, {"push", "-q", "origin", "main"}, {"fetch", "-q", "origin"}} {
		if _, ok := g(c...); !ok {
			t.Fatalf("git %v failed", c)
		}
	}
	sha, _ := g("rev-parse", "HEAD")
	return g, strings.TrimSpace(sha)
}

func commitLocal(t *testing.T, g func(args ...string) (string, bool), dir, name string) string {
	t.Helper()
	g("checkout", "-q", "-b", name)
	if _, ok := g("commit", "-q", "--allow-empty", "-m", name); !ok {
		t.Fatal("commit failed")
	}
	sha, _ := g("rev-parse", "HEAD")
	return strings.TrimSpace(sha)
}

func TestPushedHeadPassesForAPushedHeadAndItsOwnCommit(t *testing.T) {
	g, sha := repoWithOrigin(t)
	if p := pushedHeadProblems(sha, "go test ok; head "+sha[:10]+" tested", g); len(p) != 0 {
		t.Fatalf("a pushed head that the note cites must pass: %v", p)
	}
}

func TestPushedHeadRefusesAnUnpushedHead(t *testing.T) {
	g, _ := repoWithOrigin(t)
	local := commitLocal(t, g, "", "unpushed")
	p := pushedHeadProblems(local, "note", g)
	if len(p) != 1 || !strings.Contains(p[0], "not pushed to origin") {
		t.Fatalf("an unpushed head must be refused: %v", p)
	}
}

func TestPushedHeadRefusesANoteCitingAnotherHead(t *testing.T) {
	g, pushed := repoWithOrigin(t)
	other := commitLocal(t, g, "", "other") // not an ancestor of the submitted head
	g("checkout", "-q", "main")
	g("checkout", "-q", "-b", "sub")
	g("commit", "-q", "--allow-empty", "-m", "sub")
	g("push", "-q", "origin", "sub")
	head, _ := g("rev-parse", "HEAD")
	head = strings.TrimSpace(head)
	p := pushedHeadProblems(head, "tested on "+other[:10]+" ok", g)
	if len(p) != 1 || !strings.Contains(p[0], other[:10]) || !strings.Contains(p[0], "another head") {
		t.Fatalf("a note citing a commit outside the head's history must be refused: %v", p)
	}
	if p := pushedHeadProblems(head, "base was "+pushed[:10], g); len(p) != 0 {
		t.Fatalf("citing an ancestor is fine: %v", p)
	}
	if p := pushedHeadProblems(head, "see 1234567 and abcdef0123", g); len(p) != 0 {
		t.Fatalf("ids that are no commit here are ignored: %v", p)
	}
}

func TestPushedHeadRefusesAHeadThatIsNotACommitHere(t *testing.T) {
	g, _ := repoWithOrigin(t)
	if p := pushedHeadProblems("0123456789abcdef0123456789abcdef01234567", "note", g); len(p) != 1 || !strings.Contains(p[0], "not a commit in this worktree") {
		t.Fatalf("an unknown head must be refused: %v", p)
	}
}
