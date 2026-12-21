package liveroutes

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/settings"
)

// Coral Live from the Hub, slice 2 (v2.2.0, #28289): the two switches, allow_live_from_hub and allow_public, both off until a person turns them on. GET and PUT /api/live/settings are the only way to read or change
// them (both are own-route settings: the generic settings PUT refuses them). The paired owner may use them here or through the Hub (the table's owner row, and this file asks for the owner stamp again); an
// agent token, an unstamped request, a non-owner and a tunneled grantee are refused. A change starts no link. Turning a switch off stops, at once, the links it covers.

// SettingsStore is where the switches are kept: the settings table.
type SettingsStore interface {
	GetSettings(ctx context.Context) (map[string]string, error)
	SetSetting(ctx context.Context, key, value string) error
}

// ActivityFunc writes one row of the Operator's record (the board's RecordActivity).
type ActivityFunc func(ctx context.Context, m board.ActivityMeta, action, kind, item, version, team string) error

// SetSettingsStore gives the handler the settings the two switches are kept in. Without it the routes answer 503.
func (lh *LiveHandler) SetSettingsStore(s SettingsStore) { lh.settingsStore = s }

// SetActivity gives the handler the Operator's record: every change of a switch writes a row.
func (lh *LiveHandler) SetActivity(f ActivityFunc) { lh.activity = f }

// SetNotice gives the handler the way to tell the person at this computer (a toast): title, message and an optional link to the signed-in Hub page.
func (lh *LiveHandler) SetNotice(f func(ctx context.Context, title, message, linkLabel, linkURL string)) {
	lh.notice = f
}

// SetHubPage gives the handler the address of the signed-in Hub page where the switches can be turned off ("" when it does not know one). Only the page: never a token or a bearer link.
func (lh *LiveHandler) SetHubPage(f func(ctx context.Context) string) { lh.hubPage = f }

// Switches reads the two switches now. A later slice (public links, links started from the Hub) asks it before it lets one through.
func (lh *LiveHandler) Switches(ctx context.Context) (live.Switches, error) {
	if lh.settingsStore == nil {
		return live.Switches{}, errNoSettings
	}
	m, err := lh.settingsStore.GetSettings(ctx)
	if err != nil {
		return live.Switches{}, err
	}
	return live.ReadSwitches(m), nil
}

var errNoSettings = &settingsError{"no settings store"}

type settingsError struct{ s string }

func (e *settingsError) Error() string { return e.s }

// switchesView is what GET and PUT answer. The "by" fields are untrusted text (closed charset, 40 characters) and the page shows them with textContent.
type switchesView struct {
	AllowLiveFromHub bool   `json:"allow_live_from_hub"`
	AllowPublic      bool   `json:"allow_public"`
	LiveFromHubVia   string `json:"live_from_hub_via,omitempty"` // "here" or "hub": who last changed it
	LiveFromHubBy    string `json:"live_from_hub_by,omitempty"`  // the Hub account's label, when via is "hub"
	PublicVia        string `json:"public_via,omitempty"`
	PublicBy         string `json:"public_by,omitempty"`
	// PublicWaitUntil is when a public link may first go live, in unix seconds: 15 minutes after the Hub turned the public switch on. 0 when there is no wait.
	PublicWaitUntil int64 `json:"public_wait_until"`
	// HubNotice is the last switch the Hub turned off while it is still off: which, by whom (untrusted text), when, and how many links were stopped. The page shows it until it is dismissed.
	HubNotice *hubNotice `json:"hub_notice,omitempty"`
}

type hubNotice struct {
	Switch  string `json:"switch"`
	By      string `json:"by"`
	At      int64  `json:"at"`
	Stopped int    `json:"stopped"`
}

func viewOfSwitches(s live.Switches) switchesView {
	v := switchesView{AllowLiveFromHub: s.FromHub, AllowPublic: s.Public}
	v.LiveFromHubVia, v.LiveFromHubBy = splitSrc(s.FromHubSrc)
	v.PublicVia, v.PublicBy = splitSrc(s.PublicSrc)
	v.HubNotice = parseHubNotice(s)
	if s.Public {
		if u := s.PublicWaitUntil(); !u.IsZero() {
			v.PublicWaitUntil = u.Unix()
		}
	}
	return v
}

