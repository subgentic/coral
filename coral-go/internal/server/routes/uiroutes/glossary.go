package uiroutes

import (
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
)

// The glossary (task #24907, goal #385): words that show their meaning where a team uses them. One board's words are that team's data. Any agent of the board lists and adds; an agent changes a word only until the Operator has; the
// Operator adds, changes and removes any team word; a word built into Coral is read-only for everyone. Coral writes no meaning and makes no AI call. Through Coral Hub only the owner reaches these routes, on the same pages.

// GlossaryHandler answers the glossary routes of a board.
type GlossaryHandler struct{ bs *board.Store }

// NewGlossaryHandler is the handler over the board store.
func NewGlossaryHandler(bs *board.Store) *GlossaryHandler { return &GlossaryHandler{bs: bs} }

type glossaryBody struct {
	Term      *string   `json:"term"`
	Meaning   *string   `json:"meaning"`
	Note      *string   `json:"note"`
	Example   *string   `json:"example"`
	Aliases   *[]string `json:"aliases"`
	MatchCase *bool     `json:"match_case"`
}

// glossaryWho is who is asking: the Operator, or an agent that holds a name on the board. Anything else (a claimed caller) may read but not write.
func glossaryWho(r *http.Request) (who string, operator, canWrite bool) {
	a := routekit.CallerActor(r)
	if a.IsOperator() || routekit.HumanInputCaller(r) { // a person: the dashboard, the signed command line, or the Hub's verified owner (on an owner route the Hub owner is not the Operator by name)
		return "Operator", true, true
	}
	if name, ok := a.Member(); ok {
		return name, false, true
	}
	return "", false, false
}

func (h *GlossaryHandler) board(w http.ResponseWriter, r *http.Request) (string, bool) {
	project := routekit.URLParam(r, "project")
	if ok, err := h.bs.BoardExists(r.Context(), project); err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return "", false
	} else if !ok {
		routekit.ErrNotFound(w, "no such board")
		return "", false
	}
	return project, true
}

func glossaryID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(routekit.URLParam(r, "id"), 10, 64)
	if err != nil || id == 0 {
		routekit.ErrNotFound(w, "no such word")
		return 0, false
	}
	return id, true
}

// glossaryFailure maps what the store refused to the answer: a word that exists is a 409 that carries it, so a CLI can print its meaning.
func glossaryFailure(w http.ResponseWriter, err error) {
	var ex *board.GlossaryExistsError
	switch {
	case errors.As(err, &ex):
		routekit.WriteErrorWith(w, http.StatusConflict, "\""+ex.Word.Term+"\" is already in the glossary", map[string]any{"code": "already_in_glossary", "existing": ex.Word})
	case errors.Is(err, board.ErrGlossaryInvalid):
		routekit.ErrBadRequest(w, strings.TrimPrefix(err.Error(), board.ErrGlossaryInvalid.Error()+": "))
	case errors.Is(err, board.ErrGlossaryMissing):
		routekit.ErrNotFound(w, "no such word")
	case errors.Is(err, board.ErrGlossaryBuiltIn):
		routekit.WriteError(w, http.StatusForbidden, "built_in", "a word built into Coral cannot be changed")
	case errors.Is(err, board.ErrGlossaryLocked):
		routekit.WriteError(w, http.StatusForbidden, "operator_edited", "the Operator has edited this word: ask them to change it")
	case errors.Is(err, board.ErrGlossaryFull):
		routekit.WriteError(w, http.StatusConflict, "glossary_full", "the glossary holds the most words it may; the Operator removes some first")
	default:
		routekit.ErrInternalServer(w, "could not store the glossary")
	}
}

// List answers GET /api/board/{project}/glossary: every word, and the marks the page reads text with (one cached read: its ETag changes when a word does).
func (h *GlossaryHandler) List(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	project, ok := h.board(w, r)
	if !ok {
		return
	}
	words, err := h.bs.GlossaryWords(r.Context(), project)
	if err != nil {
		routekit.ErrInternalServer(w, "could not read the glossary")
		return
	}
	marks, version := board.GlossaryMarks(words)
	etag := `"` + version + `"`
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-cache")
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"project": project, "version": version, "words": words, "marks": marks})
}

