package liveroutes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"github.com/subgentic/coral/internal/safego"
	"io"
	"net/http"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/dropbox"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/secrets"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// Coral Live's local routes (#21047, design v4 14.4). Every one is the person's alone: never through Coral Hub (the table has no row, the golden says never, and a tunneled request is refused here too),
// never an agent's or a script's (refuseUnlessPerson), and every one answers 404 live_closed while the gate (live.Open, read once) is shut, before it reads or writes anything. No route returns a URL: the link lives on the Hub page.

// LiveHandler serves the routes. The manager is made on the first request after the gate opens, so a shut gate never touches the data folder.
type LiveHandler struct {
	bs *board.Store
	// coralDir is the data folder, read when the manager is first made (the board handler learns it after the routes are built).
	coralDir func() string
	mu       sync.Mutex
	mgr      *live.Manager
	state    func(subscriberID string) live.AgentState
	chat     func(a live.AgentRow) bool
	clock    live.Clock
	// machineID is this computer's own id (tests set it). open is the gate, read once from live.Open.
	machineID func() (string, error)
	// hubLinks: this computer's own Hub links, with whether each is active now (the router gives the store's). Unset: none.
	hubLinks func(ctx context.Context) []HubLinkInfo
	open     bool
	oneAgent bool // the one-agent scope of the gate (live.OpenOneAgent): with open false, only a link scoped to one agent can be made, taken live or pushed
	// sessions and chatRead are how the board source finds an agent's session and reads its chat (the sessions handler gives them, SetChat). Unset: no agent has chat.
	sessions live.SessionLookup
	chatRead live.ChatReader
	// activeCache keeps the set of active Hub links for linkActiveTTL: the pusher asks twice per link every second and each ask was a store read.
	// viewerHub is the Hub's list of a one-agent link's named viewers (task #25883); keptSt remembers the names on this computer.
	viewerHub   live.ViewerHub
	linkCreator live.LinkCreator // makes a link on the Hub (task #25891)
	linkStopper live.LinkStopper // tells the Hub a link is stopped (task #25947)
	keptMu      sync.Mutex
	keptSt      *keptStore
	// the two switches (v2.2.0): where they are kept, the Operator's record, the notice here and the signed-in Hub page; setMu keeps a read-change-write of them one step.
	settingsStore SettingsStore
	activity      ActivityFunc
	notice        func(ctx context.Context, title, message, linkLabel, linkURL string)
	hubPage       func(ctx context.Context) string
	setMu         sync.Mutex
	cacheMu       sync.Mutex
	cacheAt       time.Time
	cacheActive   map[string]bool
}

// linkActiveTTL is how long the active Hub links are remembered. A paused or removed Hub link has no tunnel, so a push through it is refused by the transport anyway (cloud.Manager.Live): this only bounds how
// long the check before it can be one tick behind.
const linkActiveTTL = 2 * time.Second

// SetChat gives the handler the way to find an agent's session and read its chat. Without it no agent has chat.
func (lh *LiveHandler) SetChat(s live.SessionLookup, r live.ChatReader) {
	lh.sessions, lh.chatRead = s, r
}

// New makes the handler over the board's store and data folder.
func New(bs *board.Store, coralDir func() string) *LiveHandler {
	return &LiveHandler{bs: bs, coralDir: coralDir, machineID: dropbox.MachineID, open: live.Open, oneAgent: live.OpenOneAgent}
}

// SetAgentState gives the handler the agents' working, waiting and sleeping state (the sessions the server keeps). Unset, every agent reads as idle.
func (lh *LiveHandler) SetAgentState(f func(subscriberID string) live.AgentState) { lh.state = f }

// HubLinkInfo is one of this computer's own Hub links: its id, the name the person gave it, and whether it is active now.
type HubLinkInfo struct {
	ID, Label string
	Active    bool
}

// SetHubLinks gives the handler this computer's Hub links.
func (lh *LiveHandler) SetHubLinks(f func(ctx context.Context) []HubLinkInfo) { lh.hubLinks = f }

func (lh *LiveHandler) activeLinks(ctx context.Context) []string {
	if lh.hubLinks == nil {
		return nil
	}
	var ids []string
	for _, l := range lh.hubLinks(ctx) {
		if l.Active {
			ids = append(ids, l.ID)
		}
	}
	return ids
}