// parseHubNotice reads the stored notice. It shows only while the switch it names is still off, and only when it is whole: a known switch, a cleaned label, a time and a small count.
func parseHubNotice(s live.Switches) *hubNotice {
	f := strings.Split(s.HubNotice, "|")
	if len(f) != 4 || (f[0] != settings.LiveFromHub && f[0] != settings.LivePublic) {
		return nil
	}
	if f[0] == settings.LiveFromHub && s.FromHub || f[0] == settings.LivePublic && s.Public {
		return nil
	}
	at, err1 := strconv.ParseInt(f[2], 10, 64)
	n, err2 := strconv.Atoi(f[3])
	if err1 != nil || err2 != nil || at <= 0 || n < 0 || n > 10000 {
		return nil
	}
	return &hubNotice{Switch: f[0], By: cleanHubLabel(f[1]), At: at, Stopped: n}
}

// splitSrc turns the stored "here" or "hub:<label>" into its two words. A value that is neither reads as nothing.
func splitSrc(src string) (via, by string) {
	switch {
	case src == "here":
		return "here", ""
	case strings.HasPrefix(src, "hub:"):
		return "hub", cleanHubLabel(strings.TrimPrefix(src, "hub:"))
	}
	return "", ""
}

// maxHubLabel is the longest account label kept.
const maxHubLabel = 40

// cleanHubLabel keeps a Hub account's label to a closed set of characters and 40 of them: letters, digits, space, and . _ - @ +. It is text a person reads, never typed to an agent and never part of a link.
func cleanHubLabel(s string) string {
	var b strings.Builder
	n := 0
	for _, r := range s {
		ok := r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == ' ' || r == '.' || r == '_' || r == '-' || r == '@' || r == '+'
		if !ok {
			continue
		}
		b.WriteRune(r)
		if n++; n == maxHubLabel {
			break
		}
	}
	return strings.TrimSpace(b.String())
}

// settingsCaller is who is asking, as this file needs it.
type settingsCaller struct {
	hub   bool   // came through Coral Hub
	label string // the Hub account's label (cleaned), "" here
	actor string // the Operator's record's word for who: "local" or "hub:" and an opaque id
}

// guardSettings is the front of both routes: the gate, then a person at this computer, or the connector's own stamped request from the owner of this computer's link. It reports false after it has answered.
func (lh *LiveHandler) guardSettings(w http.ResponseWriter, r *http.Request) (settingsCaller, bool) {
	if !lh.open && !lh.oneAgent {
		liveErr(w, http.StatusNotFound, "live_closed")
		return settingsCaller{}, false
	}
	if lh.settingsStore == nil {
		liveErr(w, http.StatusServiceUnavailable, "unavailable")
		return settingsCaller{}, false
	}
	if !cloud.Tunneled(r) {
		if !routekit.HumanInputCaller(r) {
			liveErr(w, http.StatusForbidden, "operator_only")
			return settingsCaller{}, false
		}
		return settingsCaller{actor: "local"}, true
	}
	if !cloud.TunneledAuthentic(r) {
		liveErr(w, http.StatusForbidden, "operator_only")
		return settingsCaller{}, false
	}
	if routekit.RefuseNonOwner(w, r) {
		return settingsCaller{}, false
	}
	id := routekit.HubOwnerRequest(r)
	if !id.Owner || !routekit.HumanInputCaller(r) { // fail closed: the owner stamp, checked by the same code as every owner route
		liveErr(w, http.StatusForbidden, "owner_only")
		return settingsCaller{}, false
	}
	return settingsCaller{hub: true, label: cleanHubLabel(id.Pseudo), actor: hubActor(id)}, true
}

// hubActor is the record's word for a Hub account: its stable id when the machine is a team's, else a short hash of the label (never the label itself).
func hubActor(id routekit.CallerIdentity) string {
	switch {
	case id.Owner && id.HubUserID != "":
		return "hub:" + id.HubUserID
	case id.Owner && id.Pseudo != "":
		sum := sha256.Sum256([]byte(id.Pseudo))
		return "hub:" + hex.EncodeToString(sum[:6])
	}
	return "hub:unknown"
}

func (lh *LiveHandler) now() time.Time {
	if lh.clock != nil {
		return lh.clock.Now()
	}
	return time.Now()
}

