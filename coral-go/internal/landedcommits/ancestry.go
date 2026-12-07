package landedcommits

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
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
	mu        sync.Mutex
	now       func() time.Time
	anc       map[string]ancEntry
	rel       map[string]ancEntry
	unr       map[string]unreleased
	idx       map[string]*patchIndex
	idxBuilds atomic.Int32 // how many times an index was read from git (tests)
}

// patchIndex is the stable patch id of each of the newest patchWindow commits of a ref, read once for the ref's tip and shared by every row of every request until the branch moves: a page of thirty
// approved changes that were rebased before they landed used to read the same four hundred patches thirty times, ran out of its four seconds and showed every later row as Unknown (#24759).
type patchIndex struct {
	done chan struct{} // closed when the read ended
	ids  map[string]string
	ok   bool
}

// patchIndexBudget is the time one read of the index may take, whoever asked: it is not the asking request's, so the read a request had to leave is finished for the next one.
const patchIndexBudget = 60 * time.Second

type unreleased struct {
	at  time.Time
	set map[string]bool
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

// lastGood is the newest answer kept for key that was not a failure, however old: what a read that ran out of time says instead of Unknown (#24671: landed changes flipped to Unknown between two refreshes
// because the 4 s budget ended before every row was asked again).
func (a *Ancestry) lastGood(m map[string]ancEntry, key string) (ancEntry, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	e, ok := m[key]
	return e, ok && e.err == nil
}

// putFail records a failed read unless the key has a good answer already, which stays reachable for lastGood.
func (a *Ancestry) putFail(m *map[string]ancEntry, key string, e ancEntry) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if *m == nil || len(*m) > maxEntries {
		*m = map[string]ancEntry{}
	}
	if old, ok := (*m)[key]; ok && old.err == nil {
		return // the old answer stays: it is stale, not wrong, and the next read past its ttl asks again
	}
	e.at = a.clock()
	(*m)[key] = e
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
	state, as, err = a.landedAs(ctx, root, ref, sha)
	if state == Unknown && ctx.Err() != nil && shaRe.MatchString(sha) { // out of time: the last answer, not Unknown (#24671)
		if e, ok := a.lastGood(a.anc, root+"\x00"+ref+"\x00"+strings.ToLower(sha)); ok {
			if e.state == Yes {
				return Yes, e.version, nil
			}
			return e.state, "", nil
		}
	}
	return state, as, err
}