// liveVia is the Hub link a live link pushes through, as the page shows it: the id, the name the person gave it (never a URL) and whether it is active now.
type liveVia struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Active bool   `json:"active"`
}

func (lh *LiveHandler) viaOf(ctx context.Context, id string) liveVia {
	v := liveVia{ID: id}
	if lh.hubLinks == nil || id == "" {
		return v
	}
	for _, l := range lh.hubLinks(ctx) {
		if l.ID == id {
			v.Active = l.Active
			if !strings.Contains(l.Label, "://") {
				v.Name = l.Label
			}
		}
	}
	return v
}

func (lh *LiveHandler) linkActive(id string) bool {
	if id == "" {
		return false
	}
	lh.cacheMu.Lock()
	defer lh.cacheMu.Unlock()
	if lh.cacheActive == nil || time.Since(lh.cacheAt) >= linkActiveTTL {
		set := map[string]bool{}
		for _, a := range lh.activeLinks(context.Background()) {
			set[a] = true
		}
		lh.cacheActive, lh.cacheAt = set, time.Now()
	}
	return lh.cacheActive[id]
}

// Run is the pusher's ticker: about every `every` (a second in production) until ctx ends it applies the clock and pushes. With the gate shut it returns at once and reads and writes nothing.
func (lh *LiveHandler) Run(ctx context.Context, send live.Transport, every time.Duration) {
	if !lh.open && !lh.oneAgent {
		return
	}
	m, err := lh.manager()
	if err != nil {
		return // no machine id: fail closed, nothing is pushed
	}
	p := live.NewPusher(m, send)
	defer p.Wipe()
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			p.Step(ctx)
		}
	}
}

func (lh *LiveHandler) manager() (*live.Manager, error) {
	lh.mu.Lock()
	defer lh.mu.Unlock()
	if lh.mgr != nil {
		return lh.mgr, nil
	}
	var st live.Store = &live.MemStore{}
	if lh.coralDir() != "" {
		st = live.FileStore{Path: filepath.Join(lh.coralDir(), "live_links.json")}
	}
	// The link is bound to this computer: a hash of its machine id (never shown or logged). A copied data folder or another computer brings it back paused.
	id, err := lh.machineID()
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256([]byte("coral-live-computer:" + id))
	computer := hex.EncodeToString(sum[:])
	state := lh.state
	m, err := live.NewManager(live.Config{
		Clock: lh.clock, Store: st, Computer: computer, LinkActive: lh.linkActive,
		Source:        func(team string) live.LiveSource { return lh.boardSource(team, state) },
		ChatAvailable: lh.chatAvailable,
		Redactor:      secrets.HubRedactor(func() bool { return true }),
		OneAgentOnly:  !lh.open,
		Switches:      lh.liveSwitches,
	})
	if err != nil {
		return nil, err
	}
	lh.mgr = m
	return m, nil
}

// boardSource is the source of one team's facts, with chat wired when the sessions handler gave the way to it.
func (lh *LiveHandler) boardSource(team string, state func(string) live.AgentState) *live.BoardSource {
	b := live.NewBoardSource(lh.bs, team, state)
	if lh.sessions != nil && lh.chatRead != nil {
		b.WithChat(lh.sessions, lh.chatRead)
	}
	return b
}

// chatAvailable: an agent has chat only when its session is known (it has a generation) and chat is tested for its CLI (jsonl.ChatSupported).
func (lh *LiveHandler) chatAvailable(a live.AgentRow) bool {
	if lh.chat != nil {
		return lh.chat(a)
	}
	return a.Generation != "" && jsonl.ChatSupported(a.Type)
}

func liveErr(w http.ResponseWriter, status int, code string) {
	routekit.WriteError(w, status, "", code)
}

