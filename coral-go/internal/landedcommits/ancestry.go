package landedcommits

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/gitutil"
)

// The Merges view's two questions about one approved commit (#24502): did it reach the branch (ancestry), and which release tag first contains it. Both are read-only git calls through gitutil.Command, bounded
// by the caller's context, and answered from a cache so a long history is not walked again at each reload. An answer that cannot be had is an error the caller shows as "unknown", never as "no".

// Landed states.
const (
	Yes     = "yes"
	No      = "no"
	Unknown = "unknown"
)

// AncestryTTL is how long a "no" (the branch may move) and ReleaseTTL how long "in no release yet" is reused; a "yes" and a found release never change.
const (
	AncestryTTL = 20 * time.Second
	ReleaseTTL  = 30 * time.Second
	failTTL     = 5 * time.Second
	maxEntries  = 4096
)

var (
	shaRe     = regexp.MustCompile(`^[0-9a-fA-F]{7,64}$`)
	releaseRe = regexp.MustCompile(`^v(\d+)\.(\d+)\.(\d+)$`) // a production release tag; -dev and -rc tags are prereleases
)

// ErrNoCommit: the commit is not in this repository (not fetched, or not a commit).
var ErrNoCommit = errors.New("the commit is not in this repository (it may not be fetched here yet)")

type ancEntry struct {
	at      time.Time
	state   string
	version string
	err     error
}

// Ancestry answers landed and release questions with a cache. The zero value is ready; now is the clock (nil: time.Now).
type Ancestry struct {
	mu  sync.Mutex
	now func() time.Time
	anc map[string]ancEntry
	rel map[string]ancEntry
}

func (a *Ancestry) clock() time.Time {
	if a.now != nil {
		return a.now()
	}
	return time.Now()
}

func (a *Ancestry) get(m map[string]ancEntry, key string, ttl time.Duration, forever bool) (ancEntry, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	e, ok := m[key]
	if !ok {
		return ancEntry{}, false
	}
	age := a.clock().Sub(e.at)
	switch {
	case e.err != nil:
		return e, age < failTTL
	case forever:
		return e, true
	default:
		return e, age < ttl
	}
}

func (a *Ancestry) put(m *map[string]ancEntry, key string, e ancEntry) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if *m == nil || len(*m) > maxEntries {
		*m = map[string]ancEntry{}
	}
	e.at = a.clock()
	(*m)[key] = e
}

// Landed says whether sha is an ancestor of ref (a branch ref from BranchRef), or was applied to it as another commit (a rebase, a cherry-pick): Yes, No, or Unknown with the reason.
func (a *Ancestry) Landed(ctx context.Context, root, ref, sha string) (string, error) {
	state, _, err := a.LandedAs(ctx, root, ref, sha)
	return state, err
}

// LandedAs is Landed and the commit of ref that holds the change: sha itself when it is an ancestor, else the commit a rebase or cherry-pick made of it ("" when the change is there but its commit was not
// found among the newest of the branch). A squash-merge is not recognised: its one commit has a different patch than the several it took in, so it reads as No.
func (a *Ancestry) LandedAs(ctx context.Context, root, ref, sha string) (state, as string, err error) {
	if !shaRe.MatchString(sha) {
		return Unknown, "", errors.New("no commit was named for this task")
	}
	sha = strings.ToLower(sha)
	key := root + "\x00" + ref + "\x00" + sha
	if e, ok := a.get(a.anc, key, AncestryTTL, false); ok && (e.state == No || e.err != nil) {
		return e.state, "", e.err
	}
	if e, ok := a.get(a.anc, key, 0, true); ok && e.state == Yes {
		return Yes, e.version, nil
	}
	if err := ctx.Err(); err != nil {
		return Unknown, "", errors.New("the repository could not be read in time; try again")
	}
	if gitutil.Command(ctx, root, "cat-file", "-e", sha+"^{commit}").Run() != nil {
		if ctx.Err() != nil {
			return Unknown, "", errors.New("the repository could not be read in time; try again")
		}
		a.put(&a.anc, key, ancEntry{state: Unknown, err: ErrNoCommit})
		return Unknown, "", ErrNoCommit
	}
	err = gitutil.Command(ctx, root, "merge-base", "--is-ancestor", sha, ref).Run()
	var ee interface{ ExitCode() int }
	switch {
	case err == nil:
		a.put(&a.anc, key, ancEntry{state: Yes, version: sha})
		return Yes, sha, nil
	case errors.As(err, &ee) && ee.ExitCode() == 1 && ctx.Err() == nil:
		landed, as := patchLanded(ctx, root, ref, sha)
		if ctx.Err() != nil {
			e := errors.New("the repository could not be read in time; try again")
			a.put(&a.anc, key, ancEntry{state: Unknown, err: e})
			return Unknown, "", e
		}
		if landed {
			a.put(&a.anc, key, ancEntry{state: Yes, version: as})
			return Yes, as, nil
		}
		a.put(&a.anc, key, ancEntry{state: No})
		return No, "", nil
	}
	e := errors.New("git could not compare the commit with the branch")
	if ctx.Err() != nil {
		e = errors.New("the repository could not be read in time; try again")
	}
	a.put(&a.anc, key, ancEntry{state: Unknown, err: e})
	return Unknown, "", e
}

