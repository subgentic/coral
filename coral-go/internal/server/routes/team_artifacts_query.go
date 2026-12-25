package routes

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unsafe"

	"github.com/subgentic/coral/internal/querypage"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/calday"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/secrets"
	"github.com/subgentic/coral/pkg/redact"
)

// The Team Artifacts list's query (#4572): search, filters, sort, cursor paging and a total, on the existing list route. The rows
// are built in memory (task workflow records, upload records, cross-team records), so this filters, sorts and pages that slice;
// there is no SQL. Nothing a caller sends reaches a statement, a path or a pattern: q is a plain case-insensitive substring match
// (so % and _ are ordinary characters), the rest are enum words, names compared for equality, and times.

var teamArtifactParamNames = map[string]bool{"limit": true, "offset": true, "session_id": true,
	"q": true, "kind": true, "origin": true, "by": true, "board": true, "kept": true, "starred": true, "task": true, "goal": true, "tag": true, "since": true, "until": true, "sort": true, "cursor": true, "versions": true, "read": true, "facets": true, "muted": true, "waiting": true, "starred_first": true, "digest": true, "from": true, "to": true, "tz": true, "calendar": true}

// teamArtifactQueryParams are the parameters that make the reply a query (the others are the list's original ones).
var teamArtifactQueryParams = []string{"q", "kind", "origin", "by", "board", "kept", "starred", "task", "goal", "tag", "since", "until", "sort", "cursor", "versions", "read", "facets", "muted", "waiting", "starred_first", "digest", "from", "to", "calendar"}

var (
	teamArtifactKinds   = []string{"image", "pdf", "text", "other"}
	teamArtifactOrigins = []string{"task", "upload", "shared", "received", "unlisted"}
	teamArtifactSorts   = []string{"newest", "oldest", "name", "name_desc", "size", "size_asc", "type", "type_desc", "tags", "tags_desc", "uploader", "uploader_desc", "goal", "goal_desc", "team", "team_desc", "status", "status_desc"} // name: A to Z, size: largest first, the others have the direction in the name (#8945)
)

// validTeamArtifactSort reports whether s is one of the sort words (the team lists' and the standalone agent's list take the same ones, #8945).
func validTeamArtifactSort(s string) bool {
	for _, w := range teamArtifactSorts {
		if s == w {
			return true
		}
	}
	return false
}

const (
	maxTeamArtifactQLen   = 200
	maxTeamArtifactValues = 50
)

type teamArtifactQuery struct {
	q            string // lower-cased
	kinds        []string
	origins      []string
	by           []string // lower-cased
	boards       []string // lower-cased
	kept         *bool
	waiting      *bool // waiting=1|0 (#13172): the files that wait for the Operator, by the server's own rule (needsYouFile: for review and not opened, or news in a decided file's thread; never saved, ignored or superseded) and still available, or the ones that do not
	muted        *bool // muted=1|0 (#13172): the files the Operator's inbox settings mute (#12144), or the ones they do not; only the Operator's own read marks any row muted
	read         *bool // read=1: the files the Operator has read (a read tag and no news in their thread); read=0: the ones still unread (#13162, Needs you's unread filter, applied by the computer before the page is cut)
	starred      *bool
	newVersion   map[string]bool // set per request when a waiting or read filter is asked by the Operator: the files read on an earlier version whose newer one they have not opened (#13959); never shared, never cached
	digests      map[string]bool // digest=<64 hex> (repeatable, at most maxDigestFilter): exactly these stored files, for one file's review state without scanning pages (#13971); the cross-team list alone
	starredFirst bool            // starred_first=true (#13910): the starred series first, one row each at its newest version, then the rest in the sort; paged by position (the cursor carries it)
	tags         []string        // any of these tags (#8583), normalised
	goal         int64           // 0: any; a goal's number: only what the tasks that work toward it hold (#8579)
	task         int64           // 0: any; a task's number: only what is attached to or linked to that task (#7739, the task page's Artifacts)
	since        *time.Time
	month        *calday.Month // calendar=YYYY-MM (task #25812): the reply is the files' per-day counts of that month, under every other filter; since and until hold the month
	until        *time.Time
	sortName     string
	crossTeam    bool // the owner-only cross-team list (GET /api/team-artifacts): the one list that carries the star-following fields (#13910)
	stateLater   bool // set on the inner pass of a collapsed waiting/read/muted query (task #29338): the filters of the Operator's own attention wait until each file's newest version is known
	collapse     bool // versions=newest (#11700): the versions of one file are one row, the newest; the totals and the tag counts follow
	cursor       *teamArtifactCursor
	finger       string
	teams        []string // the cross-team list's team= restriction, as a filter (set by the handler, not parsed): with facets=team the other teams' rows are collected too, so the team facet can leave this one out (#13378)
	facets       []string // facets=team,by,goal (#13172): the distinct values of the matching set, each with its own filter left out
}

type teamArtifactCursor struct {
	Sort     string `json:"s"`
	Finger   string `json:"f"`
	At       string `json:"a"`
	Name     string `json:"n"`
	Size     int64  `json:"z"`
	Type     string `json:"y"`
	Tags     string `json:"g"`
	Uploader string `json:"u,omitempty"`
	Word     string `json:"w,omitempty"` // the goal, team or status sorts' text (#22417): only one is ever carried, the sort's own
	TaskID   int64  `json:"t"`
	Source   string `json:"r"`
	Index    int    `json:"x"`
	ID       string `json:"i"`
}

// crossTeamScopeParam is the internal marker ListAllTeamArtifacts sets on the values it parses (never a parameter a caller may send: both handlers refuse unknown names first).
const crossTeamScopeParam = "_scope"

var errTeamArtifactQuery = errors.New("invalid team artifacts query")

func taErr(format string, a ...any) error {
	return fmt.Errorf("%w: %s", errTeamArtifactQuery, fmt.Sprintf(format, a...))
}

func taMulti(name string, vals []string, allowed []string) ([]string, error) {
	var out []string
	seen := map[string]bool{}
	for _, v := range vals {
		if querypage.HasControl(v) {
			return nil, taErr("%s has a value over 200 characters or with control characters", name)
		}
		for _, p := range strings.Split(v, ",") {
			p = strings.TrimSpace(p)
			if p == "" {
				return nil, taErr("%s has an empty value", name)
			}
			if len(p) > 200 {
				return nil, taErr("%s has a value over 200 characters or with control characters", name)
			}
			if !seen[strings.ToLower(p)] {
				seen[strings.ToLower(p)] = true
				out = append(out, p)
			}
		}
	}
	if len(out) > maxTeamArtifactValues {
		return nil, taErr("%s has more than %d values", name, maxTeamArtifactValues)
	}
	if allowed != nil {
		var bad []string
		for i, v := range out {
			ok := false
			for _, a := range allowed {
				ok = ok || v == a
			}
			if !ok {
				bad = append(bad, v)
			}
			out[i] = v
		}
		if len(bad) > 0 {
			return nil, taErr("unknown %s %s (one of %s)", name, strings.Join(bad, ", "), strings.Join(allowed, ", "))
		}
	}
	return out, nil
}

func taSingle(name string, vals []string) (string, bool, error) {
	switch len(vals) {
	case 0:
		return "", false, nil
	case 1:
		return vals[0], true, nil
	}
	return "", false, taErr("%s is given more than once", name)
}

func taTime(name string, vals []string) (*time.Time, error) {
	v, ok, err := taSingle(name, vals)
	if err != nil || !ok {
		return nil, err
	}
	t, perr := time.Parse(time.RFC3339, v)
	if perr != nil {
		return nil, taErr("%s must be an RFC 3339 time, for example 2026-10-18T00:00:00Z", name)
	}
	t = t.UTC()
	return &t, nil
}

