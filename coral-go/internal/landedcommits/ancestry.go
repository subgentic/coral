package landedcommits

import (
	"context"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/safego"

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
	failTTL    = 5 * time.Second
	maxEntries = 4096
)

// They are variables so a private test Coral can shorten them (CORAL_GIT_CACHE_SECONDS, a number; the release-flow stress test, #25155, needs a branch that moved or a tag just cut to show at the next pass).
var (
	AncestryTTL = 20 * time.Second
	ReleaseTTL  = 30 * time.Second
)

func init() {
	if v, err := strconv.ParseFloat(os.Getenv("CORAL_GIT_CACHE_SECONDS"), 64); err == nil && v >= 0 && v <= 3600 {
		AncestryTTL, ReleaseTTL = time.Duration(v*float64(time.Second)), time.Duration(v*float64(time.Second))
	}
}

var (
	shaRe     = regexp.MustCompile(`^[0-9a-fA-F]{7,64}$`)
	releaseRe = regexp.MustCompile(`^v(\d+)\.(\d+)\.(\d+)$`) // a production release tag; -dev and -rc tags are prereleases
)

// ErrNoCommit: the commit is not in this repository (not fetched, or not a commit).
var ErrNoCommit = errors.New("the commit is not in this repository (it may not be fetched here yet)")

// errTimedOut: the request's time ended before git answered. It says nothing about the commit, so it is never remembered.
var errTimedOut = errors.New("the repository could not be read in time; try again")

// ErrChecking: the request ran out of time before this row was read, and a background pass is reading it with its own time (#24937). It is not a failure and is never cached; the next ask finds the answer.
var ErrChecking = errors.New("Checking: the repository is still being read for this change")

// CheckingText is what a row shows while it is being read.
const CheckingText = "Checking…"

const (
	fillBudget    = 60 * time.Second // the time one background read may take, whoever asked
	fillAtOnce    = 2                // background reads that run at the same time: a long page must not start a git process per row
	maxCommitList = 200000           // the most commits of a branch listed at once; a longer history falls back to one git call per row
)

// commitSet is every commit of a ref's tip, read once and shared by every row until the branch moves: a commit in it is an ancestor, with no git call of its own. A commit that is not in it still gets the per-row
// answer, so a branch that moved in the last seconds only costs speed.
type commitSet struct {
	tip string
	at  time.Time
	all map[string]bool
}

// Pending is how many background reads are still running (tests).
func (a *Ancestry) Pending() int { return int(a.pending.Load()) }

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
	ancBuilds atomic.Int32 // how many times the branch's commit list was read (tests)
	sets      map[string]*commitSet
	refs      map[string]ancEntry
	fills     map[string]bool // background reads in flight, by key
	pending   atomic.Int32
	slots     chan struct{} // bounds the background reads that run at once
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
	if errors.Is(e.err, ErrChecking) || errors.Is(e.err, errTimedOut) {
		return // running out of time is not an answer about the commit (#24937): the next ask reads it again
	}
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
	if state == Unknown && errors.Is(err, errTimedOut) && shaRe.MatchString(sha) { // no answer yet: read it in the background
		low := strings.ToLower(sha)
		a.fill("landed\x00"+root+"\x00"+ref+"\x00"+low, func(bg context.Context) { _, _, _ = a.landedAs(bg, root, ref, low) })
		return Unknown, "", ErrChecking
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
		return Unknown, "", errTimedOut
	}
	if len(sha) == 40 && a.commitsOf(ctx, root, ref)[sha] { // one list of the branch's commits answers every landed row
		a.put(&a.anc, key, ancEntry{state: Yes, version: sha})
		return Yes, sha, nil
	}
	if gitutil.Command(ctx, root, "cat-file", "-e", sha+"^{commit}").Run() != nil {
		if ctx.Err() != nil {
			return Unknown, "", errTimedOut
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
			e := errTimedOut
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
		e = errTimedOut
	}
	a.putFail(&a.anc, key, ancEntry{state: Unknown, err: e})
	return Unknown, "", e
}

// commitsOf is the commits of ref's tip, nil when they cannot be listed (out of time, git failed, a history longer than maxCommitList).
func (a *Ancestry) commitsOf(ctx context.Context, root, ref string) map[string]bool {
	key := root + "\x00" + ref
	a.mu.Lock()
	e := a.sets[key]
	a.mu.Unlock()
	if e != nil && a.clock().Sub(e.at) < AncestryTTL {
		return e.all
	}
	tipOut, err := gitutil.Command(ctx, root, "rev-parse", "--verify", ref+"^{commit}").Output()
	if err != nil {
		return nil
	}
	tip := strings.TrimSpace(string(tipOut))
	if e != nil && e.tip == tip {
		a.mu.Lock()
		e.at = a.clock()
		a.mu.Unlock()
		return e.all
	}
	out, err := gitutil.Command(ctx, root, "rev-list", "--max-count="+strconv.Itoa(maxCommitList+1), tip).Output()
	if err != nil || ctx.Err() != nil {
		return nil
	}
	fields := strings.Fields(string(out))
	if len(fields) > maxCommitList {
		return nil
	}
	all := make(map[string]bool, len(fields))
	for _, f := range fields {
		all[strings.ToLower(f)] = true
	}
	a.ancBuilds.Add(1)
	a.mu.Lock()
	if a.sets == nil || len(a.sets) > 8 {
		a.sets = map[string]*commitSet{}
	}
	a.sets[key] = &commitSet{tip: tip, at: a.clock(), all: all}
	a.mu.Unlock()
	return all
}