// guard is the common front of every route: gate, then not through the Hub, then a person. It reports true when the request may go on.
func (lh *LiveHandler) guard(w http.ResponseWriter, r *http.Request) (*live.Manager, bool) {
	if !lh.open && !lh.oneAgent {
		liveErr(w, http.StatusNotFound, "live_closed")
		return nil, false
	}
	if cloud.Tunneled(r) {
		liveErr(w, http.StatusForbidden, "operator_only")
		return nil, false
	}
	if !routekit.HumanInputCaller(r) {
		liveErr(w, http.StatusForbidden, "operator_only")
		return nil, false
	}
	m, err := lh.manager()
	if err != nil {
		liveErr(w, http.StatusInternalServerError, "internal")
		return nil, false
	}
	return m, true
}

func liveFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, live.ErrNotFound):
		liveErr(w, http.StatusNotFound, "not_found")
	case errors.Is(err, live.ErrBadHash):
		liveErr(w, http.StatusConflict, "bad_hash")
	case errors.Is(err, live.ErrState):
		liveErr(w, http.StatusConflict, "bad_state")
	case errors.Is(err, live.ErrChatUnavailable):
		liveErr(w, http.StatusBadRequest, "chat_unavailable")
	case errors.Is(err, live.ErrBadPeriod):
		liveErr(w, http.StatusBadRequest, "bad_period")
	case errors.Is(err, live.ErrBadHubLink):
		liveErr(w, http.StatusBadRequest, "bad_hub_link")
	case errors.Is(err, live.ErrBadAgent):
		liveErr(w, http.StatusBadRequest, "bad_agent")
	case errors.Is(err, live.ErrNotAllowed):
		liveErr(w, http.StatusForbidden, "team_link_closed")
	case errors.Is(err, live.ErrBadVia):
		liveErr(w, http.StatusBadRequest, "bad_via")
	case errors.Is(err, live.ErrNotRead):
		liveErr(w, http.StatusBadRequest, "not_read")
	case errors.Is(err, live.ErrBadViews):
		liveErr(w, http.StatusBadRequest, "bad_views")
	case errors.Is(err, live.ErrPublicExpiry):
		liveErr(w, http.StatusBadRequest, "public_expiry")
	case errors.Is(err, live.ErrPublicDelay):
		liveErr(w, http.StatusBadRequest, "public_delay")
	case errors.Is(err, live.ErrPublicOff):
		liveErr(w, http.StatusForbidden, "public_off")
	case errors.Is(err, live.ErrTargetAmbiguous):
		liveErr(w, http.StatusConflict, "target_ambiguous")
	case errors.Is(err, live.ErrTargetStale):
		liveErr(w, http.StatusConflict, "target_stale")
	case errors.Is(err, live.ErrIdemConflict):
		liveErr(w, http.StatusConflict, "idempotency_conflict")
	case errors.Is(err, live.ErrBadIdemKey):
		liveErr(w, http.StatusBadRequest, "bad_idempotency_key")
	case errors.Is(err, live.ErrAlreadyLive):
		liveErr(w, http.StatusConflict, "already_live")
	case errors.Is(err, live.ErrHubDown):
		liveErr(w, http.StatusBadGateway, "hub_unavailable")
	case errors.Is(err, live.ErrHubRevoked):
		liveErr(w, http.StatusConflict, "link_stopped")
	default:
		liveErr(w, http.StatusInternalServerError, "internal")
	}
}

type liveAgentView struct {
	Key       string `json:"key"`
	Role      string `json:"role"`
	Status    string `json:"status"`
	Chat      bool   `json:"chat"`       // chat in the view that is LIVE (the approved one) when the link is live, else in the draft
	InView    bool   `json:"in_view"`    // shown to the public: in the approved snapshot of a live link (an agent that joined later is not), every agent of a draft
	DraftChat bool   `json:"draft_chat"` // the draft's chat pick, which is what the next go-live or resume would show
}

// liveDraftView is the draft the controls edit; on a live link it can differ from the approved fields next to it.
type liveDraftView struct {
	AgentKey   string `json:"agent_key"`
	ChatKey    string `json:"chat_key"`
	AgentChat  bool   `json:"agent_chat"`
	PeriodDays int    `json:"period_days"`
	ExpiresIn  string `json:"expires_in"`
	ExpiresInS int    `json:"expires_in_s"`
	DelayS     int    `json:"delay_s"`
	Audience   string `json:"audience"`
}