// parseTeamArtifactQuery validates the new parameters; nil, nil when none is given (the list is the plain one).
func parseTeamArtifactQuery(vals url.Values) (*teamArtifactQuery, error) {
	active := false
	for _, k := range teamArtifactQueryParams {
		if _, ok := vals[k]; ok {
			active = true
		}
	}
	if !active {
		return nil, nil
	}
	q := &teamArtifactQuery{sortName: "newest"}
	var err error
	if v, ok, serr := taSingle("q", vals["q"]); serr != nil {
		return nil, serr
	} else if ok {
		if querypage.HasControl(v) {
			return nil, taErr("q is at most %d characters, without control characters", maxTeamArtifactQLen)
		}
		v = strings.TrimSpace(v)
		if len(v) > maxTeamArtifactQLen {
			return nil, taErr("q is at most %d characters, without control characters", maxTeamArtifactQLen)
		}
		q.q = strings.ToLower(v) // empty: no search
	}
	if q.kinds, err = taMulti("kind", vals["kind"], teamArtifactKinds); err != nil {
		return nil, err
	}
	if q.origins, err = taMulti("origin", vals["origin"], teamArtifactOrigins); err != nil {
		return nil, err
	}
	by, err := taMulti("by", vals["by"], nil)
	if err != nil {
		return nil, err
	}
	for _, b := range by {
		q.by = append(q.by, strings.ToLower(b))
	}
	boards, err := taMulti("board", vals["board"], nil)
	if err != nil {
		return nil, err
	}
	for _, b := range boards {
		q.boards = append(q.boards, strings.ToLower(b))
	}
	if v, ok, serr := taSingle("kept", vals["kept"]); serr != nil {
		return nil, serr
	} else if ok {
		switch v {
		case "true", "false":
			b := v == "true"
			q.kept = &b
		default:
			return nil, taErr("kept must be true or false")
		}
	}
	if v, ok, serr := taSingle("read", vals["read"]); serr != nil {
		return nil, serr
	} else if ok {
		switch v {
		case "1", "0":
			b := v == "1"
			q.read = &b
		default:
			return nil, taErr("read must be 1 or 0")
		}
	}
	if v, ok, serr := taSingle("waiting", vals["waiting"]); serr != nil {
		return nil, serr
	} else if ok {
		switch v {
		case "1", "0":
			b := v == "1"
			q.waiting = &b
		default:
			return nil, taErr("waiting must be 1 or 0")
		}
	}
	if v, ok, serr := taSingle("muted", vals["muted"]); serr != nil {
		return nil, serr
	} else if ok {
		switch v {
		case "1", "0":
			b := v == "1"
			q.muted = &b
		default:
			return nil, taErr("muted must be 1 or 0")
		}
	}
	if v, ok, serr := taSingle("facets", vals["facets"]); serr != nil {
		return nil, serr
	} else if ok {
		seen := map[string]bool{}
		for _, f := range strings.Split(v, ",") {
			if f != "team" && f != "by" && f != "goal" {
				return nil, taErr("facets is a list of team, by and goal")
			}
			if !seen[f] {
				seen[f] = true
				q.facets = append(q.facets, f)
			}
		}
	}
	if v, ok, serr := taSingle("starred", vals["starred"]); serr != nil {
		return nil, serr
	} else if ok {
		switch v {
		case "true", "false":
			b := v == "true"
			q.starred = &b
		default:
			return nil, taErr("starred must be true or false")
		}
	}
	if ds, derr := taDigests(vals["digest"]); derr != nil {
		return nil, derr
	} else if len(ds) > 0 {
		if vals.Get(crossTeamScopeParam) == "" {
			return nil, taErr("digest is only on the cross-team list (GET /api/team-artifacts)")
		}
		q.digests = ds
	}
	if v, ok, serr := taSingle("starred_first", vals["starred_first"]); serr != nil {
		return nil, serr
	} else if ok {
		switch v {
		case "true", "false":
			if v == "true" && vals.Get(crossTeamScopeParam) == "" {
				return nil, taErr("starred_first is only on the cross-team list (GET /api/team-artifacts)")
			}
			q.starredFirst = v == "true"
		default:
			return nil, taErr("starred_first must be true or false")
		}
	}
	if v, ok, serr := taSingle("task", vals["task"]); serr != nil {
		return nil, serr
	} else if ok {
		n, perr := strconv.ParseInt(v, 10, 64)
		if perr != nil || n <= 0 {
			return nil, taErr("task must be a task number")
		}
		q.task = n
	}
	if raw := vals["tag"]; len(raw) > 0 {
		tags, terr := taMulti("tag", raw, nil)
		if terr != nil {
			return nil, terr
		}
		for _, t := range tags {
			norm, ok := board.NormalizeArtifactTag(t)
			if !ok {
				return nil, taErr("tag %q is not a tag (1 to %d letters, digits, spaces or hyphens)", t, board.MaxArtifactTagLen)
			}
			q.tags = append(q.tags, norm)
		}
	}
	if v, ok, serr := taSingle("goal", vals["goal"]); serr != nil {
		return nil, serr
	} else if ok {
		n, perr := strconv.ParseInt(v, 10, 64)
		if perr != nil || n <= 0 {
			return nil, taErr("goal must be a goal number")
		}
		q.goal = n
	}
	if q.since, err = taTime("since", vals["since"]); err != nil {
		return nil, err
	}
	if q.until, err = taTime("until", vals["until"]); err != nil {
		return nil, err
	}
	// The calendar filter (task #25812): from and to are inclusive days in the person's zone (tz); they are since and until, cut at the day's edges, so a list asked
	// for a day holds what the month's count for that day says. A month (calendar) holds the window and the reply counts its days.
	cm, cw, cerr := calday.Parse(vals)
	if cerr != nil {
		return nil, taErr("%s", cerr.Error())
	}
	if cm != nil || cw != nil {
		if q.since != nil || q.until != nil {
			return nil, taErr("from, to and calendar are days: not with since or until")
		}
		if cm != nil {
			q.month, cw = cm, &cm.Window
		}
		if cw.HasAfter() {
			t := cw.After
			q.since = &t
		}
		if cw.HasBefore() {
			t := cw.Before
			q.until = &t
		}
	}
	if v, ok, serr := taSingle("sort", vals["sort"]); serr != nil {
		return nil, serr
	} else if ok {
		if !validTeamArtifactSort(v) {
			return nil, taErr("unknown sort %s (one of %s)", v, strings.Join(teamArtifactSorts, ", "))
		}
		q.sortName = v
	}
	if v, ok, serr := taSingle("versions", vals["versions"]); serr != nil {
		return nil, serr
	} else if ok {
		if v != "newest" && v != "all" {
			return nil, taErr("versions is newest or all")
		}
		q.collapse = v == "newest"
	}
	// What a cursor is tied to: every filter and the sort (not limit, offset or the cursor itself).
	fp := sha256.New()
	fmt.Fprintf(fp, "%s|%v|%v|%v|%v|%v|%v|%v|%v|%v|%v|%v|%v|%s|%s|%v|%v|%v", q.q, q.kinds, q.origins, q.by, q.boards, q.kept, q.starred, q.task, q.goal, q.tags, q.since, q.until, q.collapse, q.sortName, vals.Get("session_id"), q.read, q.muted, q.waiting)
	fmt.Fprintf(fp, "|sf=%v", q.starredFirst)
	fmt.Fprintf(fp, "|dg=%v", sortedDigestKeys(q.digests))
	if scope := vals.Get(crossTeamScopeParam); scope != "" { // the cross-team list: its cursors are its own (a team route's is refused there) and tied to the teams asked for
		fmt.Fprintf(fp, "|%s|%v", scope, vals["team"])
	}
	q.finger = hex.EncodeToString(fp.Sum(nil))[:16]
	if v, ok, serr := taSingle("cursor", vals["cursor"]); serr != nil {
		return nil, serr
	} else if ok {
		c, cerr := decodeTeamArtifactCursor(v)
		if cerr != nil {
			return nil, taErr("cursor is not one this server gave")
		}
		if c.Sort != q.sortName || c.Finger != q.finger {
			return nil, taErr("cursor was made for other filters or another sort")
		}
		if len(vals["offset"]) > 0 {
			return nil, taErr("give a cursor or an offset, not both")
		}
		q.cursor = c
	}
	return q, nil
}