func (a *Ancestry) landedAs(ctx context.Context, root, ref, sha string) (state, as string, err error) {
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
		a.putFail(&a.anc, key, ancEntry{state: Unknown, err: ErrNoCommit})
		return Unknown, "", ErrNoCommit
	}
	err = gitutil.Command(ctx, root, "merge-base", "--is-ancestor", sha, ref).Run()
	var ee interface{ ExitCode() int }
	switch {
	case err == nil:
		a.put(&a.anc, key, ancEntry{state: Yes, version: sha})
		return Yes, sha, nil
	case errors.As(err, &ee) && ee.ExitCode() == 1 && ctx.Err() == nil:
		landed, as := a.patchLanded(ctx, root, ref, sha)
		if ctx.Err() != nil {
			e := errors.New("the repository could not be read in time; try again")
			a.putFail(&a.anc, key, ancEntry{state: Unknown, err: e})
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
	a.putFail(&a.anc, key, ancEntry{state: Unknown, err: e})
	return Unknown, "", e
}

// BranchRef is the ref to compare against for branch: the local branch, or origin's when it is further along.
func BranchRef(ctx context.Context, root, branch string) string { return branchRef(ctx, root, branch) }

// BranchExists is whether the repository has branch, locally or as origin's.
func BranchExists(ctx context.Context, root, branch string) bool {
	return refExists(ctx, root, "refs/heads/"+branch) || refExists(ctx, root, "refs/remotes/origin/"+branch)
}

// ReleaseOf is the first production release tag (vX.Y.Z, in version order) that contains sha, "" when none does.
func (a *Ancestry) ReleaseOf(ctx context.Context, root, sha string) (string, error) {
	v, err := a.releaseOf(ctx, root, sha)
	if err != nil && ctx.Err() != nil && shaRe.MatchString(sha) { // out of time: the last answer, not Unknown (#24671)
		if e, ok := a.lastGood(a.rel, root+"\x00"+strings.ToLower(sha)); ok {
			return e.version, nil
		}
	}
	return v, err
}

func (a *Ancestry) releaseOf(ctx context.Context, root, sha string) (string, error) {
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
		a.putFail(&a.rel, key, ancEntry{err: e})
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

// TagOf is the first tag matching the glob pattern (such as v*, in version order) that contains sha, "" when none does. It is the in_tag check of a Deploys stage; ReleaseOf is the same question for production
// release tags only. The pattern is a tag glob the stage list already validated; one starting with a dash is refused here as well.
func (a *Ancestry) TagOf(ctx context.Context, root, sha, pattern string) (string, error) {
	if !shaRe.MatchString(sha) {
		return "", errors.New("no commit was named for this task")
	}
	if pattern == "" || strings.HasPrefix(pattern, "-") {
		return "", errors.New("the tag pattern is not usable")
	}
	sha = strings.ToLower(sha)
	key := root + "\x00" + sha + "\x00" + pattern
	if e, ok := a.get(a.rel, key, ReleaseTTL, e0(a, key)); ok {
		return e.version, e.err
	}
	if ctx.Err() != nil {
		if e, ok := a.lastGood(a.rel, key); ok {
			return e.version, nil
		}
		return "", errors.New("the repository could not be read in time; try again")
	}
	out, err := gitutil.Command(ctx, root, "tag", "--list", pattern, "--contains", sha, "--sort=version:refname").Output()
	if err != nil {
		e := errors.New("git could not list the tags that contain the commit")
		if ctx.Err() != nil {
			e = errors.New("the repository could not be read in time; try again")
		}
		a.putFail(&a.rel, key, ancEntry{err: e})
		return "", e
	}
	tag := ""
	if f := strings.Fields(string(out)); len(f) > 0 {
		tag = f[0]
	}
	a.put(&a.rel, key, ancEntry{version: tag})
	return tag, nil
}

// TrailerCommit is the newest commit of ref that carries the trailer line "Coral-Task: <value>" (value is team#id), "" when none does. Only a line that is exactly the trailer counts, so a commit that merely
// mentions it does not. It is someone's word, not git's: the caller shows it as "named by a trailer" and asks only when the queue turned the match on.
func (a *Ancestry) TrailerCommit(ctx context.Context, root, ref, value string) (string, error) {
	if value == "" || strings.ContainsAny(value, "\r\n\x00") || ref == "" || strings.HasPrefix(ref, "-") {
		return "", errors.New("the trailer is not usable")
	}
	key := root + "\x00" + ref + "\x00trailer\x00" + value
	if e, ok := a.get(a.anc, key, ReleaseTTL, false); ok {
		return e.version, e.err
	}
	if ctx.Err() != nil {
		return "", errors.New("the repository could not be read in time; try again")
	}
	line := "Coral-Task: " + value
	out, err := gitutil.Command(ctx, root, "log", "--fixed-strings", "--grep="+line, "-n", "50", "--format=%H%x00%B%x01", ref).Output()
	if err != nil {
		e := errors.New("git could not search the branch for the trailer")
		a.putFail(&a.anc, key, ancEntry{err: e})
		return "", e
	}
	found := ""
	for _, rec := range strings.Split(string(out), "\x01") {
		sha, body, ok := strings.Cut(strings.TrimLeft(rec, "\n"), "\x00")
		if !ok {
			continue
		}
		for _, l := range strings.Split(body, "\n") {
			if strings.TrimRight(l, "\r ") == line {
				found = strings.TrimSpace(sha)
				break
			}
		}
		if found != "" {
			break
		}
	}
	a.put(&a.anc, key, ancEntry{version: found})
	return found, nil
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

// ReleaseTime is when the commit a release tag points at was made (its committer date): the Merges view shows only what was approved after it (#24759). It is the zero time with an error when git cannot say.
func ReleaseTime(ctx context.Context, root, tag string) (time.Time, error) {
	if !releaseRe.MatchString(tag) {
		return time.Time{}, errors.New("not a release tag")
	}
	out, err := gitutil.Command(ctx, root, "log", "-1", "--format=%cI", "refs/tags/"+tag+"^{commit}").Output()
	if err != nil {
		return time.Time{}, errors.New("git could not read the release tag's date")
	}
	t, perr := time.Parse(time.RFC3339, strings.TrimSpace(string(out)))
	if perr != nil {
		return time.Time{}, errors.New("git gave no date for the release tag")
	}
	return t, nil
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
	patchChunk    = 400 // commits whose patches are read by one git call, so one call stays far under maxPatchBytes
	maxPatchBytes = 32 << 20
)

// patchLanded says whether every commit of sha that ref lacks has an equal-patch commit on ref (git cherry), which is what a rebase or a cherry-pick leaves; as is the commit of ref that matches sha's own
// patch, "" when it is not among the newest patchWindow commits. A branch with no commit of its own (nothing to compare), a merge commit's changes or a range too long to compare answers false.
func (a *Ancestry) patchLanded(ctx context.Context, root, ref, sha string) (landed bool, as string) {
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
	idx := a.patchIndexOf(ctx, root, ref)
	if idx == nil {
		return true, ""
	}
	// Only the commits the branch gained after the merge base (the newest patchWindow of them) can be the one that holds the change.
	after, err := gitutil.Command(ctx, root, "rev-list", "--no-merges", "-n", strconv.Itoa(patchWindow), strings.TrimSpace(string(base))+".."+ref).Output()
	if err != nil {
		return true, ""
	}
	inRange := map[string]bool{}
	for _, c := range strings.Fields(string(after)) {
		inRange[c] = true
	}
	for id := range tip {
		if c, ok := idx.ids[id]; ok && inRange[c] {
			return true, c
		}
	}
	return true, ""
}

// patchIndexOf is the patch index of ref's current tip, read once in the background with its own time (patchIndexBudget) and waited for only as long as ctx allows; nil when it could not be had (the caller
// then answers "landed, commit not found", as it always did for a change outside the window).
func (a *Ancestry) patchIndexOf(ctx context.Context, root, ref string) *patchIndex {
	tipOut, err := gitutil.Command(ctx, root, "rev-parse", "--verify", ref+"^{commit}").Output()
	if err != nil {
		return nil
	}
	key := root + "\x00" + strings.TrimSpace(string(tipOut))
	a.mu.Lock()
	idx := a.idx[key]
	if idx == nil {
		if a.idx == nil || len(a.idx) > 8 {
			a.idx = map[string]*patchIndex{} // a branch that moved leaves its old index behind: keep only a few
		}
		idx = &patchIndex{done: make(chan struct{})}
		a.idx[key] = idx
		a.idxBuilds.Add(1)
		go func() {
			defer close(idx.done)
			bg, cancel := context.WithTimeout(context.WithoutCancel(ctx), patchIndexBudget)
			defer cancel()
			tip := strings.TrimSpace(string(tipOut))
			byID := map[string]string{}
			for skip := 0; skip < patchWindow && bg.Err() == nil; skip += patchChunk { // newest first, a chunk at a time; a chunk git cannot give is left out
				ids := patchIDs(bg, root, "log", "--no-merges", "-p", "--format=commit %H", "-n", strconv.Itoa(patchChunk), "--skip", strconv.Itoa(skip), tip)
				if ids == nil && skip == 0 {
					return // the newest chunk failed: no index at all, the next request asks again
				}
				if len(ids) == 0 {
					break // the history ended
				}
				for id, c := range ids {
					if _, have := byID[id]; !have { // the newer commit wins a patch that was applied twice
						byID[id] = c
					}
				}
			}
			idx.ids, idx.ok = byID, bg.Err() == nil
		}()
	}
	a.mu.Unlock()
	select {
	case <-idx.done:
	case <-ctx.Done():
		return nil
	}
	if !idx.ok {
		a.mu.Lock()
		if a.idx[key] == idx {
			delete(a.idx, key) // a failed read is asked again, not remembered
		}
		a.mu.Unlock()
		return nil
	}
	return idx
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

// maxUnreleased bounds the commits listed as not yet in a release.
const maxUnreleased = 20000

// Unreleased is the set of commits of ref that no release tag holds yet (the commits after the newest production tag), from one git read shared by every row of a request and reused for ReleaseTTL. A row whose
// commit is in it needs no `git tag --contains` of its own: a view of a hundred changes waiting for the next tag made a hundred git calls every thirty seconds, ran out of its time and showed the rest as Unknown (#24671).
// ok is false when the set cannot be read (no tag, git failed, too long): the caller asks per commit. A failed read keeps the last set.
func (a *Ancestry) Unreleased(ctx context.Context, root, ref string) (set map[string]bool, ok bool) {
	key := root + "\x00" + ref
	a.mu.Lock()
	e, have := a.unr[key]
	a.mu.Unlock()
	if have && a.clock().Sub(e.at) < ReleaseTTL {
		return e.set, true
	}
	fail := func() (map[string]bool, bool) {
		if have {
			return e.set, true // stale, not wrong: the newest tag and the branch moved by a few commits at most
		}
		return nil, false
	}
	tag, err := LatestRelease(ctx, root)
	if err != nil || tag == "" || ctx.Err() != nil {
		return fail()
	}
	if gitutil.Command(ctx, root, "merge-base", "--is-ancestor", tag, ref).Run() != nil { // the newest tag is not on this branch (a hotfix line): the list would name released commits as waiting
		return fail()
	}
	out, err := gitutil.Command(ctx, root, "rev-list", "--max-count="+strconv.Itoa(maxUnreleased+1), tag+".."+ref).Output()
	if err != nil || ctx.Err() != nil {
		return fail()
	}
	fields := strings.Fields(string(out))
	if len(fields) > maxUnreleased {
		return fail()
	}
	set = make(map[string]bool, len(fields))
	for _, f := range fields {
		set[strings.ToLower(f)] = true
	}
	a.mu.Lock()
	if a.unr == nil || len(a.unr) > 64 {
		a.unr = map[string]unreleased{}
	}
	a.unr[key] = unreleased{at: a.clock(), set: set}
	a.mu.Unlock()
	return set, true
}
