package routes

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/secrets"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Comments on an artifact (#5176, phase 1). Routes under /api/artifacts/{id}/comments, id the artifact's 64-hex digest; every decision about who may do what is commentPolicy's, and who is
// asking is artifactCommentCaller's. Comment text is text: it is redacted when kept (a token pasted into a comment is not stored) and rendered by the client with textContent.

// ArtifactCommentsHubWriteSetting turns on commenting by Coral Hub viewers (off: they read). Until coral-hub settles a stable subject for its users (#5176) this stays off and the tunnel does
// not list the write routes.
const ArtifactCommentsHubWriteSetting = setreg.ArtifactCommentsHubWrite

const (
	maxCommentQuote   = 2 << 10 // bytes of the selected text
	maxCommentContext = 200     // bytes of prefix and of suffix
	maxCommentWrites  = 20      // writes per author a minute
)

var (
	commentBoardRe = routekit.CommentBoardRe
	// A text-like artifact: what the viewer shows as text. Only these take a comment pointing into the text; anything else (images, PDFs, archives, binaries) takes comments on the whole document (#11444).
	commentTextTypes = []string{"text/", "application/json", "application/xml", "application/yaml", "application/x-yaml", "application/javascript", "application/x-sh", "application/toml", "application/csv", "image/svg+xml"}
	commentTextExts  = map[string]bool{".md": true, ".markdown": true, ".txt": true, ".json": true, ".yaml": true, ".yml": true, ".toml": true, ".csv": true, ".log": true, ".go": true, ".js": true, ".ts": true,
		".py": true, ".rb": true, ".rs": true, ".java": true, ".c": true, ".h": true, ".cpp": true, ".sh": true, ".html": true, ".htm": true, ".css": true, ".xml": true, ".sql": true, ".diff": true, ".patch": true}
)

// commentAnchor is where a comment points: the selected text with a little context to tell repeats apart, and its lines when the client found them; Whole is a comment on the document.
type commentAnchor struct {
	Quote     string `json:"quote"`
	Prefix    string `json:"prefix,omitempty"`
	Suffix    string `json:"suffix,omitempty"`
	StartLine int    `json:"start_line,omitempty"`
	EndLine   int    `json:"end_line,omitempty"`
	Whole     bool   `json:"whole,omitempty"`
	// A comment on an agent's diff (#12536) also names its file, the side of the diff, and the state it was made on; Withheld is true when the lines could not be checked for secrets and are not kept.
	Path     string `json:"path,omitempty"`
	Side     string `json:"side,omitempty"`
	Base     string `json:"base,omitempty"`
	Withheld bool   `json:"withheld,omitempty"`
}

// commentLimiter allows each author maxCommentWrites writes in any minute, in memory; the table of authors is bounded so a stream of new identities cannot grow it.
type commentLimiter struct {
	mu   sync.Mutex
	seen map[string][]time.Time
}

func (l *commentLimiter) allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.seen == nil {
		l.seen = map[string][]time.Time{}
	}
	cut := now.Add(-time.Minute)
	kept := l.seen[key][:0]
	for _, t := range l.seen[key] {
		if t.After(cut) {
			kept = append(kept, t)
		}
	}
	if len(kept) >= maxCommentWrites {
		l.seen[key] = kept
		return false
	}
	if _, known := l.seen[key]; !known && len(l.seen) >= 4096 {
		for k, ts := range l.seen { // drop authors with nothing in the last minute
			if len(ts) == 0 || !ts[len(ts)-1].After(cut) {
				delete(l.seen, k)
			}
		}
		if len(l.seen) >= 4096 {
			return false
		}
	}
	l.seen[key] = append(kept, now)
	return true
}

// RegisterArtifactComments adds the comment routes.
func (h *SessionsHandler) RegisterArtifactComments(r chi.Router) {
	r.Get("/api/artifacts/{id}/comments", h.listArtifactComments)
	r.Post("/api/artifacts/{id}/comment-images", h.uploadCommentImage) // a person's picture for a comment (#11650)
	r.With(RefuseSignInLink).Post("/api/artifacts/{id}/comments", h.createArtifactComment)
	r.With(RefuseSignInLink).Patch("/api/artifacts/{id}/comments/{cid}", h.editArtifactComment)
	r.Delete("/api/artifacts/{id}/comments/{cid}", h.deleteArtifactComment)
	r.With(RefuseSignInLink).Post("/api/artifacts/{id}/comments/{cid}/send", h.sendArtifactComment)
	r.With(RefuseSignInLink).Post("/api/artifacts/{id}/comments/{cid}/reply", h.agentReplyArtifactComment)
	r.Post("/api/artifacts/{id}/comments/{cid}/resolve", h.resolveArtifactComment(true))
	r.Post("/api/artifacts/{id}/comments/{cid}/reopen", h.resolveArtifactComment(false))
	r.Put("/api/artifacts/{id}/comments/lock", h.lockArtifactComments(true))
	r.Delete("/api/artifacts/{id}/comments/lock", h.lockArtifactComments(false))
}

// commentView is one comment as the client sees it. Mine and the can* flags are for the UI only (the server decides again on every write).
type commentView struct {
	Deliveries []store.ArtifactCommentDelivery `json:"deliveries,omitempty"`
	AtS        *float64                        `json:"at_s,omitempty"`
	EndS       *float64                        `json:"end_s,omitempty"`
	QueuedFor  string                          `json:"queued_for,omitempty"` // the agent whose copy is held because it is busy (#14860): the person is told "Queued for <agent>", not "Sent to"
	SentTo     string                          `json:"sent_to,omitempty"`    // the agent the Operator's comment was sent to on its own (#11420): set only on the answer to the comment's creation
	// NotDelivered: why the Operator's comment reached no agent when it should have (#15034): the board is paused, the agent asleep, a rate limit, a failure. Set only on the answer to the comment's creation; the comment stands.
	NotDelivered string         `json:"not_delivered,omitempty"`
	ID           int64          `json:"id"`
	ArtifactID   string         `json:"artifact_id"`
	Board        string         `json:"board"`
	ParentID     *int64         `json:"parent_id"`
	Anchor       *commentAnchor `json:"anchor"`
	Body         string         `json:"body"`
	Author       commentAuthor  `json:"author"`
	CreatedAt    string         `json:"created_at"`
	EditedAt     *string        `json:"edited_at"`
	ResolvedBy   *commentAuthor `json:"resolved_by"`
	ResolvedAt   *string        `json:"resolved_at"`
	Deleted      bool           `json:"deleted"`
	Mine         bool           `json:"mine"`
	Can          commentCan     `json:"can"`
	// With ?series=1 only (#6459): the version the comment was written on, and for a comment of an EARLIER version, where its text stands in the version being read.
	Version       *int           `json:"version,omitempty"`
	FromVersion   *int           `json:"from_version,omitempty"`
	Carried       string         `json:"carried,omitempty"` // found, ambiguous, gone or unchecked
	CarriedAnchor *commentAnchor `json:"carried_anchor,omitempty"`
	// The owner's list only (#6462): the agents this thread was sent to. Never in a viewer's, an agent's or a Coral Hub answer.
	Asks []commentAskView `json:"asks,omitempty"`
	// The pictures a person attached (#11650), in the order sent: {hex, name, content_type}; drawn from /api/artifacts/{hex}/raw.
	Images []commentImage `json:"images,omitempty"`
}