type liveLinkView struct {
	ID           string          `json:"id"`
	Team         string          `json:"team"`
	Hub          string          `json:"hub"`
	State        live.State      `json:"state"`
	PausedReason string          `json:"paused_reason"`
	Agents       []liveAgentView `json:"agents"`
	CreatedBy    string          `json:"created_by"`
	StartedBy    string          `json:"started_by,omitempty"` // the Hub account that started it from the Hub (untrusted text: the page shows it with textContent); "" for a link started here
	LiveSince    *time.Time      `json:"live_since,omitempty"`
	ExpiresIn    string          `json:"expires_in"`
	ExpiresInS   int             `json:"expires_in_s"`
	Audience     string          `json:"audience"`
	ExpiresAt    *time.Time      `json:"expires_at,omitempty"`
	DelayS       int             `json:"delay_s"`
	PeriodDays   int             `json:"period_days"`
	ConfirmedAt  *time.Time      `json:"confirmed_at,omitempty"`
	ReconfirmDue *time.Time      `json:"reconfirm_due,omitempty"`
	PauseAt      *time.Time      `json:"pause_at,omitempty"`
	NoticeAt     *time.Time      `json:"notice_at,omitempty"`
	LastViewedS  *int64          `json:"last_viewed_age_s,omitempty"`
	HubStops     int             `json:"hub_stop_count"`
	ChatOffWhy   string          `json:"chat_off_why,omitempty"`
	Draft        liveDraftView   `json:"draft"`
	Via          liveVia         `json:"via"`
	// Viewers is "N people can watch" for a one-agent link that is live or paused, read from the Hub when the answer was made; Read false means the Hub did not say.
	Viewers *viewerCount `json:"viewers,omitempty"`
	// StopHub is on the reply to a Stop from this computer for a one-agent link: told (the Hub revoked it), from_hub (stop it from the Hub too: a pasted Hub link, or a Hub that does not take it) or not_sent (the Hub could not be told now).
	StopHub string `json:"stop_hub,omitempty"`
}

// audienceWord is the audience a link shows: a link saved before audiences existed is named.
func audienceWord(a string) string {
	if a == live.AudiencePublic {
		return a
	}
	return live.AudienceNamed
}

// liveSwitches is the Manager's reader of the two switches: any trouble reading them is both off.
func (lh *LiveHandler) liveSwitches() live.Switches {
	sw, err := lh.Switches(context.Background())
	if err != nil {
		return live.Switches{}
	}
	return sw
}