func decodeTeamArtifactCursor(s string) (*teamArtifactCursor, error) {
	if len(s) > 1024 {
		return nil, errors.New("long")
	}
	raw, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return nil, err
	}
	var c teamArtifactCursor
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil, err
	}
	if c.ID == "" || c.Finger == "" {
		return nil, errors.New("bad")
	}
	return &c, nil
}

func (c teamArtifactCursor) encode() string {
	raw, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(raw)
}

// teamArtifactKind: image, pdf, text or other, from the media type.
func teamArtifactKind(mediaType string) string {
	mt := strings.ToLower(strings.TrimSpace(strings.SplitN(mediaType, ";", 2)[0]))
	switch {
	case strings.HasPrefix(mt, "image/"):
		return "image"
	case mt == "application/pdf":
		return "pdf"
	case strings.HasPrefix(mt, "text/"), mt == "application/json", mt == "application/xml", mt == "application/yaml", mt == "application/x-yaml",
		mt == "application/javascript", strings.HasSuffix(mt, "+json"), strings.HasSuffix(mt, "+xml"):
		return "text"
	}
	return "other"
}

// teamArtifactOrigin: where a row came from. A coral://artifacts link the team never uploaded is "unlisted".
func teamArtifactOrigin(it teamArtifact) string {
	if it.Provenance == provenanceUnverified {
		return "unlisted"
	}
	switch it.Source {
	case "upload", "shared", "received":
		return it.Source
	}
	return "task"
}

func teamArtifactMatchesBoard(it teamArtifact, boards []string) bool {
	for _, where := range []string{it.SharedTo, it.ReceivedFrom, it.FromBoard} {
		if where == "" {
			continue
		}
		w := strings.ToLower(where)
		bare := w
		if i := strings.LastIndex(w, "/"); i >= 0 {
			bare = w[i+1:]
		}
		for _, b := range boards {
			if b == w || b == bare {
				return true
			}
		}
	}
	return false
}