// commentAskView is one agent asked into a thread: who, whether the ask is still open, and how many replies it has left.
type commentAskView struct {
	Agent   string `json:"agent"`
	Open    bool   `json:"open"`
	Replies int    `json:"replies"`
	// LimitReached: the agent has left all the replies it may until the Operator writes again (#15034): the thread says "The agent has reached its reply limit here".
	LimitReached bool `json:"limit_reached,omitempty"`
	// Seen: the agent has read the artifact's threads or replied (#11722): the thread says "seen by <agent>". Nudged: Coral reminded it to answer in the thread.
	Seen   bool `json:"seen"`
	Nudged bool `json:"nudged"`
	// Queued: the comment is held for this agent because it is busy (a turn or a task) and is posted when it is free (#14860): the thread says "Queued for <agent>, delivers when it's free".
	Queued bool `json:"queued,omitempty"`
	// ReadAt is when the agent first read the comment, as an RFC 3339 UTC time: the earlier of the comments-GET stamp and the board-read stamp (coral-board read of the message that delivered it) (#14130);
	// "" while neither is set. On the owner's list only, like the asks themselves.
	ReadAt string `json:"read_at"`
}

type commentAuthor struct {
	Kind    string `json:"kind,omitempty"`
	Issuer  string `json:"issuer"`
	Subject string `json:"subject"`
	Name    string `json:"name,omitempty"`
}

type commentCan struct {
	Reply   bool `json:"reply"`
	Edit    bool `json:"edit"`
	Delete  bool `json:"delete"`
	Resolve bool `json:"resolve"`
}

// commentOwnerLabel is how the owner is named to anyone who is not the owner, and commentYouLabel to the owner themselves: never the operating-system user name or the install's owner id (the subject
// shown for an owner is the fixed word "owner"). When the signed-in Coral Hub account name turns on as the owner's name, it goes where "Owner" is.
const (
	commentOwnerLabel  = "Owner"
	commentYouLabel    = "You"
	commentCollabLabel = "Collaborator"
)

// viewAuthor is an author as a given viewer may see it. The owner's real subject (the install id) never leaves the server: it is only compared, for mine.
func viewAuthor(viewer commentCaller, kind, issuer, subject, name string) commentAuthor {
	if kind == commentCallerOwner && isCommentTeamIssuer(issuer) {
		// A person on a team's machine (#7061): the label they were shown by when they wrote it ("You" to themselves), under an issuer that does not name the organisation, and a subject that is not their
		// stable id (that is only compared).
		label := name
		if label == "" {
			label = commentOwnerLabel
		}
		if viewer.Kind == commentCallerOwner && viewer.Issuer == issuer && viewer.Subject == subject && subject != "" {
			label = commentYouLabel
		}
		return commentAuthor{Kind: kind, Issuer: commentTeamIssuerShown, Subject: "owner", Name: label}
	}
	if kind == commentCallerOwner && isCommentCollabIssuer(issuer) { // a server collaborator (task #29413): the label they were shown by, "You" to themselves, never "Owner"; their id is only compared
		label := name
		if label == "" {
			label = commentCollabLabel
		}
		if viewer.Kind == commentCallerOwner && viewer.Issuer == issuer && viewer.Subject == subject && subject != "" {
			label = commentYouLabel
		}
		return commentAuthor{Kind: kind, Issuer: commentCollabIssuer, Subject: "collaborator", Name: label}
	}
	if kind == commentCallerOwner {
		label := commentOwnerLabel
		if viewer.Kind == commentCallerOwner && viewer.Issuer == issuer && viewer.Subject == subject && subject != "" {
			label = commentYouLabel
		}
		return commentAuthor{Kind: kind, Issuer: issuer, Subject: "owner", Name: label}
	}
	return commentAuthor{Kind: kind, Issuer: issuer, Subject: subject, Name: name}
}

func (h *SessionsHandler) commentView(c commentCaller, t store.ArtifactComment, locked, hubWrite bool) commentView {
	v := commentView{AtS: t.AtS, EndS: t.EndS, ID: t.ID, ArtifactID: t.ArtifactID, Board: t.Board, ParentID: t.ParentID, Body: t.Body, CreatedAt: t.CreatedAt, EditedAt: t.EditedAt, ResolvedAt: t.ResolvedAt, Deleted: t.DeletedAt != nil,
		Author: viewAuthor(c, t.AuthorKind, t.AuthorIssuer, t.AuthorSubject, t.AuthorName), Images: parseCommentImages(t.ImagesJSON)}
	if t.AnchorJSON != "" {
		var a commentAnchor
		if json.Unmarshal([]byte(t.AnchorJSON), &a) == nil {
			v.Anchor = &a
		}
	}
	if t.ResolvedIssuer != nil && t.ResolvedSubject != nil {
		who := commentAuthor{Issuer: *t.ResolvedIssuer, Subject: *t.ResolvedSubject}
		if who.Issuer == "local" { // the owner: only ever by the fixed word
			who.Subject = "owner"
		}
		if isCommentCollabIssuer(who.Issuer) { // a server collaborator: their id does not leave the server
			who.Subject = "collaborator"
		}
		if isCommentTeamIssuer(who.Issuer) { // a person on a team's machine: neither the organisation's id nor the person's stable id leaves the server
			who.Issuer, who.Subject = commentTeamIssuerShown, "owner"
		}
		v.ResolvedBy = &who
	}
	if !v.Deleted {
		v.Mine = c.sameAuthor(&t)
		v.Can.Reply, _ = commentPolicy(c, commentCreate, nil, locked, hubWrite)
		v.Can.Edit, _ = commentPolicy(c, commentEdit, &t, locked, hubWrite)
		v.Can.Delete, _ = commentPolicy(c, commentDelete, &t, locked, hubWrite)
		v.Can.Resolve, _ = commentPolicy(c, commentResolve, nil, locked, hubWrite)
	}
	return v
}