// BranchRef is the ref to compare against for branch: the local branch, or origin's when it is further along.
func BranchRef(ctx context.Context, root, branch string) string { return branchRef(ctx, root, branch) }

// ReleaseOf is the first production release tag (vX.Y.Z, in version order) that contains sha, "" when none does.
func (a *Ancestry) ReleaseOf(ctx context.Context, root, sha string) (string, error) {
	if !shaRe.MatchString(sha) {
		return "", errors.New("no commit was named for this task")
	}
	sha = strings.ToLower(sha)
	key := root + "\x00" + sha
	if e, ok := a.get(a.rel, key, ReleaseTTL, e0(a, key)); ok {
		return e.version, e.err
	}
	if ctx.Err() != nil {
		return "", errors.New("the repository could not be read in time; try again")
	}
	out, err := gitutil.Command(ctx, root, "tag", "--list", "v*", "--contains", sha, "--sort=version:refname").Output()
	if err != nil {
		e := errors.New("git could not list the release tags that contain the commit")
		if ctx.Err() != nil {
			e = errors.New("the repository could not be read in time; try again")
		}
		a.put(&a.rel, key, ancEntry{err: e})
		return "", e
	}
	version := ""
	for _, t := range strings.Fields(string(out)) {
		if releaseRe.MatchString(t) {
			version = t
			break
		}
	}
	a.put(&a.rel, key, ancEntry{version: version})
	return version, nil
}

// e0 is whether the cached release answer for key is a found tag (which never changes).
func e0(a *Ancestry, key string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	e, ok := a.rel[key]
	return ok && e.err == nil && e.version != ""
}

// LatestRelease is the highest production release tag of the repository, "" when it has none.
func LatestRelease(ctx context.Context, root string) (string, error) {
	out, err := gitutil.Command(ctx, root, "tag", "--list", "v*", "--sort=-version:refname").Output()
	if err != nil {
		return "", errors.New("git could not list the release tags")
	}
	for _, t := range strings.Fields(string(out)) {
		if releaseRe.MatchString(t) {
			return t, nil
		}
	}
	return "", nil
}

// NextVersion is tag with its patch number raised by one ("v2.1.29" -> "v2.1.30"), "" for no tag.
func NextVersion(tag string) string {
	m := releaseRe.FindStringSubmatch(tag)
	if m == nil {
		return ""
	}
	patch, _ := strconv.Atoi(m[3])
	return fmt.Sprintf("v%s.%s.%d", m[1], m[2], patch+1)
}

// maxPatchRange is the most commits of an approved head that are compared by patch, and patchWindow how many of the branch's newest commits are searched for the one that holds the change.
const (
	maxPatchRange = 100
	patchWindow   = 400
	maxPatchBytes = 32 << 20
)

// patchLanded says whether every commit of sha that ref lacks has an equal-patch commit on ref (git cherry), which is what a rebase or a cherry-pick leaves; as is the commit of ref that matches sha's own
// patch, "" when it is not among the newest patchWindow commits. A branch with no commit of its own (nothing to compare), a merge commit's changes or a range too long to compare answers false.
func patchLanded(ctx context.Context, root, ref, sha string) (landed bool, as string) {
	count, err := gitutil.Command(ctx, root, "rev-list", "--count", "--no-merges", ref+".."+sha).Output()
	if n, cerr := strconv.Atoi(strings.TrimSpace(string(count))); err != nil || cerr != nil || n < 1 || n > maxPatchRange {
		return false, ""
	}
	out, err := gitutil.Command(ctx, root, "cherry", ref, sha).Output()
	if err != nil {
		return false, ""
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	for _, l := range lines {
		if !strings.HasPrefix(l, "- ") {
			return false, "" // a "+" is a commit with no equal on the branch: a squash, or work not landed
		}
	}
	if len(lines) == 0 || lines[0] == "" {
		return false, ""
	}
	tip := patchIDs(ctx, root, "log", "-1", "-p", "--format=commit %H", sha)
	if len(tip) != 1 {
		return true, ""
	}
	base, err := gitutil.Command(ctx, root, "merge-base", ref, sha).Output()
	if err != nil {
		return true, ""
	}
	for id, c := range patchIDs(ctx, root, "log", "--no-merges", "-p", "--format=commit %H", "-n", strconv.Itoa(patchWindow), strings.TrimSpace(string(base))+".."+ref) {
		if _, ok := tip[id]; ok {
			return true, c
		}
	}
	return true, ""
}

// patchIDs runs a git log that prints patches and returns commit by stable patch id.
func patchIDs(ctx context.Context, root string, args ...string) map[string]string {
	log, err := gitutil.Command(ctx, root, args...).Output()
	if err != nil || len(log) > maxPatchBytes {
		return nil
	}
	cmd := gitutil.Command(ctx, root, "patch-id", "--stable")
	cmd.Stdin = strings.NewReader(string(log))
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	ids := map[string]string{}
	for _, l := range strings.Split(string(out), "\n") {
		if f := strings.Fields(l); len(f) == 2 {
			ids[f[0]] = f[1]
		}
	}
	return ids
}