// GetSettings: GET /api/live/settings.
func (lh *LiveHandler) GetSettings(w http.ResponseWriter, r *http.Request) {
	if _, ok := lh.guardSettings(w, r); !ok {
		return
	}
	s, err := lh.Switches(r.Context())
	if err != nil {
		liveErr(w, http.StatusInternalServerError, "internal")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	routekit.WriteJSON(w, http.StatusOK, viewOfSwitches(s))
}

// switchKeys are the two fields of the PUT body, and nothing else is allowed in it.
var switchKeys = []string{settings.LiveFromHub, settings.LivePublic}

// parseSwitchBody reads the closed body: a JSON object with only allow_live_from_hub and allow_public, each exactly true or false, at least one present, nothing after it. Anything else is no change.
func parseSwitchBody(r *http.Request) (map[string]bool, bool) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, 1<<10+1))
	if err != nil || len(raw) > 1<<10 {
		return nil, false
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	var m map[string]json.RawMessage
	if err := dec.Decode(&m); err != nil || m == nil {
		return nil, false
	}
	if _, err := dec.Token(); err != io.EOF { // data after the object
		return nil, false
	}
	out := map[string]bool{}
	for k, v := range m {
		known := false
		for _, want := range switchKeys {
			known = known || k == want
		}
		if !known {
			return nil, false
		}
		switch string(bytes.TrimSpace(v)) {
		case "true":
			out[k] = true
		case "false":
			out[k] = false
		default:
			return nil, false
		}
	}
	if len(out) == 0 {
		return nil, false
	}
	return out, true
}

func boolWord(b bool) string {
	if b {
		return "True"
	}
	return "False"
}

func onOff(b bool) string {
	if b {
		return "on"
	}
	return "off"
}