// commentArtifact checks the id and that the artifact exists and is text-like; it answers the request itself when not and reports false.
func (h *SessionsHandler) commentArtifact(w http.ResponseWriter, r *http.Request, needText bool) (string, bool) {
	id, textLike, ok := h.commentArtifactKind(w, r)
	if !ok {
		return "", false
	}
	if needText && !textLike {
		commentRefuse(w, http.StatusUnsupportedMediaType, "not_text", "only text-like artifacts take comments")
		return "", false
	}
	return id, true
}

// commentArtifactKind is the one check of the artifact a comment route is about (a valid id, one this caller may read, one that exists) and whether it is text-like. Every artifact takes a comment on the
// WHOLE document (#11444: HTML, pictures, PDFs, tables, video, downloads); only a text-like one takes a comment pointing into its text, and the create route says so.
func (h *SessionsHandler) commentArtifactKind(w http.ResponseWriter, r *http.Request) (id string, textLike, ok bool) {
	id = chi.URLParam(r, "id")
	if strings.HasPrefix(id, "diff:") { // an agent's diff (#12536): the same routes, one changed file in the place of an artifact
		return id, false, h.diffCommentSubject(w, r, id)
	}
	if strings.HasPrefix(id, "goal:") { // a goal's thread (#11955): the same routes, a goal in the place of a file
		return id, false, h.goalCommentSubject(w, r, id)
	}
	if len(id) != 64 || strings.ToLower(id) != id {
		errBadRequest(w, "invalid artifact id")
		return "", false, false
	}
	if _, err := hex.DecodeString(id); err != nil {
		errBadRequest(w, "invalid artifact id")
		return "", false, false
	}
	if !artifactReadable(r, h.cfg.CoralDir(), id) { // the one read check (#5577): not yours answers as missing
		errNotFound(w, "artifact not found")
		return "", false, false
	}
	var meta agentArtifactMeta
	data, err := readSmallFile(filepath.Join(h.artifactDir(), id+".json"), 64<<10)
	if err != nil || json.Unmarshal(data, &meta) != nil {
		errNotFound(w, "artifact not found")
		return "", false, false
	}
	return id, commentTextLike(meta), true
}

// readSmallFile reads a sidecar of at most max bytes (a larger file is an error, not a read of all of it).
func readSmallFile(path string, max int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, max+1))
	if err == nil && int64(len(b)) > max {
		err = errors.New("file too large")
	}
	return b, err
}

func commentTextLike(m agentArtifactMeta) bool {
	mt := strings.ToLower(strings.TrimSpace(strings.SplitN(m.MediaType, ";", 2)[0]))
	for _, p := range commentTextTypes {
		if strings.HasPrefix(mt, p) {
			return true
		}
	}
	return commentTextExts[strings.ToLower(filepath.Ext(m.Name))]
}

// commentBoards is the set of boards an agent is on, among the boards these comments were made on; the owner and a hub viewer see all (nil).
func (h *SessionsHandler) commentBoards(r *http.Request, c commentCaller, comments []store.ArtifactComment) []string {
	if g, ok := guideOf(r); ok && c.Kind == commentCallerGuide {
		return []string{g.Board} // a guide reads the comments made on the grant's board and no other board's (#11457)
	}
	if c.Kind != commentCallerAgent {
		return nil
	}
	boards := []string{}
	seen := map[string]bool{}
	for _, t := range comments {
		if t.Board == "" || seen[t.Board] {
			continue
		}
		seen[t.Board] = true
		if h.bs != nil {
			if on, err := h.bs.SessionSubscribedOn(r.Context(), t.Board, c.Session); err == nil && on {
				boards = append(boards, t.Board)
			}
		}
	}
	return boards
}

// noTeamThreadsSentTo are the threads of the reserved no-team board a send of the Operator's review asked this agent into (#21202): an agent on no team reads those, in full, and no other thread of that board
// (Security's INFO 6 on #13539, narrowed to what was sent to it). The ask is the record of the send; it is closed at once, so it grants the read and nothing else.
func (h *SessionsHandler) noTeamThreadsSentTo(ctx context.Context, c commentCaller, comments []store.ArtifactComment) map[int64]bool {
	out := map[int64]bool{}
	if c.Kind != commentCallerAgent || c.Subject == "" {
		return out
	}
	for _, t := range comments {
		if t.Board != noTeamBoardID || t.ParentID != nil {
			continue
		}
		if a, found, err := h.ss.GetArtifactAsk(ctx, t.ID, c.Subject); err == nil && found && a.Board == noTeamBoardID {
			out[t.ID] = true
		}
	}
	return out
}

func (h *SessionsHandler) hubWriteOn(r *http.Request) bool {
	st, err := h.ss.GetSettings(r.Context())
	if err != nil {
		return false
	}
	return setreg.Bool(st, ArtifactCommentsHubWriteSetting)
}

// dropArtifactComments removes an artifact's comments and its lock when the artifact itself is deleted or pruned: a comment belongs to that exact artifact and has nothing to point at without it.
func (h *SessionsHandler) dropArtifactComments(ctx context.Context, id string) {
	if h.ss == nil {
		return
	}
	if _, err := h.ss.DeleteArtifactComments(ctx, id); err != nil {
		slog.Warn("[artifact comments] could not remove the comments of a deleted artifact", "digest", id, "error", err)
	}
}