// ListAll returns each team's own glossary in one owner-only page read.
func (h *GlossaryHandler) ListAll(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	if _, operator, _ := glossaryWho(r); !operator {
		routekit.WriteError(w, http.StatusForbidden, "operator_only", "Only the person at this computer reads all team glossaries.")
		return
	}

	projects, err := h.bs.ListProjects(r.Context())
	if err != nil {
		routekit.ErrInternalServer(w, "could not read the glossaries")
		return
	}
	teams := make(map[string][]board.GlossaryWord, len(projects))
	for _, project := range projects {
		words, err := h.bs.GlossaryWords(r.Context(), project.Project)
		if err != nil {
			routekit.ErrInternalServer(w, "could not read the glossaries")
			return
		}
		teams[project.Project] = words
	}
	w.Header().Set("Cache-Control", "no-store")
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"teams": teams})
}

// Show answers GET /api/board/{project}/glossary/{id}.
func (h *GlossaryHandler) Show(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	project, ok := h.board(w, r)
	if !ok {
		return
	}
	id, ok := glossaryID(w, r)
	if !ok {
		return
	}
	word, err := h.bs.GlossaryWord(r.Context(), project, id)
	if err != nil {
		routekit.ErrInternalServer(w, "could not read the glossary")
		return
	}
	if word == nil {
		routekit.ErrNotFound(w, "no such word")
		return
	}
	routekit.WriteJSON(w, http.StatusOK, word)
}