// fill reads one answer in the background with its own time (fillBudget), at most fillAtOnce at a time and once per key, and leaves it in the cache for the next ask. It is what a row that ran out of its
// request's time is waiting for (#24937): "Checking…" now, placed on the next refresh, never "try again".
func (a *Ancestry) fill(key string, read func(ctx context.Context)) {
	a.mu.Lock()
	if a.fills[key] {
		a.mu.Unlock()
		return
	}
	if a.fills == nil {
		a.fills = map[string]bool{}
	}
	if a.slots == nil {
		a.slots = make(chan struct{}, fillAtOnce)
	}
	a.fills[key] = true
	slots := a.slots
	a.mu.Unlock()
	a.pending.Add(1)
	go func() {
		defer safego.Recover("landed commits ancestry")
		defer a.pending.Add(-1)
		defer func() {
			a.mu.Lock()
			delete(a.fills, key)
			a.mu.Unlock()
		}()
		slots <- struct{}{}
		defer func() { <-slots }()
		bg, cancel := context.WithTimeout(context.Background(), fillBudget)
		defer cancel()
		read(bg)
	}()
}

// BranchRef is BranchRef with the answer kept for AncestryTTL: the Merges view asked it again for every row and every stage (three git calls each), which was most of a refresh's time once the rows' own
// answers were cached (#24937). An empty answer (git could not say) is not kept.
func (a *Ancestry) BranchRef(ctx context.Context, root, branch string) string {
	key := root + "\x00" + branch
	a.mu.Lock()
	e, ok := a.refs[key]
	a.mu.Unlock()
	if ok && a.clock().Sub(e.at) < AncestryTTL {
		return e.state
	}
	ref := branchRef(ctx, root, branch)
	if ref != "" && ctx.Err() == nil {
		a.put(&a.refs, key, ancEntry{state: ref})
	}
	return ref
}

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
	if err != nil && errors.Is(err, errTimedOut) && shaRe.MatchString(sha) {
		low := strings.ToLower(sha)
		a.fill("release\x00"+root+"\x00"+low, func(bg context.Context) { _, _ = a.releaseOf(bg, root, low) })
		return "", ErrChecking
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
		return "", errTimedOut
	}
	out, err := gitutil.Command(ctx, root, "tag", "--list", "v*", "--contains", sha, "--sort=version:refname").Output()
	if err != nil {
		e := errors.New("git could not list the release tags that contain the commit")
		if ctx.Err() != nil {
			e = errTimedOut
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
		low := sha
		a.fill("tag\x00"+root+"\x00"+low+"\x00"+pattern, func(bg context.Context) { _, _ = a.TagOf(bg, root, low, pattern) })
		return "", ErrChecking
	}
	out, err := gitutil.Command(ctx, root, "tag", "--list", pattern, "--contains", sha, "--sort=version:refname").Output()
	if err != nil {
		e := errors.New("git could not list the tags that contain the commit")
		if ctx.Err() != nil {
			e = errTimedOut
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
		return "", errTimedOut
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

var pickedRe = regexp.MustCompile(`^\(cherry picked from commit ([0-9a-fA-F]{7,40})\)$`)

// PickedFrom is the newest commit of ref whose "git cherry-pick -x" trailer, the whole line "(cherry picked from commit <sha>)", names one of shas (full or abbreviated to at least seven), "" when none does (#26084). A release
// holds a change as a pick whose patch can differ from the approved commit's (a resolved conflict), which neither ancestry nor the patch match sees; the trailer is git's own record of where the pick came from. Only the exact line
// counts, so a commit that mentions a sha in prose does not.
func (a *Ancestry) PickedFrom(ctx context.Context, root, ref string, shas []string) (string, error) {
	want := map[string]bool{}
	for _, s := range shas {
		if s = strings.ToLower(strings.TrimSpace(s)); shaRe.MatchString(s) {
			want[s] = true
		}
	}
	if len(want) == 0 || ref == "" || strings.HasPrefix(ref, "-") {
		return "", nil
	}
	if ctx.Err() != nil {
		return "", errTimedOut
	}
	out, err := gitutil.Command(ctx, root, "log", "--fixed-strings", "--grep=(cherry picked from commit ", "-n", "2000", "--format=%H%x00%B%x01", ref).Output()
	if err != nil {
		return "", errors.New("git could not search the branch for cherry-pick trailers")
	}
	for _, rec := range strings.Split(string(out), "\x01") {
		sha, body, ok := strings.Cut(strings.TrimLeft(rec, "\n"), "\x00")
		if !ok {
			continue
		}
		for _, l := range strings.Split(body, "\n") {
			m := pickedRe.FindStringSubmatch(strings.TrimRight(l, "\r "))
			if m == nil {
				continue
			}
			from := strings.ToLower(m[1])
			for w := range want {
				if strings.HasPrefix(w, from) || strings.HasPrefix(from, w) {
					return strings.TrimSpace(sha), nil
				}
			}
		}
	}
	return "", nil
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

// ReleaseTags is the production release tags of the repository, the highest first (v2.1.33, v2.1.32, ...).
func ReleaseTags(ctx context.Context, root string) ([]string, error) {
	out, err := gitutil.Command(ctx, root, "tag", "--list", "v*", "--sort=-version:refname").Output()
	if err != nil {
		return nil, errors.New("git could not list the release tags")
	}
	var tags []string
	for _, t := range strings.Fields(string(out)) {
		if releaseRe.MatchString(t) {
			tags = append(tags, t)
		}
	}
	return tags, nil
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
			defer safego.Recover("landed commits ancestry")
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

// ReleaseBranches is the release branches of the repository that a queue's release_branch rule ("release/{version}") names, as version -> branch: a local branch or one of origin's, the version a plain vX.Y.Z (#25153).
// A rule with no {version} in it, or a branch whose version is not a plain release, names none.
func ReleaseBranches(ctx context.Context, root, rule string) map[string]string {
	i := strings.Index(rule, "{version}")
	out := map[string]string{}
	if i < 0 {
		return out
	}
	re, err := regexp.Compile("^" + regexp.QuoteMeta(rule[:i]) + `(v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})` + regexp.QuoteMeta(rule[i+len("{version}"):]) + "$")
	if err != nil {
		return out
	}
	b, err := gitutil.Command(ctx, root, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin").Output()
	if err != nil {
		return out
	}
	for _, ref := range strings.Fields(string(b)) {
		name := strings.TrimPrefix(strings.TrimPrefix(ref, "refs/heads/"), "refs/remotes/origin/")
		if m := re.FindStringSubmatch(name); m != nil {
			out[m[1]] = name
		}
	}
	return out
}

// TagRef is the ref of release tag tag ("refs/tags/v2.1.33") and its commit, ok false when the repository has no such tag.
func TagRef(ctx context.Context, root, tag string) (ref, commit string, ok bool) {
	if !releaseRe.MatchString(tag) {
		return "", "", false
	}
	ref = "refs/tags/" + tag
	out, err := gitutil.Command(ctx, root, "rev-parse", "-q", "--verify", ref+"^{commit}").Output()
	if err != nil {
		return "", "", false
	}
	return ref, strings.TrimSpace(string(out)), true
}

// TaskCommit finds a replacement for an unavailable approved SHA. Match an exact
// trailing (#N) or (task #N) in the subject or a scoped Coral-Task trailer, never a mere mention.
func (a *Ancestry) TaskCommit(ctx context.Context, root, ref, team string, id int64) (string, error) {
	if id <= 0 || ref == "" || strings.HasPrefix(ref, "-") {
		return "", errors.New("the task reference is not usable")
	}
	value := strconv.FormatInt(id, 10)
	key := root + "\x00" + ref + "\x00task-reference\x00" + team + "#" + value
	if e, ok := a.get(a.anc, key, ReleaseTTL, false); ok {
		return e.version, e.err
	}
	out, err := gitutil.Command(ctx, root, "log", "--format=%H%x00%s%x00%B%x01", ref).Output()
	if err != nil {
		return "", errors.New("git could not search the branch for the task number")
	}
	subjectMatch := regexp.MustCompile(`\((?:[^()]*, )?(?:task )?#` + value + `\)\s*$`) // "(#N)", "(task #N)" or "(gate red, task #N)" closing the subject (#28241)
	found := ""
	for _, rec := range strings.Split(string(out), "\x01") {
		fields := strings.SplitN(strings.TrimLeft(rec, "\n"), "\x00", 3)
		if len(fields) != 3 {
			continue
		}
		match := subjectMatch.MatchString(fields[1])
		for _, line := range strings.Split(fields[2], "\n") {
			if team != "" && strings.TrimSpace(line) == "Coral-Task: "+team+"#"+value { // no team: the subject only (a trailer is read only where the queue allows it)
				match = true
			}
		}
		if match {
			found = strings.TrimSpace(fields[0])
			break
		}
	}
	a.put(&a.anc, key, ancEntry{version: found})
	return found, nil
}