// GET /api/artifacts/{id}/comments?state=open|resolved|all&board=B
func (h *SessionsHandler) listArtifactComments(w http.ResponseWriter, r *http.Request) {
	caller, ok := h.commentCallerFor(w, r, commentRead)
	if !ok {
		return
	}
	if refuseNonOwner(w, r) { // through Coral Hub the owner's alone (#5575)
		return
	}
	id, ok := h.commentArtifact(w, r, false)
	if !ok {
		return
	}
	if caller.Kind == commentCallerAgent && !h.agentMayReadComments(r.Context(), caller.Subject, id) {
		commentRefuse(w, http.StatusForbidden, "not_yours", "an agent reads the comments of an artifact it uploaded or was asked into (an Orchestrator also those of its team's files)")
		return
	}
	if caller.Kind == commentCallerAgent { // the asked agent has read the threads: the owner's thread says "seen by" (#11722)
		_ = h.ss.MarkAsksSeen(r.Context(), id, caller.Subject, time.Now())
	}
	if caller.Kind == commentCallerOwner && humanInputCaller(r) { // a read with the server's API key and no stamp lists the comments but marks nothing seen: that is a person's act (#21285). The Operator opened the file's comments: an agent's replies in their threads are seen, and the file's row stops saying "new comments" (#12026)
		if changed, err := h.ss.MarkThreadsSeenChanged(r.Context(), id, time.Now()); err == nil && changed && h.bs != nil {
			h.bs.NoteAllArtifactsChanged()
		}
	}
	state := r.URL.Query().Get("state")
	switch state {
	case "", "all":
		state = ""
	case "open", "resolved":
	default:
		errBadRequest(w, "state must be open, resolved or all")
		return
	}
	board := r.URL.Query().Get("board")
	if board != "" && !validCommentBoard(board) {
		errBadRequest(w, "invalid board")
		return
	}
	all, err := h.ss.ListArtifactComments(r.Context(), id, state, nil)
	if err != nil {
		errInternalServer(w, "could not read the comments")
		return
	}
	if boards := h.commentBoards(r, caller, all); boards != nil {
		keep := map[string]bool{}
		for _, b := range boards {
			keep[b] = true
		}
		sentTo := h.noTeamThreadsSentTo(r.Context(), caller, all)
		filtered := all[:0]
		for _, t := range all {
			root := t.ID
			if t.ParentID != nil {
				root = *t.ParentID
			}
			if keep[t.Board] || sentTo[root] {
				filtered = append(filtered, t)
			}
		}
		all = filtered
	}
	locked, _ := h.ss.ArtifactCommentsLocked(r.Context(), id, board)
	hubWrite := h.hubWriteOn(r)
	out := make([]commentView, 0, len(all))
	var own *int
	var members []seriesMember
	if r.URL.Query().Get("series") == "1" { // the earlier versions' comments, marked (#6459); without the flag the answer is exactly as it was
		if sid, n, in := callerSeries(r, h.cfg.CoralDir(), id); in {
			own, members = &n, seriesMembers(h.cfg.CoralDir(), sid)
		}
	}
	for _, t := range all {
		v := h.commentView(caller, t, locked, hubWrite)
		v.Version = own
		out = append(out, v)
	}
	if own != nil {
		carried := h.carriedComments(r, id, *own, members, state)
		ts := make([]store.ArtifactComment, len(carried))
		for i, c := range carried {
			ts[i] = c.t
		}
		if boards := h.commentBoards(r, caller, ts); boards != nil { // an agent sees only the boards it is on, as for this version's own
			keep := map[string]bool{}
			for _, b := range boards {
				keep[b] = true
			}
			kept := carried[:0]
			for _, c := range carried {
				if keep[c.t.Board] && (caller.Kind != commentCallerAgent || h.agentMayReadComments(r.Context(), caller.Subject, c.t.ArtifactID)) { // an earlier version is read by its own id (#11425 c)
					kept = append(kept, c)
				}
			}
			carried = kept
		}
		for _, c := range carried {
			v := h.commentView(caller, c.t, c.srcLock, hubWrite)
			from := c.from
			v.FromVersion, v.Carried, v.CarriedAnchor = &from, c.state, c.anchor
			out = append(out, v)
		}
	}
	if caller.Kind == commentCallerOwner && (caller.ViaHub || r.Header.Get(tunnel.ViaHeader) == "" && !cloud.Tunneled(r)) { // the owner, at this computer or through Coral Hub (#11354), never a viewer or an agent (#6462)
		h.attachAsks(r.Context(), out)
	}
	if caller.Kind == commentCallerAgent && !redactCommentViews(out) { // what an agent reads is checked for secrets again, as delivery does (#11425 b); no check, no list
		commentRefuse(w, http.StatusServiceUnavailable, "redaction_unavailable", "the comments could not be checked for secrets, so none are shown")
		return
	}
	if caller.Kind == commentCallerAgent {
		visible := map[string][]int64{}
		for _, c := range out {
			if !c.Deleted {
				visible[c.ArtifactID] = append(visible[c.ArtifactID], c.ID)
			}
		}
		for artifact, ids := range visible {
			_ = h.ss.MarkCommentDeliveriesSeen(r.Context(), artifact, caller.Subject, time.Now(), ids...)
		}
	}
	canCreate, why := commentPolicy(caller, commentCreate, nil, locked, hubWrite)
	answer := map[string]any{"comments": out, "locked": locked, "you": map[string]any{"kind": caller.Kind, "name": viewerName(caller), "can_comment": canCreate, "reason": why, "can_lock": caller.Kind == commentCallerOwner},
		"limits": map[string]int{"body": store.MaxArtifactCommentBody, "quote": maxCommentQuote, "comments": store.MaxArtifactComments}}
	if locked { // what holds the lock, so the drawer can say it covers a whole board (#14549)
		if scope, err := h.ss.ArtifactCommentsLockScope(r.Context(), id, board); err == nil && scope != "" {
			answer["lock_scope"] = scope
			if scope == "board" {
				answer["lock_board"] = board
			}
		}
	}
	writeJSON(w, http.StatusOK, answer)
}

// readJSONBody reads a request body of at most max bytes into v; false means the request was answered.
func readJSONBody(w http.ResponseWriter, r *http.Request, max int64, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, max)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			errPayloadTooLarge(w, "that comment is too large")
			return false
		}
		errBadRequest(w, "the body must be JSON")
		return false
	}
	return true
}

// cleanAnchor validates an anchor and redacts the text it copies from the artifact, in place: sizes, valid UTF-8, sane lines, and the quote, prefix and suffix put through the same redactor as the
// body (an artifact can hold a token and a selection can cover it; the anchor is stored and served, and in phase 2 sent to an agent). msg is a refusal; unchecked is true when the redactor could not
// check the text, and the comment is then not kept.
func cleanAnchor(a *commentAnchor) (msg string, unchecked bool) {
	if a == nil {
		return "an anchor is required (the selected text, or whole: true)", false
	}
	if a.Whole {
		*a = commentAnchor{Whole: true}
	} else if strings.TrimSpace(a.Quote) == "" {
		return "the anchor needs the selected text or whole: true", false
	}
	if len(a.Quote) > maxCommentQuote || len(a.Prefix) > maxCommentContext || len(a.Suffix) > maxCommentContext {
		return "the selected text is too long to anchor a comment", false
	}
	for _, t := range []string{a.Quote, a.Prefix, a.Suffix} {
		if !utf8.ValidString(t) || strings.ContainsRune(t, 0) {
			return "the anchor is not valid text", false
		}
	}
	if a.StartLine < 0 || a.EndLine < 0 || a.StartLine > 10_000_000 || a.EndLine > 10_000_000 || (a.EndLine != 0 && a.EndLine < a.StartLine) {
		return "the line range is not valid", false
	}
	for _, f := range []*string{&a.Quote, &a.Prefix, &a.Suffix} {
		if *f == "" {
			continue
		}
		out, ok := redactComment(*f)
		if !ok {
			return "", true
		}
		*f = out
	}
	return "", false
}