func tp(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

func (lh *LiveHandler) view(ctx context.Context, m *live.Manager, l live.Link) liveLinkView {
	v := liveLinkView{ID: l.ID, Team: l.Team, Hub: l.HubLink, State: l.State, PausedReason: l.PausedReason, CreatedBy: l.CreatedBy, StartedBy: cleanHubLabel(l.StartedBy),
		ExpiresIn: l.Views.ExpiresIn, ExpiresInS: l.Views.ExpiresInS, Audience: audienceWord(l.Views.Audience), ExpiresAt: tp(l.ExpiresAt), DelayS: l.Views.DelayS, PeriodDays: l.Views.PeriodDays, LastViewedS: l.LastViewedS, HubStops: l.HubStops, ChatOffWhy: l.ChatOffWhy, Agents: []liveAgentView{},
		Draft: liveDraftView{AgentKey: l.Views.AgentKey, ChatKey: l.Views.ChatKey, AgentChat: l.Views.AgentChat, PeriodDays: l.Views.PeriodDays, ExpiresIn: l.Views.ExpiresIn, ExpiresInS: l.Views.ExpiresInS, DelayS: l.Views.DelayS, Audience: audienceWord(l.Views.Audience)}}
	v.Via = lh.viaOf(ctx, l.Via)
	approvedKeys := map[string]bool{}
	isLive := l.Approved != nil && l.State == live.StateLive
	draftChat := l.Views.ChatKey
	if l.Views.AgentChat {
		draftChat = l.Views.AgentKey
	}
	chatKey := draftChat
	if isLive {
		for _, k := range l.Approved.AgentKeys {
			approvedKeys[k] = true
		}
		chatKey = l.Approved.ChatKey
		v.ExpiresIn, v.ExpiresInS, v.DelayS, v.PeriodDays = l.Approved.ExpiresIn, l.Approved.ExpiresInS, l.Approved.DelayS, l.Approved.PeriodDays
		v.Audience = audienceWord(l.Approved.Audience)
	}
	if rows, err := lh.boardSource(l.Team, lh.state).Agents(ctx); err == nil {
		for _, r := range rows {
			if r.Key == "" || r.Archived {
				continue
			}
			v.Agents = append(v.Agents, liveAgentView{Key: r.Key, Role: r.Role, Status: string(live.StatusFrom(r)), Chat: r.Key == chatKey && chatKey != "", InView: !isLive || approvedKeys[r.Key], DraftChat: r.Key == draftChat && draftChat != ""})
		}
	}
	if l.State == live.StateLive || l.State == live.StatePaused {
		v.LiveSince, v.ConfirmedAt = tp(l.LiveSince), tp(l.ConfirmedAt)
		due, pause := live.Deadlines(l)
		v.ReconfirmDue, v.PauseAt, v.NoticeAt = tp(due), tp(pause), tp(live.NoticeAt(l))
	}
	return v
}

// countAll counts the viewers of every live or paused one-agent link in links, countParallel Hub calls at a time (each is up to hubTimeout), so a slow Hub does not make the list take links x 8 s. The answers keep the order of links.
func (lh *LiveHandler) countAll(ctx context.Context, links []live.Link) []*viewerCount {
	counts := make([]*viewerCount, len(links))
	var wg sync.WaitGroup
	sem := make(chan struct{}, countParallel)
	for i, l := range links {
		if l.Views.AgentKey == "" || (l.State != live.StateLive && l.State != live.StatePaused) {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer safego.Recover("liveroutes/countAll")
			// The count runs in a function that recovers its own panic and then RETURNS, so the release below happens after the panic was recovered and counted. (With wg.Done in a defer of this goroutine it ran
			// first, wg.Wait returned, and a reader of safego.Panics() right after countAll saw the old number: the flake of TestAPanicInOneViewerCountIsRecoveredAndTheOthersAreKept, task #25939.)
			counts[i] = lh.countOne(ctx, l)
			<-sem
			wg.Done()
		}()
	}
	wg.Wait()
	return counts
}

// countOne is one link's viewer count; a panic in it is recovered here (the link has no number) and it returns normally.
func (lh *LiveHandler) countOne(ctx context.Context, l live.Link) (c *viewerCount) {
	defer safego.Recover("liveroutes/countAll") // a panic in one count leaves that link without a number; it does not take the server down
	return lh.countFor(ctx, l)
}

// countParallel is how many Hub calls ListLinks has in flight at once to count viewers.
const countParallel = 4

// ListLinks: GET /api/live/links -> {"links":[...]}. It also applies the clock, so a link past its grace shows paused.
func (lh *LiveHandler) ListLinks(w http.ResponseWriter, r *http.Request) {
	m, ok := lh.guard(w, r)
	if !ok {
		return
	}
	_ = m.Tick(r.Context())
	links := m.List()
	counts := lh.countAll(r.Context(), links)
	out := []liveLinkView{}
	for i, l := range links {
		v := lh.view(r.Context(), m, l)
		v.Viewers = counts[i]
		out = append(out, v)
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"links": out, "team_open": lh.open}) // team_open: whether a team link can be made (the Settings section is for those; a one-agent link has no screen yet)
}