// PutSettings: PUT /api/live/settings {"allow_live_from_hub":bool,"allow_public":bool}, either or both. It answers the switches as GET does. A switch set to the value it has changes nothing and writes nothing.
func (lh *LiveHandler) PutSettings(w http.ResponseWriter, r *http.Request) {
	who, ok := lh.guardSettings(w, r)
	if !ok {
		return
	}
	body, ok := parseSwitchBody(r)
	if !ok {
		liveErr(w, http.StatusBadRequest, "bad_settings")
		return
	}
	lh.setMu.Lock()
	defer lh.setMu.Unlock()
	ctx := r.Context()
	cur, err := lh.Switches(ctx)
	if err != nil {
		liveErr(w, http.StatusInternalServerError, "internal")
		return
	}
	for _, key := range switchKeys { // a fixed order, so two switches in one body are recorded the same way each time
		want, present := body[key]
		if !present {
			continue
		}
		old := cur.FromHub
		if key == settings.LivePublic {
			old = cur.Public
		}
		if old == want {
			continue
		}
		if err := lh.changeSwitch(ctx, who, key, old, want); err != nil {
			slog.Warn("[live] could not change a switch", "switch", key, "error", err)
			liveErr(w, http.StatusInternalServerError, "internal")
			return
		}
	}
	s, err := lh.Switches(ctx)
	if err != nil {
		liveErr(w, http.StatusInternalServerError, "internal")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	routekit.WriteJSON(w, http.StatusOK, viewOfSwitches(s))
}

// changeSwitch writes one switch: the value, who changed it, the time a Hub switch-on of the public switch starts its wait, then the Operator's record and, for a change from the Hub, a notice here. Turning one off ends the links it
// covers last, so a failure there never leaves the switch on.
func (lh *LiveHandler) changeSwitch(ctx context.Context, who settingsCaller, key string, old, want bool) error {
	src := "here"
	if who.hub {
		src = "hub:" + who.label
	}
	srcKey := settings.LiveFromHubSrc
	if key == settings.LivePublic {
		srcKey = settings.LivePublicSrc
	}
	// A switch the Hub turns ON is recorded first, and the change is refused if the record cannot be written: it never happens with no row (Security's SHOULD on slice 2). Every other change is recorded after it, and a
	// failed row is logged.
	hubOn := who.hub && want
	if hubOn {
		if err := lh.recordSwitch(ctx, who, key, old, want); err != nil {
			return err
		}
	}
	if err := lh.settingsStore.SetSetting(ctx, key, boolWord(want)); err != nil {
		return err
	}
	if err := lh.settingsStore.SetSetting(ctx, srcKey, src); err != nil {
		return err
	}
	if key == settings.LivePublic { // only a Hub switch-on starts the wait; a person turning it on here, or any off, clears it
		at := ""
		if want && who.hub {
			at = lh.now().UTC().Format(time.RFC3339Nano)
		}
		if err := lh.settingsStore.SetSetting(ctx, settings.LivePublicHubOnAt, at); err != nil {
			return err
		}
	}
	if !hubOn {
		if err := lh.recordSwitch(ctx, who, key, old, want); err != nil {
			slog.Warn("[live] could not record a switch change in the Operator's record", "switch", key, "error", err)
		}
	}
	stopped := 0
	var err error
	if !want {
		stopped, err = lh.stopCovered(key)
	}
	if who.hub {
		if !want { // kept for the page: the notice at this computer stays until it is dismissed
			note := key + "|" + who.label + "|" + strconv.FormatInt(lh.now().Unix(), 10) + "|" + strconv.Itoa(stopped)
			if e := lh.settingsStore.SetSetting(ctx, settings.LiveHubNotice, note); e != nil {
				slog.Warn("[live] could not keep the switch notice", "error", e)
			}
		}
		lh.noticeSwitch(ctx, who, key, want, stopped)
	}
	return err
}

// recordSwitch writes the Operator's row: who, the switch, old to new and where from. With no recorder wired it is an error.
func (lh *LiveHandler) recordSwitch(ctx context.Context, who settingsCaller, key string, old, want bool) error {
	if lh.activity == nil {
		return errNoRecorder
	}
	source, from := "local", "here"
	if who.hub {
		source, from = "hub", "from the Hub"
	}
	m := board.ActivityMeta{Actor: who.actor, Source: source, Title: key, Note: onOff(old) + " to " + onOff(want) + ", " + from}
	return lh.activity(context.WithoutCancel(ctx), m, board.ActLiveSwitch, "setting", key, "", "")
}

var errNoRecorder = &settingsError{"no Operator record"}

// noticeSwitch tells the person at this computer that the Hub changed a switch. When it was turned on, the notice offers Off, which opens the signed-in Hub page (an address with no query, no sign-in token and no
// bearer value in it).
func (lh *LiveHandler) noticeSwitch(ctx context.Context, who settingsCaller, key string, want bool, stopped int) {
	if lh.notice == nil {
		return
	}
	name := "Allow Live from the Hub"
	if key == settings.LivePublic {
		name = "Allow public links"
	}
	by := who.label
	if by == "" {
		by = "a Hub account"
	}
	msg := name + " was turned " + onOff(want) + " from the Hub by " + by + "."
	if !want {
		msg += " " + stoppedWords(stopped) + " stopped."
	}
	label, link := "", ""
	if want && lh.hubPage != nil {
		if u := plainHubPage(lh.hubPage(ctx)); u != "" {
			label, link = "Off", u
		}
	}
	lh.notice(ctx, "Coral Live switch changed", msg, label, link)
}

// plainHubPage keeps a Hub page address only when it is a plain http(s) address: a host, no user, no query, no fragment. Anything else is no link.
func plainHubPage(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" {
		return ""
	}
	return u.String()
}

// stopCovered stops, at once, every link the switch that was just turned off covers. allow_live_from_hub covers the links started from the Hub; allow_public covers every public link, whoever started it.
func (lh *LiveHandler) stopCovered(key string) (int, error) {
	m, err := lh.manager()
	if err != nil {
		return 0, err
	}
	var stopped []live.Link
	switch key {
	case settings.LiveFromHub:
		stopped, err = m.StopWhere(func(l live.Link) bool { return l.StartedBy != "" })
	case settings.LivePublic:
		stopped, err = m.StopWhere(func(l live.Link) bool { return l.Public() })
	}
	return len(stopped), err
}

// stoppedWords is "No live links were", "1 live link was" or "N live links were": the count the notice gives.
func stoppedWords(n int) string {
	switch n {
	case 0:
		return "No live links were"
	case 1:
		return "1 live link was"
	}
	return strconv.Itoa(n) + " live links were"
}