// viewerName is how the viewer is addressed in the list's "you": the owner is "You", anyone else has no display name here.
func viewerName(c commentCaller) string {
	if c.Kind == commentCallerOwner {
		return commentYouLabel
	}
	return ""
}

// redactComment puts text through secrets.HubRedactor: the secret scanner plus the keyword rules the Coral Hub replies use (api_key=, "password": "...",
// PGPASSWORD=, Cookie:, --password VALUE: a value the scanner would keep). The keyword rules apply regardless of the Hub setting and of whether a hub is
// connected; only the owner's own switch, CORAL_REDACT_KEYWORDS=off in the environment, still turns them off, as everywhere else. A comment is at most 8 KB,
// so the cost is nothing, and a typed secret should not sit in sessions.db.
// redactCommentFailsFor is a test seam: when it is set and says true for a text, the redactor is "unavailable" for it (ok false), as it is when the real one errors.
var redactCommentFailsFor func(text string) bool

func redactComment(text string) (string, bool) {
	if redactCommentFailsFor != nil && redactCommentFailsFor(text) {
		return "", false
	}
	b, err := secrets.HubRedactor(func() bool { return true }).Text([]byte(text))
	if err != nil {
		return "", false
	}
	return string(b), true
}

// commentCallerFor derives the caller and asks the policy whether this kind of caller may ever do the action, BEFORE the artifact is looked up: a caller who may not do it learns nothing about
// which artifact ids exist (404 vs 415 vs ok). The artifact, the comment, the lock and the author come after.
func (h *SessionsHandler) commentCallerFor(w http.ResponseWriter, r *http.Request, action string) (commentCaller, bool) {
	if (action == commentCreate || action == commentResolve || action == commentLock) && cloud.Tunneled(r) && refuseNonOwner(w, r) { // through Coral Hub the owner's alone, checked before anything else of the comment code (#7052)
		return commentCaller{}, false
	}
	caller, status, code := h.artifactCommentCaller(r)
	if status != 0 {
		commentRefuse(w, status, code, "not allowed")
		return caller, false
	}
	if caller.Kind == commentCallerOwner && (action == commentCreate || action == commentResolve) {
		h.keepOwnerSubject(r.Context(), &caller) // the writes that stamp an identity make the owner's install id the first time
		if caller.Subject == "" {
			commentRefuse(w, http.StatusServiceUnavailable, "owner_identity_unavailable", "this computer could not make an identity for its owner, so the comment was not kept")
			return caller, false
		}
	}
	if ok, why := commentKindMay(caller, action, h.hubWriteOn(r)); !ok {
		commentRefuse(w, http.StatusForbidden, "comments_forbidden", why)
		return caller, false
	}
	return caller, true
}

// commentLocked reports whether comments on this artifact are read only: the artifact's lock, or the board's when the comment is made on a board. A comment made with NO board is not covered
// by a board lock, on purpose in phase 1: only the owner writes, and the owner holds the lock. When Coral Hub viewers may write, this must be revisited (a viewer could otherwise leave the board
// out to sidestep a board lock): refuse board-less writes while any board lock exists, or require the board.
func (h *SessionsHandler) commentLocked(r *http.Request, id, board string) bool {
	locked, _ := h.ss.ArtifactCommentsLocked(r.Context(), id, board)
	return locked
}

func (h *SessionsHandler) commentRate(w http.ResponseWriter, c commentCaller) bool {
	if c.Subject != "" && h.commentLimit.allow(c.Kind+"|"+c.Issuer+"|"+c.Subject, time.Now()) {
		return true
	}
	if c.Subject == "" {
		return true // no identity to key on: the policy refuses a hub write without one before this matters
	}
	// The marked 429 (X-Coral-Limit): a per-action limit, not an overload, so the dashboard's overload watch does not pause its pollers for it.
	httputil.WriteActionLimit(w, 60, "rate_limited", "too many comments; try again in a minute")
	return false
}