func parseArtifactTime(s string) (time.Time, bool) {
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

// cheapMatch applies the filters that need no file system: origin, by, board, kept and the time range.
func (q *teamArtifactQuery) cheapMatch(it teamArtifact, kept map[string]bool, starred map[string]starInfo) bool {
	if len(q.origins) > 0 {
		o, ok := teamArtifactOrigin(it), false
		for _, w := range q.origins {
			ok = ok || w == o
		}
		if !ok {
			return false
		}
	}
	if len(q.by) > 0 {
		ok := false
		for _, who := range []string{ptrOr(it.ProducedBy), it.SentBy} {
			for _, b := range q.by {
				ok = ok || (who != "" && strings.ToLower(who) == b)
			}
		}
		if !ok {
			return false
		}
	}
	if len(q.teams) > 0 {
		in := false
		for _, t := range q.teams {
			in = in || t == it.BoardID || t == it.Team
		}
		if !in {
			return false
		}
	}
	if len(q.boards) > 0 && !teamArtifactMatchesBoard(it, q.boards) {
		return false
	}
	if len(q.digests) > 0 && !q.digests[artifactStoreID(it)] {
		return false // exactly the files asked for (#13971): a row with no stored object has no digest and never matches
	}
	if q.task != 0 && it.TaskID != q.task {
		return false
	}
	if q.goal != 0 && (it.GoalID == nil || *it.GoalID != q.goal) {
		return false
	}
	if len(q.tags) > 0 && !hasAnyTag(it.Tags, q.tags) && !(it.NewComments > 0 && hasAnyTag([]string{tagNewComments}, q.tags)) && !(hasAnyTag([]string{"for review"}, q.tags) && decidedWithNews(it.Tags, it.NewComments)) {
		return false // the tag "new comments" is not stored: it matches the rows the Operator's list says have news (#12026); and the list tagged "for review" also holds the decided files that have news, so the page reads one list (#12097)
	}
	if !q.stateLater && !q.attentionMatch(it) {
		return false
	}
	if q.kept != nil {
		isKept := it.managed != "" && kept[it.managed]
		if isKept != *q.kept {
			return false
		}
	}
	if q.starred != nil {
		_, isStarred := starOf(starred, it.BoardID, it.managed)
		if isStarred != *q.starred {
			return false
		}
	}
	if q.since != nil || q.until != nil {
		when := it.CreatedAt
		if it.ReviewSentAt != "" {
			when = it.ReviewSentAt // a file waiting for review is as old as its review: "waiting longer than X" counts from when it was sent (#13231)
		}
		t, ok := parseArtifactTime(when)
		if !ok {
			return false
		}
		if q.since != nil && t.Before(*q.since) {
			return false
		}
		if q.until != nil && !t.Before(*q.until) {
			return false
		}
	}
	return true
}

func ptrOr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// textMatch matches every query word, in any order, across the visible artifact fields.
// Callers redact Hub-visible rows before matching, so hidden words cannot affect results.
func (q *teamArtifactQuery) textMatch(it teamArtifact) bool {
	words := strings.Fields(strings.ToLower(q.q))
	if len(words) == 0 {
		return true
	}
	fields := []string{it.Name, it.TaskTitle, it.GoalTitle, it.ReviewQuestion, it.Team, ptrOr(it.ProducedBy), it.Uploader, it.Role, it.SentBy, it.SharedTo, it.ReceivedFrom, it.FromBoard, it.MediaType}
	fields = append(fields, it.AlsoReceivedFrom...)
	for i, f := range fields {
		fields[i] = strings.ToLower(f)
	}
	for _, word := range words {
		matched := false
		for _, f := range fields {
			if strings.Contains(f, word) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func (q *teamArtifactQuery) kindMatch(it teamArtifact) bool {
	if len(q.kinds) == 0 {
		return true
	}
	k := teamArtifactKind(it.MediaType)
	for _, w := range q.kinds {
		if w == k {
			return true
		}
	}
	return false
}

// attentionMatch is the waiting, muted and read filters on one row: what the Operator's own attention says of it.
func (q *teamArtifactQuery) attentionMatch(it teamArtifact) bool {
	if q.waiting != nil && needsYouFileV(it.Tags, it.NewComments, q.newVersion[attentionKey(it.BoardID, artifactStoreID(it))]) != *q.waiting {
		return false
	}
	if q.muted != nil && it.Muted != *q.muted {
		return false // Muted is set only on the Operator's own read (attachArtifactKinds): for anyone else no row is muted
	}
	if q.read != nil && artifactIsReadV(it, q.newVersion[attentionKey(it.BoardID, artifactStoreID(it))]) != *q.read {
		return false
	}
	return true
}

// attentionOfNewest keeps the versions of the files whose NEWEST version passes the waiting, muted and read filters (task #29338). With versions=newest a file is one row, its newest version, and the list shows that
// row's state: the count of what waits has to judge the same row. Filtering the versions first and collapsing after counted a file as waiting for an older version still tagged for review and unread
// ("1 unread, 8 in the list" over eight read rows). The newest is chosen among the rows that passed every other filter, as collapseVersions does for the list; a row with no file key is its own file.
func (q *teamArtifactQuery) attentionOfNewest(set []teamArtifact) []teamArtifact {
	keys := make([]string, len(set))
	newest := map[string]int{}
	for i := range set {
		k := artifactVersionKey(&set[i])
		keys[i] = k
		if k == "" {
			continue
		}
		if j, ok := newest[k]; !ok || newerVersion(set[i], set[j]) {
			newest[k] = i
		}
	}
	pass := func(it teamArtifact) bool {
		return q.attentionMatch(it) && !(q.waiting != nil && *q.waiting && !it.Available) // a file that waits is one the Operator can open: its stored file is there
	}
	out := set[:0:0]
	for i, it := range set {
		own := it
		if k := keys[i]; k != "" {
			own = set[newest[k]]
		}
		if pass(own) {
			out = append(out, it)
		}
	}
	return out
}

// needsEnrichment: the name (a digest-named object takes its sidecar's name), the type and the size of managed files come from the
// store, so searching, kind and the name and size sorts read each candidate's sidecar and stat its blob (never its bytes).
func (q *teamArtifactQuery) needsEnrichment() bool {
	return q.q != "" || len(q.kinds) > 0 || (q.waiting != nil && *q.waiting) || q.sortName == "name" || q.sortName == "name_desc" || q.sortName == "size" || q.sortName == "size_asc" || q.sortName == "type" || q.sortName == "type_desc" || q.sortName == "tags" || q.sortName == "tags_desc" // the text sorts read the shown text: through the Hub they are redacted before they sort (redactItemForTunnel)
}

func finishTeamArtifactName(it *teamArtifact) {
	if digestLikeName.MatchString(it.Name) || strings.TrimSpace(it.Name) == "" {
		if it.TaskID == 0 {
			it.Name = "Uploaded artifact"
		} else {
			it.Name = fmt.Sprintf("Task #%d artifact", it.TaskID)
		}
	}
}

// shownRedactor is the redactor the connector uses for Coral Hub, the keyword rules included (#5172: matching must agree with what the reply shows);
// a variable so a test can make it fail.
var shownRedactor = func() redact.Redactor { return secrets.HubRedactor(keywordsOn) }

// shownText is what a viewer through Coral Hub sees of s: the connector's own rules (secrets.HubRedactor) applied. A text that cannot be
// checked is treated as hidden, never matched raw.
func shownText(s string) string {
	if s == "" {
		return s
	}
	out, err := shownRedactor().Text([]byte(s))
	if err != nil {
		return ""
	}
	return string(out)
}

// redactItemForTunnel replaces every text a query matches, sorts or pages by with what the Hub viewer sees. Through Coral Hub the
// reply is redacted AFTER the handler has matched, so matching on the raw text would let q, by, board and the name sort tell a
// viewer what the redaction hides (a prefix at a time); matching on the shown text tells them nothing more than the reply does.
func redactItemForTunnel(it *teamArtifact) {
	it.Name, it.TaskTitle, it.MediaType = shownText(it.Name), shownText(it.TaskTitle), shownText(it.MediaType)
	it.GoalTitle = shownText(it.GoalTitle)
	it.ReviewQuestion, it.Team = shownText(it.ReviewQuestion), shownText(it.Team) // textMatch reads both (#13162's search): matched raw, q would find what the redaction hides, a prefix at a time
	if len(it.Tags) > 0 {
		tags := make([]string, len(it.Tags))
		for i, t := range it.Tags {
			tags[i] = shownText(t)
		}
		it.Tags = tags
	}
	it.Uploader, it.Role = shownText(it.Uploader), shownText(it.Role)
	it.SentBy, it.SharedTo, it.ReceivedFrom, it.FromBoard = shownText(it.SentBy), shownText(it.SharedTo), shownText(it.ReceivedFrom), shownText(it.FromBoard)
	if it.ProducedBy != nil {
		p := shownText(*it.ProducedBy)
		it.ProducedBy = &p
	}
	if len(it.AlsoReceivedFrom) > 0 {
		also := make([]string, len(it.AlsoReceivedFrom))
		for i, a := range it.AlsoReceivedFrom {
			also[i] = shownText(a)
		}
		it.AlsoReceivedFrom = also
	}
}

type artifactSortKey struct {
	At       string
	Name     string
	Size     int64
	Type     string // the type's word as the list shows it (artifactTypeWord, lowercase): the type sorts order by what a person reads (task #23301); a cursor carries it only for them
	Tags     string // the tags joined, the first words (the tags sorts)
	Uploader string
	Goal     string // the goal's title, lowercase (the goal sorts, #22417)
	Team     string // the team's name, lowercase (the team sorts)
	Status   string // the file's review state word (the status sorts)
	TaskID   int64
	Source   string
	Index    int
	ID       string
}

func keyOf(it teamArtifact) artifactSortKey { return keyOfP(&it) }

// tieHash is the digest the key's id is made of (hex of it, so the order of the digests is the order of the ids).
func tieHash(it *teamArtifact) [sha256.Size]byte {
	if it.tieSet && it.tieFor == it.BoardID {
		return it.tieSum // made when the list was put in order: a walk checks every row for every page
	}
	return tieHashOf(it)
}

func tieHashOf(it *teamArtifact) [sha256.Size]byte {
	if it.BoardID == "" {
		// The digest only reads the bytes: no copy of the id for each of the rows of a check (a walk of a big board checked 8 million of them, 2 GB of copies, task #26776).
		return sha256.Sum256(unsafe.Slice(unsafe.StringData(it.ID), len(it.ID)))
	}
	return sha256.Sum256([]byte(it.BoardID + "\x00" + it.ID)) // the cross-team list: one digest in two teams is two rows, in a total order
}

// keyOfP is keyOf for a row in a list: no copy of the row (a row is large, and a walk of a big board made a key of every row for every page).
func keyOfP(it *teamArtifact) artifactSortKey {
	size := int64(-1)
	if it.Size != nil {
		size = *it.Size
	}
	// The id is a tie-break only, and an external link's id is "uri:<the link>", which can hold a secret: the key (and so the cursor) holds its hash.
	sum := tieHash(it)
	return artifactSortKey{Goal: clipKey(strings.ToLower(strings.TrimSpace(it.GoalTitle)), cursorTextRunes), Team: clipKey(strings.ToLower(strings.TrimSpace(it.Team)), cursorTextRunes), Status: artifactStatusWord(it), Uploader: clipKey(strings.ToLower(artifactUploaderLabel(*it)), cursorTextRunes), At: listedAt(it), Name: clipKey(strings.ToLower(it.Name), cursorTextRunes), Size: size, Type: strings.ToLower(artifactTypeWord(it.MediaType, it.Name)), Tags: clipKey(strings.Join(it.Tags, " "), 64), TaskID: it.TaskID, Source: it.Source, Index: it.index, ID: hex.EncodeToString(sum[:])}
}

// listedAt is the time a row sorts by in the date orders: when it was sent for review while it waits for one, else when it was made. A file uploaded
// a while ago and sent for review now is new to the Operator: the 50-row first page Needs you reads holds it, not page 2 behind More (task #26214, the
// Operator's phone through the Hub). The calendar and since/until already count a waiting file from its review (#13231); ReviewSentAt is set only while the tag is on.
func listedAt(it *teamArtifact) string {
	if it.ReviewSentAt != "" {
		return it.ReviewSentAt
	}
	return it.CreatedAt
}

// sortedByKey is set in the order of sortName with each row's key made once: the comparison made two keys (a hash, a lower-casing, a copy of two large rows) for every pair, 20,000 rows' worth of them for every
// read of the cross-team list (#20396). The sort is stable, as it was.
func sortedByKey(set []teamArtifact, sortName string) []teamArtifact {
	type keyed struct {
		key artifactSortKey
		i   int
	}
	ks := make([]keyed, len(set))
	for i := range set {
		ks[i] = keyed{keyOfP(&set[i]), i}
	}
	sort.SliceStable(ks, func(a, b int) bool { return artifactAfter(sortName, ks[b].key, ks[a].key) })
	out := make([]teamArtifact, len(set))
	for n, k := range ks {
		out[n] = set[k.i]
	}
	return out
}

// newestAfter: a comes after b in the plain list's order (newest first; ties by task id, source, position, then id, so it is total).
func newestAfter(a, b artifactSortKey) bool {
	switch {
	case a.At != b.At:
		return a.At < b.At
	case a.TaskID != b.TaskID:
		return a.TaskID < b.TaskID
	case a.Source != b.Source:
		return a.Source > b.Source
	case a.Index != b.Index:
		return a.Index > b.Index
	}
	return a.ID > b.ID
}

// artifactAfter: a sorts after b in the order of sortName. Every order falls back to the plain list's, so sort=newest is the plain
// list's order and the others are stable inside equal values.
func artifactAfter(sortName string, a, b artifactSortKey) bool {
	switch sortName {
	case "oldest":
		return newestAfter(b, a)
	case "name":
		if a.Name != b.Name {
			return a.Name > b.Name
		}
	case "name_desc":
		if a.Name != b.Name {
			return a.Name < b.Name
		}
	case "size":
		if a.Size != b.Size {
			return a.Size < b.Size // largest first; rows with no size (-1) last
		}
	case "size_asc":
		if a.Size != b.Size {
			if a.Size < 0 || b.Size < 0 {
				return a.Size < 0 // rows with no size are last in both directions
			}
			return a.Size > b.Size // smallest first
		}
	case "type", "type_desc":
		if a.Type != b.Type {
			return wordAfter(sortName == "type_desc", a.Type, b.Type)
		}
	case "uploader", "uploader_desc":
		if a.Uploader != b.Uploader {
			return wordAfter(sortName == "uploader_desc", a.Uploader, b.Uploader)
		}
	case "goal", "goal_desc":
		if a.Goal != b.Goal {
			return wordAfter(sortName == "goal_desc", a.Goal, b.Goal)
		}
	case "team", "team_desc":
		if a.Team != b.Team {
			return wordAfter(sortName == "team_desc", a.Team, b.Team)
		}
	case "status", "status_desc":
		if a.Status != b.Status { // "" (not in review) is a state like the others, first when A to Z and last when Z to A: a list of one waiting file and three others reads differently each way (task #23301)
			if sortName == "status_desc" {
				return a.Status < b.Status
			}
			return a.Status > b.Status
		}
	case "tags", "tags_desc":
		if a.Tags != b.Tags {
			return wordAfter(sortName == "tags_desc", a.Tags, b.Tags)
		}
	}
	return newestAfter(a, b)
}

// artifactStatusWord is the word the status sorts order by: the Operator's decision on the file when there is one (its state), "waiting" while the file
// carries the tag "for review" and has none, and "" (last in both directions) for a file that is not in review.
func artifactStatusWord(it *teamArtifact) string {
	if it.Review != nil && it.Review.State != "" {
		return strings.ToLower(it.Review.State)
	}
	if hasAnyTag(it.Tags, []string{"for review"}) {
		return "waiting"
	}
	return ""
}

// wordAfter: a comes after b in a text order (A to Z, Z to A when desc); a row with no text is last in both directions.
func wordAfter(desc bool, a, b string) bool {
	if a == "" || b == "" {
		return a == ""
	}
	if desc {
		return a < b
	}
	return a > b
}

// cursorTextRunes is how much of a name or an uploader's label is a sort key: the cursor carries it, and a cursor is at most 1024 bytes of unpadded base64url (the Hub passes nothing else, #13161): a name of 900 characters
// (a task result's, not an upload's, which is at most 255) made a cursor of 1456 that the route then refused on its way back, ending the paging at page 1. Names alike in their first 128 characters tie and fall to the
// next tie-break, in the sort as in the cursor, so a page continues exactly where the last one ended.
const cursorTextRunes = 128

// clipKey keeps the first n runes of a sort key's text: the cursor carries it, and a cursor is short.
func clipKey(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

// teamArtifactSelection is one page of a query over a collected list.
type teamArtifactSelection struct {
	page         []teamArtifact
	total        int                             // the rows the filters matched
	start        int                             // where the page starts in them
	hasMore      bool                            // another page follows
	next         string                          // its cursor ("" when none)
	tags         map[string]int                  // the tag words of the whole list, with their counts (the Tag filter's choices)
	starredTotal int                             // starred_first: the starred series the filters matched, before paging (#13910)
	facets       map[string][]artifactFacetValue // facets=: the distinct values of the matching set (#13172), nil when none were asked for
	days         map[string]int                  // calendar=: the files each day of the month holds; nothing else is set
}

// selectTeamArtifacts filters, sorts and pages items (the collected, merged list) by q: the one rule behind a team's list and the cross-team list.
func (h *BoardHandler) selectTeamArtifacts(r *http.Request, items []teamArtifact, limit, offset int, q *teamArtifactQuery) (*teamArtifactSelection, error) {
	var kept map[string]bool
	if q.kept != nil {
		var err error
		if kept, err = h.bs.KeptArtifactIDs(r.Context()); err != nil {
			return nil, err
		}
	}
	if q.waiting != nil || q.read != nil { // the person's own opened versions decide what still waits for them and what is read, before the page is cut (#13959)
		q.newVersion = h.newVersionUnopened(r, "", items)
	}
	var follow map[string]starInfo
	if starVisible(r) { // the Operator's own attention: an agent's token and a Hub caller that is not the owner see no bookmark, and a starred filter finds none
		times, err := h.bs.StarredArtifactTimes(r.Context(), openedPersonKey(r)) // a small set: read for every list, the rows say whether they are starred
		switch {
		case err != nil && q.starred != nil:
			return nil, err // the Starred view cannot be answered without it
		case err != nil:
			times = map[string]string{} // a star is a bookmark: the list still answers, its rows unstarred
		}
		follow = starFollowIf(h.coralDir, times, q.crossTeam)
	} else {
		follow = map[string]starInfo{}
	}
	starred := follow
	dir := h.artifactObjectDir()
	tunneled := cloud.Tunneled(r)
	if tunneled {
		for i := range items {
			redactItemForTunnel(&items[i])
		}
	}
	counts := teamTagCounts(items) // over the whole list, as the Tag filter offers its words (after redaction for a Hub viewer)
	if q.collapse {
		counts = teamTagCountsByFile(items) // files, not versions (#11700)
	}
	// filtered is the matching set of a query (qq): the cheap filters, then the ones that need each file's sidecar (search, kind). The facets run it again with one filter left out.
	// A file's sidecar is read (its name, type and size) once however many of the passes want it: the list and each facet are separate passes over a changing set of files, and the search and the kind test are the same for a file in all of them (#13378).
	type enrichedRow struct {
		it teamArtifact
	}
	memo := map[int]enrichedRow{}
	var filtered func(qq *teamArtifactQuery) ([]teamArtifact, bool)
	filtered = func(qq *teamArtifactQuery) (set []teamArtifact, enriched bool) {
		if qq.collapse && !qq.stateLater && (qq.waiting != nil || qq.muted != nil || qq.read != nil) {
			inner := *qq
			inner.stateLater = true
			set, enriched = filtered(&inner)
			return qq.attentionOfNewest(set), enriched
		}
		needs := qq.needsEnrichment()
		for i, it := range items {
			if !qq.cheapMatch(it, kept, starred) {
				continue
			}
			if !needs {
				if set == nil { // the rows that match are counted once, so the set is made at its size and not grown by appending (task #26142)
					n := 0
					for j := range items {
						if qq.cheapMatch(items[j], kept, starred) {
							n++
						}
					}
					set = make([]teamArtifact, 0, n)
				}
				set = append(set, it)
				continue
			}
			enriched = true
			e, ok := memo[i]
			if !ok {
				e.it = it
				teamArtifactEnrichments.Add(1)
				enrichTeamArtifact(&e.it, dir)
				finishTeamArtifactName(&e.it)
				if tunneled {
					redactItemForTunnel(&e.it) // the sidecar's name and type are new text
				}
				memo[i] = e
			}
			if qq.textMatch(e.it) && qq.kindMatch(e.it) && !(!qq.stateLater && qq.waiting != nil && *qq.waiting && !e.it.Available) { // a file that waits is one the Operator can open: its stored file is there
				set = append(set, e.it)
			}
		}
		return set, enriched
	}
	// A list with no text match, kind filter, name-like sort, facets or collapse (the Operator's walk of the for-review tag, a page after a page) keeps the matching rows as positions in items: a copy of every matching row, for every page of a
	// big board, was 20,000 rows allocated 400 times (#13614: the walk at the 50 cap). Only the page's own rows are copied out below. Facets (#13172) need the matching set (and a set per facet) as rows: they take the copying path.
	pinMode := q.crossTeam && (q.starredFirst || (q.starred != nil && *q.starred)) // a pinned list shows each starred series once, at its newest version (#13910)
	fast := !q.needsEnrichment() && !q.collapse && !pinMode && len(q.facets) == 0 && q.month == nil
	var set []teamArtifact
	var idx []int
	enriched := false
	if fast {
		for i := range items {
			if q.cheapMatch(items[i], kept, starred) {
				idx = append(idx, i)
			}
		}
	} else {
		set, enriched = filtered(q)
	}
	var facets map[string][]artifactFacetValue
	var collapsedSet []teamArtifact // the collapse of the list's own rows, when a facet needed it
	if len(q.facets) > 0 {
		facets = map[string][]artifactFacetValue{}
		for _, f := range q.facets {
			qq := *q
			own := set
			switch f {
			case "by":
				if len(qq.by) > 0 {
					qq.by = nil
					own, _ = filtered(&qq)
				}
			case "team":
				if len(qq.teams) > 0 {
					qq.teams = nil
					own, _ = filtered(&qq)
				}
			case "goal":
				if qq.goal != 0 {
					qq.goal = 0
					own, _ = filtered(&qq)
				}
			}
			if q.collapse {
				if len(own) > 0 && len(set) > 0 && &own[0] == &set[0] && len(own) == len(set) { // the facet reads the list itself: the files of it are made once, for the facet and for the list (task #26142: a copy and a collapse of every row, twice)
					if collapsedSet == nil {
						collapsedSet = collapseVersions(append([]teamArtifact(nil), set...))
					}
					own = collapsedSet
				} else {
					own = collapseVersions(append([]teamArtifact(nil), own...)) // files, not versions, as the totals say
				}
			}
			facets[f] = artifactFacetOf(f, own)
		}
	}
	if q.collapse {
		if collapsedSet != nil {
			set = collapsedSet // the same collapse of the same rows, already made for a facet (the facets only read it)
		} else {
			set = collapseVersions(set) // after the filters: a version that matches stands for its file, as Needs you does (#11700)
		}
	}
	if pinMode { // one row per starred series: its newest version; the older versions of a starred series are the same document
		kept := set[:0] // in place: the set is this request's own (a collapse or a filter made it), and nothing reads the rows it drops
		for _, it := range set {
			if info, ok := starOf(follow, it.BoardID, it.managed); ok && !info.Latest {
				continue
			}
			kept = append(kept, it)
		}
		set = kept
	}
	if q.month != nil { // the calendar: the day of each file the list would hold, the time its row shows
		days := map[string]int{}
		for _, it := range set {
			when := it.CreatedAt
			if it.ReviewSentAt != "" {
				when = it.ReviewSentAt
			}
			if t, ok := parseArtifactTime(when); ok && q.month.Contains(t) {
				days[q.month.DayOf(t)]++
			}
		}
		return &teamArtifactSelection{days: days}, nil
	}
	n := len(set)
	if fast {
		n = len(idx)
	}
	rowAt := func(i int) *teamArtifact {
		if fast {
			return &items[idx[i]]
		}
		return &set[i]
	}
	// The plain orders (newest, oldest) differ by the date, task, source and place before the id, whose key is a hash: two rows that differ in those are compared without hashing (a walk checked every row of a
	// 20,000 row list for every page); equal there, the whole key decides, as before.
	plain := q.sortName == "" || q.sortName == "newest" || q.sortName == "oldest"
	tuple := func(it *teamArtifact) artifactSortKey {
		return artifactSortKey{At: listedAt(it), TaskID: it.TaskID, Source: it.Source, Index: it.index}
	}
	var tiePrev [sha256.Size]byte
	var tiePrevRow *teamArtifact
	outOfOrder := func(prev, next *teamArtifact) bool {
		if plain {
			if a, b := tuple(prev), tuple(next); a != b {
				return artifactAfter(q.sortName, a, b)
			}
			// Equal there (files sent for review in one clock tick, as on Windows): the digests decide, as the key's id does, without making the whole key of both rows (a walk of 20,000 rows made 8 GB of them, task #26776).
			ha, hb := tiePrev, tieHash(next)
			if tiePrevRow != prev { // the row above was the one below in the last check: its digest is kept, one per row and not two
				ha = tieHash(prev)
			}
			tiePrev, tiePrevRow = hb, next
			if c := bytes.Compare(ha[:], hb[:]); q.sortName == "oldest" {
				return c < 0
			} else {
				return c > 0
			}
		}
		return artifactAfter(q.sortName, keyOfP(prev), keyOfP(next))
	}
	inOrder := true // the list is kept newest first: a walk of its pages finds it in order, and does not sort 20,000 rows for every page (#13522); each row's key is made once for the check
	if n > 1 {
		for i := 1; i < n && inOrder; i++ {
			if outOfOrder(rowAt(i-1), rowAt(i)) { // the comparator's own test (less(i, i-1)): this row would sort before the one above it
				inOrder = false
			}
		}
	}
	if !inOrder && fast { // out of order: the sort below needs the rows themselves (the rare case)
		set = make([]teamArtifact, 0, len(idx))
		for _, i := range idx {
			set = append(set, items[i])
		}
		fast, idx = false, nil
	}
	if !inOrder {
		set = sortedByKey(set, q.sortName)
	}
	if !fast {
		n = len(set)
	}
	pinned := 0
	if pinMode && q.starredFirst { // the starred series first, the newest star first, then everything else in the order asked for; paged by position, which the cursor carries
		// One list made once, the pins first and then the rest in their order (task #26142: the rest grew by appending, 20,000 rows of 784 bytes copied at each doubling).
		isPin := make([]bool, len(set))
		for i := range set {
			if info, ok := starOf(follow, set[i].BoardID, set[i].managed); ok && info.Latest {
				isPin[i] = true
				pinned++
			}
		}
		ordered := make([]teamArtifact, 0, len(set))
		for i := range set {
			if isPin[i] {
				ordered = append(ordered, set[i])
			}
		}
		pins := ordered[:pinned]
		sort.SliceStable(pins, func(i, j int) bool {
			a, _ := starOf(follow, pins[i].BoardID, pins[i].managed)
			b, _ := starOf(follow, pins[j].BoardID, pins[j].managed)
			return a.At > b.At
		})
		for i := range set {
			if !isPin[i] {
				ordered = append(ordered, set[i])
			}
		}
		set = ordered
	}
	sel := &teamArtifactSelection{total: n, tags: counts, facets: facets, starredTotal: pinned}
	start := offset
	if q.cursor != nil && q.starredFirst {
		start = q.cursor.Index // the pinned order is not a sort order: the cursor is a position in it
	} else if q.cursor != nil {
		ck := artifactSortKey{Goal: q.cursor.Word, Team: q.cursor.Word, Status: q.cursor.Word, At: q.cursor.At, Name: q.cursor.Name, Size: q.cursor.Size, Type: q.cursor.Type, Tags: q.cursor.Tags, Uploader: q.cursor.Uploader, TaskID: q.cursor.TaskID, Source: q.cursor.Source, Index: q.cursor.Index, ID: q.cursor.ID}
		start = sort.Search(n, func(i int) bool { return artifactAfter(q.sortName, keyOfP(rowAt(i)), ck) })
	}
	if start > n {
		start = n
	}
	end := start + limit
	if end > n {
		end = n
	}
	sel.start = start
	sel.hasMore = end < n
	if fast {
		sel.page = make([]teamArtifact, 0, end-start) // this page's own rows: the list they come from is the kept one
		for _, i := range idx[start:end] {
			sel.page = append(sel.page, items[i])
		}
	} else {
		sel.page = set[start:end]
	}
	if !enriched {
		for i := range sel.page {
			enrichTeamArtifact(&sel.page[i], dir)
			finishTeamArtifactName(&sel.page[i])
			if tunneled {
				redactItemForTunnel(&sel.page[i])
			}
		}
	}
	for i := range sel.page {
		_, sel.page[i].Starred = starOf(starred, sel.page[i].BoardID, sel.page[i].managed)
		if q.crossTeam && sel.page[i].Starred { // the star-following fields, on the owner-only cross-team list alone (#13910)
			if info, ok := starOf(follow, sel.page[i].BoardID, sel.page[i].managed); ok {
				sel.page[i].StarredAt, sel.page[i].SeriesID = info.At, info.Series
				if info.Latest {
					sel.page[i].EarlierDigests = info.Earlier
				}
			}
		}
	}
	if sel.page == nil {
		sel.page = []teamArtifact{}
	}
	if sel.hasMore && len(sel.page) > 0 {
		k := keyOf(sel.page[len(sel.page)-1])
		if q.sortName != "name" && q.sortName != "name_desc" {
			k.Name = "" // only the name sorts compare names: a cursor carries no text it does not need
		}
		if q.sortName != "type" && q.sortName != "type_desc" {
			k.Type = ""
		}
		if q.sortName != "tags" && q.sortName != "tags_desc" {
			k.Tags = ""
		}
		if q.sortName != "uploader" && q.sortName != "uploader_desc" {
			k.Uploader = ""
		}
		word := ""
		switch q.sortName {
		case "goal", "goal_desc":
			word = k.Goal
		case "team", "team_desc":
			word = k.Team
		case "status", "status_desc":
			word = k.Status
		}
		if q.starredFirst {
			k.Index = end
		}
		sel.next = teamArtifactCursor{Word: word, Uploader: k.Uploader, Sort: q.sortName, Finger: q.finger, At: k.At, Name: k.Name, Size: k.Size, Type: k.Type, Tags: k.Tags, TaskID: k.TaskID, Source: k.Source, Index: k.Index, ID: k.ID}.encode()
	}
	return sel, nil
}

// queryTeamArtifacts answers a query over items (the collected, merged list). It writes the reply.
func (h *BoardHandler) queryTeamArtifacts(w http.ResponseWriter, r *http.Request, project string, items []teamArtifact, truncated bool, limit, offset int, sessionFilter string, q *teamArtifactQuery, artifactsRev uint64) {
	all := len(items)
	if q != nil && q.collapse {
		all = fileCount(items) // the unfiltered total counts files, not versions (#11700)
	}
	sel, err := h.selectTeamArtifacts(r, items, limit, offset, q)
	if err != nil {
		errInternalServer(w, "could not list artifacts")
		return
	}
	if sel.days != nil {
		writeArtifactDays(w, r, q, sel, truncated)
		return
	}
	h.addWaitsOnThis(r, project, sel.page)
	h.attachSeriesVersions(sel.page, project)
	h.attachDropboxURLs(r, sel.page)
	resp := map[string]any{
		"artifacts_rev": artifactsRev,
		"project":       project, "artifacts": sel.page, "limit": limit, "offset": sel.start,
		"has_more": sel.hasMore, "truncated": truncated, "total": sel.total, "all": all,
	}
	if sel.next != "" {
		resp["next_cursor"] = sel.next
	}
	if len(sel.tags) > 0 {
		resp["tag_counts"] = sel.tags
	}
	if sel.facets != nil {
		resp["facets"] = sel.facets
	}
	if sessionFilter != "" {
		resp["session_id"] = sessionFilter
	}
	writeJSON(w, http.StatusOK, resp)
}

// artifactVersionKey names the file a row is a version of: the same team, the same uploader (session and producer) and the same name, as Needs you groups them (#11533, #11539). "" for a row that is
// nobody's version: a link rather than an upload, one with no uploader, or one named by its digest (a name that says nothing, so two of them are not one file). Each part is written with its length, so a '|' in a name
// or an id can't make two keys one. The row is read through a pointer: a row is large, and a list of 20,000 asks for a key of each of them several times (#20396).
func artifactVersionKey(it *teamArtifact) string {
	if it.managed == "" || it.Name == "" || (it.SessionID == nil && it.ProducedBy == nil) || digestLikeName.MatchString(it.Name) {
		return ""
	}
	session, producer := ptrOr(it.SessionID), ptrOr(it.ProducedBy)
	var b strings.Builder
	b.Grow(len(it.BoardID) + len(session) + len(producer) + len(it.Name) + 24)
	for _, part := range [4]string{it.BoardID, session, producer, it.Name} {
		b.WriteString(strconv.Itoa(len(part)))
		b.WriteByte(':')
		b.WriteString(part)
	}
	return b.String()
}

// newerVersion: a is a later upload than b (by time, then id, so it is total).
func newerVersion(a, b teamArtifact) bool {
	ta, oka := parseArtifactTime(a.CreatedAt)
	tb, okb := parseArtifactTime(b.CreatedAt)
	if oka && okb && !ta.Equal(tb) {
		return ta.After(tb)
	}
	if a.CreatedAt != b.CreatedAt && (!oka || !okb) {
		return a.CreatedAt > b.CreatedAt
	}
	return a.ID > b.ID
}

// fileCount is len(collapseVersions(items)) without making the rows: one for each file key, and one for each row that has none. A count
// is all the totals and the team refs need, and collapseVersions copies every row it keeps (784 bytes each; task #27649).
func fileCount(items []teamArtifact) int {
	seen := make(map[string]struct{}, len(items))
	keyless := 0
	for i := range items {
		k := artifactVersionKey(&items[i])
		if k == "" {
			keyless++
			continue
		}
		seen[k] = struct{}{}
	}
	return len(seen) + keyless
}

// collapseVersions makes the versions of one file one row: the newest, with EarlierVersions the number it stands for (#11700). The rows keep the order they came in; items is not changed.
func collapseVersions(items []teamArtifact) []teamArtifact {
	keys := make([]string, len(items)) // each row's key, made once (it was made three times a row)
	newest := map[string]int{}
	count := map[string]int{}
	for i := range items {
		k := artifactVersionKey(&items[i])
		keys[i] = k
		if k == "" {
			continue
		}
		count[k]++
		if j, ok := newest[k]; !ok || newerVersion(items[i], items[j]) {
			newest[k] = i
		}
	}
	earlier := map[string][]int{} // the positions of the older versions, not copies of their rows (a row is 784 bytes)
	for i, k := range keys {
		if k != "" && newest[k] != i {
			earlier[k] = append(earlier[k], i)
		}
	}
	out := make([]teamArtifact, 0, len(items))
	for i, it := range items {
		if k := keys[i]; k != "" {
			if newest[k] != i {
				continue
			}
			it.EarlierVersions = count[k] - 1
			if older := earlier[k]; len(older) > 0 {
				sort.SliceStable(older, func(a, b int) bool { return newerVersion(items[older[b]], items[older[a]]) }) // oldest first
				if len(older) > maxEarlierDigests {
					older = older[:maxEarlierDigests]
				}
				it.EarlierDigests = make([]string, len(older))
				for j, o := range older {
					it.EarlierDigests[j] = items[o].managed
				}
			}
		}
		out = append(out, it)
	}
	return out
}

// artifactUploaderLabel is the display/sort label; ownership alone does not identify the uploader.
func artifactUploaderLabel(it teamArtifact) string {
	if it.UploadedBy == uploadedByOwner {
		return "Operator"
	}
	if it.Role != "" {
		return it.Role
	}
	return it.Uploader
}

// artifactIsReadV is artifactIsRead for the person who is asking, version-aware (#13959): a file whose newer version they have not opened is not read, though the read tag is on it (that tag was set on an earlier version).
func artifactIsReadV(it teamArtifact, newVersion bool) bool {
	if it.NewComments > 0 || newVersion {
		return false
	}
	for _, t := range it.Tags {
		if t == "read" {
			return true
		}
	}
	return false
}

// artifactFacetValue is one choice of a facet: the value, how many files (versions without versions=newest) of the matching set have it, and a goal's number.
type artifactFacetValue struct {
	V  string `json:"v"`
	N  int    `json:"n"`
	ID int64  `json:"id,omitempty"`
}

// maxFacetValues is how many choices one facet answers: the most files first, then by name. A computer with more says so by the count of what is left out (the page's filter box still takes any word).
const maxFacetValues = 100

// artifactFacetOf counts the values of one facet over a set of rows, after the viewer's redaction (the set was redacted for a Hub viewer already).
func artifactFacetOf(facet string, set []teamArtifact) []artifactFacetValue {
	counts := map[string]*artifactFacetValue{}
	add := func(v string, id int64) {
		if v == "" {
			return
		}
		key := v
		if id != 0 {
			key = strconv.FormatInt(id, 10) + "\x00" + v
		}
		if c, ok := counts[key]; ok {
			c.N++
			return
		}
		counts[key] = &artifactFacetValue{V: v, N: 1, ID: id}
	}
	for _, it := range set {
		switch facet {
		case "by":
			if who := ptrOr(it.ProducedBy); who != "" {
				add(who, 0)
			} else {
				add(it.SentBy, 0)
			}
		case "team":
			add(it.Team, 0)
		case "goal":
			if it.GoalID != nil {
				add(it.GoalTitle, *it.GoalID)
			}
		}
	}
	out := make([]artifactFacetValue, 0, len(counts))
	for _, c := range counts {
		out = append(out, *c)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].N != out[j].N {
			return out[i].N > out[j].N
		}
		if out[i].V != out[j].V {
			return out[i].V < out[j].V
		}
		return out[i].ID < out[j].ID
	})
	if len(out) > maxFacetValues {
		out = out[:maxFacetValues]
	}
	return out
}

func hasFacet(list []string, f string) bool {
	for _, x := range list {
		if x == f {
			return true
		}
	}
	return false
}

// teamArtifactEnrichments counts the files whose sidecar a list query has read (a test seam: each file once per query, however many facets are asked, #13378).
var teamArtifactEnrichments atomic.Int64

// starFollowIf is the stars with their series followed on the cross-team list, and as plain digests everywhere else (the per-board list keeps its one-digest star).
func starFollowIf(coralDir string, times map[string]string, follow bool) map[string]starInfo {
	if follow && coralDir != "" {
		return starFollow(coralDir, times)
	}
	out := make(map[string]starInfo, len(times))
	for d, at := range times {
		out["|"+d] = starInfo{At: at, Latest: true}
	}
	return out
}

// maxDigestFilter is how many digests one list may ask for.
const maxDigestFilter = 20

// taDigests reads digest=<64 hex> (repeatable, or comma-separated) into the set asked for: each exactly 64 hex characters (case folded), at most maxDigestFilter of them, nothing else (#13971).
func taDigests(vals []string) (map[string]bool, error) {
	var out map[string]bool
	for _, v := range vals {
		for _, p := range strings.Split(v, ",") {
			p = strings.ToLower(strings.TrimSpace(p))
			if !objectNameRe.MatchString(p) {
				return nil, taErr("digest must be the 64 hex characters of a stored file")
			}
			if out == nil {
				out = map[string]bool{}
			}
			out[p] = true
			if len(out) > maxDigestFilter {
				return nil, taErr("digest has more than %d values", maxDigestFilter)
			}
		}
	}
	return out, nil
}

// sortedDigestKeys is the set in a fixed order, for the cursor's fingerprint.
func sortedDigestKeys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// artifactTypeWord is the word the list's Type column shows for a file (the dashboard's typeText in artifact_item.js, with its kind table in artifact_kinds.js): the type sorts order by it, not by the media type behind it (task #23301).
// The words artifactTypeWord looks up, built once: the function made these maps on every call, and keyOfP calls it for every row of a list.
var typeWordByMime = map[string]string{"text/markdown": "Markdown", "text/x-markdown": "Markdown", "text/html": "HTML", "application/xhtml+xml": "HTML", "application/json": "JSON", "application/pdf": "PDF", "text/plain": "Text", "text/csv": "CSV", "image/png": "PNG"}
var typeWordByPrefix = [][2]string{{"image/", "Image"}, {"audio/", "Audio"}, {"video/", "Video"}}
var kindByExt = map[string]string{"doc": "Word document", "docx": "Word document", "xls": "Excel spreadsheet", "xlsx": "Excel spreadsheet", "ppt": "PowerPoint presentation", "pptx": "PowerPoint presentation", "odt": "Document", "ods": "Spreadsheet", "odp": "Presentation", "zip": "ZIP archive", "pdf": "PDF"}
var kindByType = map[string]string{"msword": "doc", "vnd.openxmlformats-officedocument.wordprocessingml.document": "docx", "vnd.ms-excel": "xls", "vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx", "vnd.ms-powerpoint": "ppt", "vnd.openxmlformats-officedocument.presentationml.presentation": "pptx", "zip": "zip", "pdf": "pdf"}

func artifactTypeWord(mediaType, name string) string {
	mime := strings.ToLower(strings.TrimSpace(strings.SplitN(mediaType, ";", 2)[0]))
	if w, ok := typeWordByMime[mime]; ok {
		return w
	}
	for _, p := range typeWordByPrefix {
		if strings.HasPrefix(mime, p[0]) {
			return p[1]
		}
	}
	ln := strings.ToLower(name)
	for _, ext := range []string{".md", ".markdown", ".mdown"} {
		if strings.HasSuffix(ln, ext) {
			return "Markdown"
		}
	}
	if i := strings.LastIndex(ln, "."); i >= 0 && i < len(ln)-1 {
		if w, ok := kindByExt[ln[i+1:]]; ok {
			return w
		}
	}
	if w, ok := kindByExt[kindByType[strings.TrimPrefix(mime, "application/")]]; ok {
		return w
	}
	if strings.HasPrefix(mime, "text/") {
		return "Text"
	}
	return "File"
}

// writeArtifactDays answers calendar=YYYY-MM: {"calendar", "tz", "days": {"2026-12-08": 6}, "truncated"}, only the days with files (task #25812).
func writeArtifactDays(w http.ResponseWriter, r *http.Request, q *teamArtifactQuery, sel *teamArtifactSelection, truncated bool) {
	tz := r.URL.Query().Get("tz")
	if tz == "" {
		tz = "UTC"
	}
	writeJSON(w, http.StatusOK, map[string]any{"calendar": q.month.Name, "tz": tz, "days": sel.days, "truncated": truncated})
}