// Add answers POST /api/board/{project}/glossary: live at once, marked new when an agent added it.
func (h *GlossaryHandler) Add(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	project, ok := h.board(w, r)
	if !ok {
		return
	}
	who, operator, can := glossaryWho(r)
	if !can {
		routekit.WriteError(w, http.StatusForbidden, "member_only", "only the Operator or an agent of this board adds a word")
		return
	}
	var b glossaryBody
	if !routekit.ReadJSONMax(w, r, &b, 16384) {
		return
	}
	in := board.GlossaryWord{}
	if b.Term != nil {
		in.Term = *b.Term
	}
	if b.Meaning != nil {
		in.Meaning = *b.Meaning
	}
	if b.Note != nil {
		in.Note = *b.Note
	}
	if b.Example != nil {
		in.Example = *b.Example
	}
	if b.Aliases != nil {
		in.Aliases = *b.Aliases
	}
	if b.MatchCase != nil {
		in.MatchCase = *b.MatchCase
	}
	word, err := h.bs.AddGlossaryWord(r.Context(), project, in, who, operator)
	if err != nil {
		glossaryFailure(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusCreated, word)
}

// Edit answers PUT /api/board/{project}/glossary/{id}: what the body names changes, the rest stays. An agent only until the Operator has edited the word.
func (h *GlossaryHandler) Edit(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	project, ok := h.board(w, r)
	if !ok {
		return
	}
	who, operator, can := glossaryWho(r)
	if !can {
		routekit.WriteError(w, http.StatusForbidden, "member_only", "only the Operator or an agent of this board changes a word")
		return
	}
	id, ok := glossaryID(w, r)
	if !ok {
		return
	}
	var b glossaryBody
	if !routekit.ReadJSONMax(w, r, &b, 16384) {
		return
	}
	word, err := h.bs.EditGlossaryWord(r.Context(), project, id, board.GlossaryPatch{Term: b.Term, Meaning: b.Meaning, Note: b.Note, Example: b.Example, Aliases: b.Aliases, MatchCase: b.MatchCase}, who, operator)
	if err != nil {
		glossaryFailure(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, word)
}

// operatorOnly refuses anyone but the Operator: agents cannot remove a word.
func glossaryOperatorOnly(w http.ResponseWriter, r *http.Request, what string) bool {
	if _, operator, _ := glossaryWho(r); !operator {
		routekit.WriteError(w, http.StatusForbidden, "operator_only", "only the Operator "+what)
		return false
	}
	return true
}

// Remove answers DELETE /api/board/{project}/glossary/{id}: the Operator's alone. Posts and tasks do not change.
func (h *GlossaryHandler) Remove(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	if !glossaryOperatorOnly(w, r, "removes a word") {
		return
	}
	project, ok := h.board(w, r)
	if !ok {
		return
	}
	id, ok := glossaryID(w, r)
	if !ok {
		return
	}
	if err := h.bs.RemoveGlossaryWord(r.Context(), project, id); err != nil {
		glossaryFailure(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"removed": true})
}

// Seen answers POST /api/board/{project}/glossary/{id}/seen: the Operator opened a new word. It is not an edit.
func (h *GlossaryHandler) Seen(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	if !glossaryOperatorOnly(w, r, "marks a word seen") {
		return
	}
	project, ok := h.board(w, r)
	if !ok {
		return
	}
	id, ok := glossaryID(w, r)
	if !ok {
		return
	}
	if id < 0 {
		routekit.WriteJSON(w, http.StatusOK, map[string]any{"seen": true})
		return
	}
	if err := h.bs.MarkGlossaryWordSeen(r.Context(), project, id); err != nil {
		routekit.ErrInternalServer(w, "could not store the glossary")
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"seen": true})
}

// Ask answers POST /api/board/{project}/glossary/ask {term, message_id}: the Operator selected a word in a post and pressed "What does this mean?". One post asks the agent that wrote it to add the word. Coral writes no meaning.
func (h *GlossaryHandler) Ask(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	if !glossaryOperatorOnly(w, r, "asks what a word means") {
		return
	}
	project, ok := h.board(w, r)
	if !ok {
		return
	}
	var b struct {
		Term      string `json:"term"`
		MessageID int64  `json:"message_id"`
	}
	if !routekit.ReadJSONMax(w, r, &b, 4096) {
		return
	}
	term := strings.TrimSpace(b.Term)
	if term == "" || len([]rune(term)) > board.GlossaryTermMax || strings.ContainsAny(term, "\n\r\x00") {
		routekit.ErrBadRequest(w, "term: the selected word, up to 40 characters on one line")
		return
	}
	msg, err := h.bs.GetMessageByID(r.Context(), project, b.MessageID)
	if err != nil || msg == nil {
		routekit.ErrNotFound(w, "no such post on this board")
		return
	}
	if msg.JobTitle == "" || msg.SubscriberID == "" || msg.JobTitle == "Unknown" {
		routekit.ErrBadRequest(w, "that post has no agent to ask")
		return
	}
	n := hooks.Notices(h.bs)
	at := msg.CreatedAt
	if t, err := time.Parse(time.RFC3339, msg.CreatedAt); err == nil {
		at = t.Local().Format("15:04")
	}
	// the agent's name is a live mention the caller knows; the selected word and the time are quoted text, defused
	text := "@" + msg.JobTitle + ": the Operator asks what " + strconv.Quote(n.NoticeText(r.Context(), project, term)) + " means in your post of " + n.NoticeText(r.Context(), project, at) + ". Add it to the glossary: coral-board glossary add " + strconv.Quote(n.NoticeText(r.Context(), project, term)) + " --meaning \"…\""
	posted, err := n.PostNotice(r.Context(), project, text, "Coral Glossary")
	if err != nil {
		routekit.ErrInternalServer(w, "could not post the question")
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"asked": msg.JobTitle, "message_id": posted.ID})
}

// Register mounts the glossary's routes on r (#24907): a team's words and their meanings; reads and adds for the board's agents, the Operator removes; owner only through
// the Hub. "What does this mean?" is the Operator asking the author of a post to add a word.
func (h *GlossaryHandler) Register(r chi.Router) {
	r.Get("/api/glossaries", h.ListAll)
	r.Get("/api/board/{project}/glossary", h.List)
	r.With(routekit.RefuseSignInLink).Post("/api/board/{project}/glossary", h.Add)
	r.With(routekit.RefuseSignInLink).Post("/api/board/{project}/glossary/ask", h.Ask)
	r.Get("/api/board/{project}/glossary/{id}", h.Show)
	r.With(routekit.RefuseSignInLink).Put("/api/board/{project}/glossary/{id}", h.Edit)
	r.Delete("/api/board/{project}/glossary/{id}", h.Remove)
	r.Post("/api/board/{project}/glossary/{id}/seen", h.Seen)
}