// POST /api/artifacts/{id}/comments {body, anchor, parent_id?, board?}
func (h *SessionsHandler) createArtifactComment(w http.ResponseWriter, r *http.Request) {
	caller, ok := h.commentCallerFor(w, r, commentCreate)
	if !ok {
		return
	}
	id, textLike, ok := h.commentArtifactKind(w, r)
	if !ok {
		return
	}
	var in struct {
		AtS      *float64       `json:"at_s"`
		EndS     *float64       `json:"end_s"`
		Body     string         `json:"body"`
		Anchor   *commentAnchor `json:"anchor"`
		ParentID *int64         `json:"parent_id"`
		Board    string         `json:"board"`
		// NotifyAgent false keeps the Operator's comment on a "for review" artifact from being sent to the agent that uploaded it (#11420); absent means it is sent.
		NotifyAgent *bool `json:"notify_agent"`
		// Images are the pictures just uploaded for this comment (#11650), at most 4: the person's alone, and a comment with pictures may have no words.
		Images []string `json:"images"`
	}
	if g, isGuide := guideOf(r); isGuide {
		// a guide's comment is body, anchor and parent_id and nothing else (no board, no notify flag): the board is the grant's, and the comment is never sent to an agent by the guide's own request
		var gin struct {
			Body     string         `json:"body"`
			Anchor   *commentAnchor `json:"anchor"`
			ParentID *int64         `json:"parent_id"`
		}
		r.Body = http.MaxBytesReader(w, r.Body, int64(guideCommentBodyBytes))
		if err := decodeJSONStrict(r, &gin); err != nil {
			errBadRequest(w, "send body, anchor and parent_id as JSON, and nothing else")
			return
		}
		if utf8.RuneCountInString(gin.Body) > guideCommentChars {
			errBadRequest(w, fmt.Sprintf("a guide's comment is at most %d characters", guideCommentChars))
			return
		}
		in.Body, in.Anchor, in.ParentID, in.Board = gin.Body, gin.Anchor, gin.ParentID, g.Board
		if in.ParentID != nil { // a reply goes only into a thread of the grant's own board: the store checks the artifact, and on an artifact several teams share this is the check of the board. A parent of another board answers as a missing one (the store's own refusal), so a guide cannot probe another team's thread.
			parent, found, perr := h.ss.GetArtifactComment(r.Context(), id, *in.ParentID)
			if perr != nil {
				errInternalServer(w, "could not save the comment")
				return
			}
			if !found || parent.Board != g.Board {
				errBadRequest(w, "that thread no longer takes replies here: it was deleted, or it is on another version of this file")
				return
			}
		}
		n, cerr := h.ss.CountArtifactCommentsBy(r.Context(), guideIssuer, g.Label, time.Now().UTC().Add(-time.Hour))
		if guideOverLimit(w, n, cerr, guideCommentsPerHour, fmt.Sprintf("a guide may write at most %d comments an hour: wait a little", guideCommentsPerHour)) {
			return
		}
	} else if !readJSONBody(w, r, 3*store.MaxArtifactCommentBody, &in) {
		return
	}
	if team := goalTeamOf(r); team != "" {
		in.Board = team // a goal comment belongs to the goal's team, whatever the request says (#11955)
	}
	if team := diffTeamOf(r); team != "" {
		in.Board = team // so does a comment on a diff (#12536)
	}
	if in.Board != "" && !validCommentBoard(in.Board) {
		errBadRequest(w, "invalid board")
		return
	}
	locked := h.commentLocked(r, id, in.Board)
	hubWrite := h.hubWriteOn(r)
	if allowed, why := commentPolicy(caller, commentCreate, nil, locked, hubWrite); !allowed {
		commentRefuse(w, http.StatusForbidden, "comments_forbidden", why)
		return
	}
	if len(in.Body) > store.MaxArtifactCommentBody {
		errPayloadTooLarge(w, "a comment is at most "+strconv.Itoa(store.MaxArtifactCommentBody)+" bytes")
		return
	}
	if in.AtS != nil || in.EndS != nil {
		if !store.ValidArtifactCommentTime(in.AtS, in.EndS) || in.ParentID != nil || !h.videoCommentArtifact(id) || (in.Anchor != nil && !in.Anchor.Whole) {
			errBadRequest(w, "times require a video thread, at_s from 0 to 604800, and end_s greater than at_s and at most 604800")
			return
		}
		in.Anchor = &commentAnchor{Whole: true}
	}
	anchorJSON := ""
	if team, sid, _, isDiff := parseDiffSubject(id); isDiff {
		if n, err := h.ss.CountCommentsUnder(r.Context(), "diff:"+team+":"+sid+":"); err == nil && n >= maxDiffCommentsPerSession {
			commentRefuse(w, http.StatusConflict, "too_many_comments", "this agent's diff already has the most comments it can hold")
			return
		}
	}
	if in.ParentID == nil && diffTeamOf(r) != "" {
		if msg := h.cleanDiffAnchor(r, id, in.Anchor); msg != "" {
			errBadRequest(w, msg)
			return
		}
		b, _ := json.Marshal(in.Anchor)
		anchorJSON = string(b)
	} else if in.ParentID == nil {
		msg, unchecked := cleanAnchor(in.Anchor)
		if msg != "" {
			errBadRequest(w, msg)
			return
		}
		if unchecked {
			commentRefuse(w, http.StatusServiceUnavailable, "redaction_unavailable", "the selected text could not be checked for secrets, so the comment was not kept")
			return
		}
		if !textLike && !in.Anchor.Whole { // a picture, a PDF, a frame of HTML...: the whole document, not a place in text it does not have
			commentRefuse(w, http.StatusUnsupportedMediaType, "not_text", "this kind of file takes comments on the whole document only")
			return
		}
		b, _ := json.Marshal(in.Anchor)
		anchorJSON = string(b)
	}
	imagesJSON := ""
	if len(in.Images) > 0 {
		if _, isGuide := guideOf(r); isGuide || caller.Kind != commentCallerOwner {
			commentRefuse(w, http.StatusForbidden, "owner_only", "only the person at this computer can add a picture to a comment")
			return
		}
		var msg string
		if imagesJSON, msg = h.commentImagesOf(id, in.Images); msg != "" {
			errBadRequest(w, msg)
			return
		}
	}
	body, ok := redactComment(in.Body)
	if !ok {
		commentRefuse(w, http.StatusServiceUnavailable, "redaction_unavailable", "the comment could not be checked for secrets, so it was not kept")
		return
	}
	if !h.commentRate(w, caller) {
		return
	}
	if in.ParentID != nil && caller.Kind == commentCallerOwner { // the Operator may answer anywhere in a thread: a reply to a reply belongs to the thread's first comment (#15034)
		if p, found, perr := h.ss.GetArtifactComment(r.Context(), id, *in.ParentID); perr == nil && found && p.ParentID != nil {
			in.ParentID = p.ParentID
		}
	}
	c, err := h.ss.CreateArtifactComment(r.Context(), store.ArtifactComment{AtS: in.AtS, EndS: in.EndS, ArtifactID: id, Board: in.Board, ParentID: in.ParentID, AnchorJSON: anchorJSON, Body: body,
		AuthorIssuer: caller.Issuer, AuthorSubject: caller.Subject, AuthorName: caller.Name, AuthorKind: caller.Kind, ImagesJSON: imagesJSON})
	switch {
	case errors.Is(err, store.ErrCommentEmpty):
		errBadRequest(w, "a comment needs some text")
	case errors.Is(err, store.ErrCommentTooLong):
		errPayloadTooLarge(w, "that comment is too long")
	case errors.Is(err, store.ErrTooManyComments):
		commentRefuse(w, http.StatusConflict, "too_many_comments", "this artifact already has the most comments it can hold")
	case errors.Is(err, store.ErrBadParent):
		errBadRequest(w, "that thread no longer takes replies here: it was deleted, or it is on another version of this file")
	case err != nil:
		slog.Warn("[artifact comments] create failed", "error", err)
		errInternalServer(w, "could not save the comment")
	default:
		if h.bs != nil {
			h.bs.NoteAllArtifactsChanged()
		}
		h.recordCommentActivity(r, caller, id, in.Board, body)
		if caller.Kind == commentCallerOwner && h.bs != nil { // a person wrote it: who, for the byline (task #25368)
			_ = h.bs.NoteActor(r.Context(), "", board.ActorArtifactComment, strconv.FormatInt(c.ID, 10), "", commentActorName(caller))
		}
		if caller.Kind == commentCallerOwner { // the Operator wrote in a thread: the agents in it have all their replies again, whatever becomes of the delivery below (task #22931)
			root := c.ID
			if c.ParentID != nil {
				root = *c.ParentID
			}
			h.ss.ResetThreadAskReplies(r.Context(), root)
		}
		view := h.commentView(caller, c, locked, hubWrite)
		if _, isGuide := guideOf(r); !isGuide && (in.NotifyAgent == nil || *in.NotifyAgent) {
			if d := h.deliverOperatorComment(r, caller, c, id, in.Board); d.To != "" || d.Queued != "" {
				view.SentTo = d.To
				view.QueuedFor = d.Queued
			} else if words := notDeliveredWords(d.Reason); words != "" {
				view.NotDelivered = words
			} else if d.Reason == "no_uploader" && c.ParentID != nil { // a reply with nobody to take it said nothing (task #22931): the agent left the board or the thread has none
				view.NotDelivered = noAgentInThreadWords
			}
		}
		if caller.Kind == commentCallerOwner && view.SentTo == "" && view.QueuedFor == "" {
			reason := view.NotDelivered
			if reason == "" {
				reason = "Not sent to an agent"
			}
			h.recordReplyDelivery(r.Context(), c, "", "", c.Board, 0, false, reason)
		}
		h.attachDeliveries(r.Context(), []*commentView{&view})
		writeJSON(w, http.StatusCreated, view)
	}
}