// CreateLink: POST /api/live/links {hub_link, team}. The draft shows every agent, chat off.
func (lh *LiveHandler) CreateLink(w http.ResponseWriter, r *http.Request) {
	if cloud.Tunneled(r) { // through the Hub: the paired owner's own call, with its own rules (live_hub.go)
		lh.createFromHub(w, r)
		return
	}
	m, ok := lh.guard(w, r)
	if !ok {
		return
	}
	var body struct {
		HubLink  string `json:"hub_link"`
		Team     string `json:"team"`
		AgentKey string `json:"agent_key"` // scope the link to ONE agent (task #23720); required while only that scope is open
		Via      string `json:"via"`       // which of this computer's own Hub links to push through; omitted when there is exactly one active
	}
	if err := routekit.DecodeJSONStrict(r, &body); err != nil {
		liveErr(w, http.StatusBadRequest, "bad_views")
		return
	}
	if subs, err := lh.bs.ListAllSubscribers(r.Context(), body.Team); err != nil || len(subs) == 0 {
		liveErr(w, http.StatusBadRequest, "bad_views")
		return
	}
	via := body.Via
	if via == "" {
		if ids := lh.activeLinks(r.Context()); len(ids) == 1 {
			via = ids[0]
		}
	}
	var l live.Link
	var err error
	if strings.TrimSpace(body.HubLink) == "" && strings.TrimSpace(body.AgentKey) != "" {
		// No pasted link id: Coral makes the link on the Hub itself (task #25891). A Hub that does not (older, opt-in off, below the version floor) answers create_unavailable and the page asks for the pasted id as before.
		l, err = lh.createOnHub(r.Context(), m, body.Team, via, body.AgentKey)
		if err != nil {
			createFail(w, err)
			return
		}
		routekit.WriteJSON(w, http.StatusOK, lh.view(r.Context(), m, l))
		return
	}
	if strings.TrimSpace(body.AgentKey) != "" { // a blank key is no scope: it is the team link, which is shut while only the one-agent scope is open (403)
		l, err = m.CreateScoped(r.Context(), body.HubLink, body.Team, "Operator", via, body.AgentKey)
	} else {
		l, err = m.Create(body.HubLink, body.Team, "Operator", via)
	}
	if err != nil {
		liveFail(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, lh.view(r.Context(), m, l))
}

// SetViews: PUT /api/live/links/{id}/views {chat_key, period_days, expires_in, delay_s}. There is no per-agent hide.
func (lh *LiveHandler) SetViews(w http.ResponseWriter, r *http.Request) {
	m, who, ok := lh.guardCall(w, r, callGuard{widen: true}, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var v live.Views
	if err := routekit.DecodeJSONStrict(r, &v); err != nil {
		liveErr(w, http.StatusBadRequest, "bad_views")
		return
	}
	if who.hub && v.Audience == live.AudiencePublic && !who.sw.Public { // a public audience cannot even be drafted from the Hub while the switch is off
		liveErr(w, http.StatusForbidden, "public_off")
		return
	}
	l, err := m.SetViews(r.Context(), chi.URLParam(r, "id"), v)
	if err != nil {
		liveFail(w, err)
		return
	}
	lh.answer(w, r, m, who, l, nil)
}

// Preview: GET /api/live/links/{id}/preview -> {hash, frame}: exactly what a viewer would see, with the withheld markers.
func (lh *LiveHandler) Preview(w http.ResponseWriter, r *http.Request) {
	m, _, ok := lh.guardCall(w, r, callGuard{widen: true}, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	p, err := m.Preview(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		liveFail(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, p)
}

type liveHashBody struct {
	Hash string `json:"hash"`
	Read bool   `json:"read"`
}

// GoLive: POST /api/live/links/{id}/go-live {hash, read:true}. The hash must be the one of the preview just read.
func (lh *LiveHandler) GoLive(w http.ResponseWriter, r *http.Request) {
	m, who, ok := lh.guardCall(w, r, callGuard{widen: true}, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var b liveHashBody
	if err := routekit.DecodeJSONStrict(r, &b); err != nil {
		liveErr(w, http.StatusBadRequest, "bad_views")
		return
	}
	if who.hub && !lh.hubPublicOK(w, m, chi.URLParam(r, "id"), who) {
		return
	}
	vc, ok := lh.readViewersBefore(w, r, m) // the Hub's list, fresh: a Hub that is down or refusing means this does not go live
	if !ok {
		return
	}
	if !lh.recordFirst(w, r, who, "go live", chi.URLParam(r, "id")) {
		return
	}
	l, err := m.GoLive(r.Context(), chi.URLParam(r, "id"), b.Hash, b.Read) // the hash of the preview just read is the person's confirm, here and through the Hub alike
	if err != nil {
		liveFail(w, err)
		return
	}
	lh.answer(w, r, m, who, l, vc)
}

// Resume: POST /api/live/links/{id}/resume {hash}: a person's confirm after a pause.
func (lh *LiveHandler) Resume(w http.ResponseWriter, r *http.Request) {
	m, who, ok := lh.guardCall(w, r, callGuard{widen: true}, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var b liveHashBody
	if err := routekit.DecodeJSONStrict(r, &b); err != nil {
		liveErr(w, http.StatusBadRequest, "bad_views")
		return
	}
	if who.hub && !lh.hubPublicOK(w, m, chi.URLParam(r, "id"), who) {
		return
	}
	vc, ok := lh.readViewersBefore(w, r, m)
	if !ok {
		return
	}
	if !lh.recordFirst(w, r, who, "resume", chi.URLParam(r, "id")) {
		return
	}
	l, err := m.Resume(r.Context(), chi.URLParam(r, "id"), b.Hash)
	if err != nil {
		liveFail(w, err)
		return
	}
	lh.answer(w, r, m, who, l, vc)
}

func (lh *LiveHandler) simple(w http.ResponseWriter, r *http.Request, do func(m *live.Manager, id string) (live.Link, error)) {
	lh.simpleWith(w, r, lh.guard, do)
}

func (lh *LiveHandler) simpleWith(w http.ResponseWriter, r *http.Request, guard func(http.ResponseWriter, *http.Request) (*live.Manager, bool), do func(m *live.Manager, id string) (live.Link, error)) {
	m, ok := guard(w, r)
	if !ok {
		return
	}
	var empty struct{}
	if err := routekit.DecodeJSONStrict(r, &empty); err != nil && !errors.Is(err, io.EOF) {
		liveErr(w, http.StatusBadRequest, "bad_views")
		return
	}
	l, err := do(m, chi.URLParam(r, "id"))
	if err != nil {
		liveFail(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, lh.view(r.Context(), m, l))
}

// Reconfirm: POST /api/live/links/{id}/reconfirm {}.
func (lh *LiveHandler) Reconfirm(w http.ResponseWriter, r *http.Request) {
	lh.simple(w, r, func(m *live.Manager, id string) (live.Link, error) {
		if l, err := m.Get(id); err == nil && l.Views.AgentKey != "" { // a confirm reads the Hub's list again first
			if _, err := lh.hubList(r.Context(), l); err != nil && !errors.Is(err, live.ErrViewersUnsupported) {
				return live.Link{}, err
			}
		}
		return m.Reconfirm(id)
	})
}

// Pause: POST /api/live/links/{id}/pause {}.
func (lh *LiveHandler) Pause(w http.ResponseWriter, r *http.Request) {
	m, who, ok := lh.guardCall(w, r, callGuard{narrow: true}, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var empty struct{}
	if err := routekit.DecodeJSONStrict(r, &empty); err != nil && !errors.Is(err, io.EOF) {
		liveErr(w, http.StatusBadRequest, "bad_views")
		return
	}
	l, err := m.Pause(chi.URLParam(r, "id"))
	if err != nil {
		liveFail(w, err)
		return
	}
	lh.recordAfter(r, who, "pause", l.ID)
	lh.answer(w, r, m, who, l, nil)
}

// Stop: POST /api/live/links/{id}/stop {}: at once, and it wins. The one Live action a phone may take (#25887): through Coral Hub only the account this computer is linked to (the table's owner row
// refuses everyone else); every other Live action stays on this computer.
func (lh *LiveHandler) Stop(w http.ResponseWriter, r *http.Request) {
	if !cloud.Tunneled(r) {
		m, ok := lh.guardStop(w, r)
		if !ok {
			return
		}
		var empty struct{}
		if err := routekit.DecodeJSONStrict(r, &empty); err != nil && !errors.Is(err, io.EOF) {
			liveErr(w, http.StatusBadRequest, "bad_views")
			return
		}
		l, err := m.Stop(chi.URLParam(r, "id"))
		if err != nil {
			liveFail(w, err)
			return
		}
		outcome := lh.tellHubStopped(r.Context(), l)
		v := lh.view(r.Context(), m, l)
		v.StopHub = outcome
		routekit.WriteJSON(w, http.StatusOK, v)
		return
	}
	// through the Hub the answer is exactly {"outcome":"stopped"} (a repeat Stop the same): the Hub takes nothing more, and the link's views, agents and Hub link stay on this computer
	m, ok := lh.guardStop(w, r)
	if !ok {
		return
	}
	var empty struct{}
	if err := routekit.DecodeJSONStrict(r, &empty); err != nil && !errors.Is(err, io.EOF) {
		liveErr(w, http.StatusBadRequest, "bad_views")
		return
	}
	l, err := m.Stop(chi.URLParam(r, "id"))
	if err != nil {
		liveFail(w, err)
		return
	}
	lh.tellHubStopped(r.Context(), l)
	lh.recordAfter(r, hubCall{settingsCaller: lh.stopCaller(r)}, "stop", l.ID)
	routekit.WriteJSON(w, http.StatusOK, map[string]string{"outcome": "stopped"})
}

// maxStopTargets is the most links StopTargets lists.
const maxStopTargets = 100

type stopTarget struct {
	ID       string     `json:"id"`
	Team     string     `json:"team"`
	AgentKey string     `json:"agent_key"`
	State    live.State `json:"state"`
}

// StopTargets: GET /api/live/links/stop-targets -> {"links":[{id,team,agent_key,state}]}: the owner's one-agent links a phone can Stop (#25896), in id order, at most 100. Nothing else about a link is in it: no viewer,
// no address, no Hub link. The same owner checks as Stop.
func (lh *LiveHandler) StopTargets(w http.ResponseWriter, r *http.Request) {
	m, ok := lh.guardStop(w, r)
	if !ok {
		return
	}
	_ = m.Tick(r.Context())
	out := []stopTarget{}
	for _, l := range m.List() {
		if l.Views.AgentKey == "" {
			continue
		}
		out = append(out, stopTarget{ID: l.ID, Team: l.Team, AgentKey: l.Views.AgentKey, State: l.State})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	if len(out) > maxStopTargets {
		out = out[:maxStopTargets]
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"links": out})
}

// guardStop is guard for Stop: a request from this computer goes the usual way; one through the Hub must be the connector's own stamped request from the owner of this computer's link.
func (lh *LiveHandler) guardStop(w http.ResponseWriter, r *http.Request) (*live.Manager, bool) {
	if !cloud.Tunneled(r) {
		return lh.guard(w, r)
	}
	if !lh.open && !lh.oneAgent {
		liveErr(w, http.StatusNotFound, "live_closed")
		return nil, false
	}
	if !cloud.TunneledAuthentic(r) || routekit.RefuseNonOwner(w, r) {
		if !cloud.TunneledAuthentic(r) {
			liveErr(w, http.StatusForbidden, "operator_only")
		}
		return nil, false
	}
	if !routekit.HubOwnerRequest(r).Owner || !routekit.HumanInputCaller(r) { // fail closed: the owner stamp, checked by the same code as every owner route
		liveErr(w, http.StatusForbidden, "owner_only")
		return nil, false
	}
	m, err := lh.manager()
	if err != nil {
		liveErr(w, http.StatusInternalServerError, "internal")
		return nil, false
	}
	return m, true
}

// Register mounts the Coral Live routes on r (the server gives it the router with its sign-in-link refusal).
func (lh *LiveHandler) Register(r chi.Router) {
	r.Get("/api/live/links", lh.ListLinks)
	r.Post("/api/live/links", lh.CreateLink)
	r.Get("/api/live/links/stop-targets", lh.StopTargets)
	r.Get("/api/live/settings", lh.GetSettings)
	r.Put("/api/live/settings", lh.PutSettings)
	r.Put("/api/live/links/{id}/views", lh.SetViews)
	r.Get("/api/live/links/{id}/preview", lh.Preview)
	r.Post("/api/live/links/{id}/go-live", lh.GoLive)
	r.Post("/api/live/links/{id}/reconfirm", lh.Reconfirm)
	r.Post("/api/live/links/{id}/pause", lh.Pause)
	r.Post("/api/live/links/{id}/resume", lh.Resume)
	r.Post("/api/live/links/{id}/renew", lh.RenewLink)
	r.Post("/api/live/links/{id}/stop", lh.Stop)
	r.Get("/api/live/links/{id}/viewers", lh.ListViewers)
	r.Post("/api/live/links/{id}/viewers", lh.AddViewer)
	r.Post("/api/live/links/{id}/viewers/forget", lh.ForgetViewer)
	r.Post("/api/live/links/{id}/viewers/{vid}/remove", lh.RemoveViewer)
}