func commentID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	n, err := strconv.ParseInt(chi.URLParam(r, "cid"), 10, 64)
	if err != nil || n <= 0 {
		errBadRequest(w, "invalid comment id")
		return 0, false
	}
	return n, true
}

// target loads the comment a route acts on and answers 404 when it is not there (or is a tombstone).
func (h *SessionsHandler) commentTarget(w http.ResponseWriter, r *http.Request, id string) (store.ArtifactComment, bool) {
	cid, ok := commentID(w, r)
	if !ok {
		return store.ArtifactComment{}, false
	}
	t, found, err := h.ss.GetArtifactComment(r.Context(), id, cid)
	if err != nil {
		errInternalServer(w, "could not read the comment")
		return t, false
	}
	if !found || t.DeletedAt != nil {
		errNotFound(w, "comment not found")
		return t, false
	}
	return t, true
}

// PATCH /api/artifacts/{id}/comments/{cid} {body}
func (h *SessionsHandler) editArtifactComment(w http.ResponseWriter, r *http.Request) {
	caller, ok := h.commentCallerFor(w, r, commentEdit)
	if !ok {
		return
	}
	id, ok := h.commentArtifact(w, r, false)
	if !ok {
		return
	}
	var in struct {
		Body   string              `json:"body"`
		Images map[string][]string `json:"images"` // {"body": [hex]} (#20731): replaces the comment's pictures ([] clears, omitted leaves them)
	}
	if !readJSONBody(w, r, 3*store.MaxArtifactCommentBody, &in) {
		return
	}
	t, ok := h.commentTarget(w, r, id)
	if !ok {
		return
	}
	locked := h.commentLocked(r, id, t.Board)
	hubWrite := h.hubWriteOn(r)
	if allowed, why := commentPolicy(caller, commentEdit, &t, locked, hubWrite); !allowed {
		commentRefuse(w, http.StatusForbidden, "comments_forbidden", why)
		return
	}
	if len(in.Body) > store.MaxArtifactCommentBody {
		errPayloadTooLarge(w, "a comment is at most "+strconv.Itoa(store.MaxArtifactCommentBody)+" bytes")
		return
	}
	var imagesJSON *string
	if in.Images != nil {
		if _, isGuide := guideOf(r); isGuide || caller.Kind != commentCallerOwner {
			commentRefuse(w, http.StatusForbidden, "owner_only", "only the person at this computer can add a picture to a comment")
			return
		}
		kept, code, msg := h.editedCommentImages(id, t.ImagesJSON, in.Images)
		if msg != "" {
			writeError(w, http.StatusBadRequest, code, msg)
			return
		}
		imagesJSON = &kept
	}
	body, ok := redactComment(in.Body)
	if !ok {
		commentRefuse(w, http.StatusServiceUnavailable, "redaction_unavailable", "the comment could not be checked for secrets, so it was not kept")
		return
	}
	if !h.commentRate(w, caller) {
		return
	}
	h.commentDeliveryMu.Lock()
	defer h.commentDeliveryMu.Unlock()
	c, found, err := h.ss.EditArtifactCommentImages(r.Context(), id, t.ID, body, imagesJSON)
	switch {
	case errors.Is(err, store.ErrCommentEmpty):
		errBadRequest(w, "a comment needs some text")
	case errors.Is(err, store.ErrCommentTooLong):
		errPayloadTooLarge(w, "that comment is too long")
	case err != nil:
		errInternalServer(w, "could not save the comment")
	case !found:
		errNotFound(w, "comment not found")
	default:
		if (c.Body != t.Body || c.ImagesJSON != t.ImagesJSON) && h.operatorComment(r, caller) {
			h.deliverCommentEdit(context.WithoutCancel(r.Context()), c, caller.Issuer+"|"+caller.Subject)
		}
		if h.bs != nil {
			h.bs.NoteAllArtifactsChanged()
		}
		writeJSON(w, http.StatusOK, h.commentView(caller, c, locked, hubWrite))
	}
}

// DELETE /api/artifacts/{id}/comments/{cid}: the author's own only.
func (h *SessionsHandler) deleteArtifactComment(w http.ResponseWriter, r *http.Request) {
	caller, ok := h.commentCallerFor(w, r, commentDelete)
	if !ok {
		return
	}
	id, ok := h.commentArtifact(w, r, false)
	if !ok {
		return
	}
	t, ok := h.commentTarget(w, r, id)
	if !ok {
		return
	}
	locked := h.commentLocked(r, id, t.Board)
	if allowed, why := commentPolicy(caller, commentDelete, &t, locked, h.hubWriteOn(r)); !allowed {
		commentRefuse(w, http.StatusForbidden, "comments_forbidden", why)
		return
	}
	if !h.commentRate(w, caller) {
		return
	}
	if _, err := h.ss.DeleteArtifactComment(r.Context(), id, t.ID); err != nil {
		errInternalServer(w, "could not delete the comment")
		return
	}
	if h.bs != nil {
		h.bs.NoteAllArtifactsChanged()
	}
	_ = h.ss.CloseArtifactAsks(r.Context(), t.ID, time.Now()) // a deleted comment is no thread an agent may still reply into
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// POST /api/artifacts/{id}/comments/{cid}/resolve and /reopen
func (h *SessionsHandler) resolveArtifactComment(resolved bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		caller, ok := h.commentCallerFor(w, r, commentResolve)
		if !ok {
			return
		}
		id, ok := h.commentArtifact(w, r, false)
		if !ok {
			return
		}
		t, ok := h.commentTarget(w, r, id)
		if !ok {
			return
		}
		locked := h.commentLocked(r, id, t.Board)
		hubWrite := h.hubWriteOn(r)
		if allowed, why := commentPolicy(caller, commentResolve, nil, locked, hubWrite); !allowed {
			commentRefuse(w, http.StatusForbidden, "comments_forbidden", why)
			return
		}
		if t.ParentID != nil {
			errBadRequest(w, "only a thread's first comment is resolved")
			return
		}
		if !h.commentRate(w, caller) {
			return
		}
		c, found, err := h.ss.SetArtifactCommentResolved(r.Context(), id, t.ID, resolved, caller.Issuer, caller.Subject)
		switch {
		case err != nil:
			errInternalServer(w, "could not save the change")
		case !found:
			errNotFound(w, "comment not found")
		default:
			if h.bs != nil {
				h.bs.NoteAllArtifactsChanged()
			}
			if resolved {
				_ = h.ss.CloseArtifactAsks(r.Context(), t.ID, time.Now()) // a resolved thread takes no more agent replies
				if caller.Kind == commentCallerAgent {
					h.gdocSendBackLater(id, t, caller.Name, "", true, 0)
				}
			}
			writeJSON(w, http.StatusOK, h.commentView(caller, c, locked, hubWrite))
		}
	}
}

// PUT /api/artifacts/{id}/comments/lock {scope: artifact|board, board?} and DELETE (the same body): the owner's switch.
func (h *SessionsHandler) lockArtifactComments(on bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if _, ok := h.commentCallerFor(w, r, commentLock); !ok {
			return
		}
		id, ok := h.commentArtifact(w, r, false)
		if !ok {
			return
		}
		var in struct {
			Scope string `json:"scope"`
			Board string `json:"board"`
		}
		if r.ContentLength != 0 && !readJSONBody(w, r, 1<<10, &in) {
			return
		}
		scope, key := in.Scope, id
		switch scope {
		case "", "artifact":
			scope = "artifact"
		case "board":
			if !validCommentBoard(in.Board) {
				errBadRequest(w, "a board lock needs the board")
				return
			}
			key = in.Board
		default:
			errBadRequest(w, "scope must be artifact or board")
			return
		}
		if err := h.ss.SetArtifactCommentsLocked(r.Context(), scope, key, on); err != nil {
			errInternalServer(w, "could not change the lock")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"locked": on, "scope": scope})
	}
}

// attachAsks fills in the asks of each thread's first comment from the store, so the owner's page can say "already asked" after a reload (#6462). An ask is the agent's name as the board knew it
// when the ask was made, whether it is still open, and how many replies the agent has made; nothing of the comment text or the message.
func (h *SessionsHandler) attachAsks(ctx context.Context, views []commentView) {
	ptrs := make([]*commentView, len(views))
	for i := range views {
		ptrs[i] = &views[i]
	}
	h.attachDeliveries(ctx, ptrs)

	byArtifact := map[string][]int{}
	for i := range views {
		if views[i].ParentID == nil {
			byArtifact[views[i].ArtifactID] = append(byArtifact[views[i].ArtifactID], i)
		}
	}
	now := time.Now()
	for artifact, idx := range byArtifact {
		asks, err := h.ss.ListArtifactAsks(ctx, artifact)
		if err != nil || len(asks) == 0 {
			continue
		}
		byComment := map[int64][]commentAskView{}
		for _, a := range asks {
			byComment[a.CommentID] = append(byComment[a.CommentID], commentAskView{Agent: a.AgentName, Open: a.OpenAt(now), Replies: a.Replies, LimitReached: a.OpenAt(now) && a.Replies >= store.MaxAskReplies, Seen: a.SeenAt != nil, Nudged: a.NudgedAt != nil, Queued: a.QueuedAt != nil && a.OpenAt(now), ReadAt: a.ReadStamp()})
		}
		for _, i := range idx {
			views[i].Asks = byComment[views[i].ID]
		}
	}
}

// agentMayReadComments says an agent may read the threads of artifact id (#11420): it uploaded the object (its own upload record), or it was asked into a thread of it. Another agent on the same board reads
// nothing: what the Operator and the team say about one agent's artifact is that agent's to catch up on, not every agent's.
func (h *SessionsHandler) agentMayReadComments(ctx context.Context, session, id string) bool {
	if session == "" {
		return false
	}
	if _, ok := readUploadRecord(h.cfg.CoralDir(), session, id); ok {
		return true
	}
	if asked, err := h.ss.HasArtifactAsk(ctx, id, session); err == nil && asked {
		return true
	}
	return h.orchestratorOfUploadBoard(ctx, session, id, "") // the team's Orchestrator reads its team's files' threads (task #22394)
}

// redactCommentViews redacts each comment's text and the text it is on in place; false when the redactor is unavailable (nothing is then to be shown).
func redactCommentViews(views []commentView) bool {
	for i := range views {
		body, ok := redactComment(views[i].Body)
		if !ok {
			return false
		}
		views[i].Body = body
		if a := views[i].Anchor; a != nil {
			cp := *a
			for _, f := range []*string{&cp.Quote, &cp.Prefix, &cp.Suffix} {
				r, ok := redactComment(*f)
				if !ok {
					return false
				}
				*f = r
			}
			views[i].Anchor = &cp
		}
	}
	return true
}

// validCommentBoard is whether a comment's board is one a comment may be made on: a team's key, or the reserved key of the files of agents on no team, whose review rows the Operator comments on too (#13532).
func validCommentBoard(b string) bool { return commentBoardRe.MatchString(b) || b == noTeamBoardID }

// noAgentInThreadWords is the sentence for a reply no agent is left in the thread to receive.
const noAgentInThreadWords = "no agent is in this thread now (it left the team or was replaced): send the thread to one with Send to agent"

// notDeliveredWords is the Operator's sentence for why a comment did not reach an agent (autoDelivery.Reason), "" for a reason that is nothing to say (the comment was not the Operator's, or no agent was meant).
func notDeliveredWords(reason string) string {
	switch reason {
	case "board_paused":
		return "the board is paused"
	case "asleep_or_gone":
		return "the agent is asleep or gone"
	case "rate_limited":
		return "too many comments sent in a short time: wait a moment"
	case "redaction_unavailable":
		return "the text could not be checked for secrets"
	case "failed":
		return "Coral could not send it"
	case "ambiguous_uploader":
		return "two agents sent this file: send it to one of them"
	}
	return ""
}

func (h *SessionsHandler) attachDeliveries(ctx context.Context, views []*commentView) {
	byArtifact := map[string]map[int64]*commentView{}
	for _, v := range views {
		if byArtifact[v.ArtifactID] == nil {
			byArtifact[v.ArtifactID] = map[int64]*commentView{}
		}
		byArtifact[v.ArtifactID][v.ID] = v
	}
	for artifact, comments := range byArtifact {
		rows, err := h.ss.ListCommentDeliveries(ctx, artifact)
		if err != nil {
			continue
		}
		for _, d := range rows {
			if v := comments[d.CommentID]; v != nil {
				v.Deliveries = append(v.Deliveries, d)
			}
		}
	}
}
