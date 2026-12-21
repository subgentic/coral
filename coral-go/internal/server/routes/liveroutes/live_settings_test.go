package liveroutes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Live from the Hub, slice 2 (#28289): the two switches. Both off until a person turns them on, changed only through GET and PUT /api/live/settings, by the paired owner here or through the Hub; every change is in the
// Operator's record; a change from the Hub shows a notice here; the first public link waits 15 minutes after a Hub switch-on, on this computer's clock; a switch changed starts no link.

type memSettings struct {
	mu sync.Mutex
	m  map[string]string
}

func (s *memSettings) GetSettings(context.Context) (map[string]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]string{}
	for k, v := range s.m {
		out[k] = v
	}
	return out, nil
}

func (s *memSettings) SetSetting(_ context.Context, k, v string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.m == nil {
		s.m = map[string]string{}
	}
	s.m[k] = v
	return nil
}

type swClock struct{ t time.Time }

func (c *swClock) Now() time.Time { return c.t }

type swNotice struct{ title, msg, label, link string }

type swRig struct {
	lh      *LiveHandler
	st      *memSettings
	clock   *swClock
	rows    []board.ActivityMeta
	acts    []string
	notices []swNotice
}

func newSwitchRig(t *testing.T) *swRig {
	t.Helper()
	routekittest.WithOwnerLabel(t, phoneOwner)
	h := newLiveBoard(t)
	rig := &swRig{lh: openLiveHandler(h), st: &memSettings{}, clock: &swClock{t: time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)}}
	rig.wire(rig.lh)
	return rig
}

func (r *swRig) wire(lh *LiveHandler) {
	lh.clock = r.clock
	lh.SetSettingsStore(r.st)
	lh.SetActivity(func(_ context.Context, m board.ActivityMeta, action, kind, item, version, team string) error {
		r.rows, r.acts = append(r.rows, m), append(r.acts, action+"|"+kind+"|"+item)
		return nil
	})
	lh.SetNotice(func(_ context.Context, title, msg, label, link string) {
		r.notices = append(r.notices, swNotice{title, msg, label, link})
	})
	lh.SetHubPage(func(context.Context) string { return "https://app.coralhub.dev" })
}

func (r *swRig) call(method, body string, mod func(*http.Request)) (int, string, http.Header) {
	req := httptest.NewRequest(method, "/api/live/settings", bytes.NewReader([]byte(body)))
	if mod != nil {
		mod(req)
	}
	rec := httptest.NewRecorder()
	if method == http.MethodGet {
		r.lh.GetSettings(rec, req)
	} else {
		r.lh.PutSettings(rec, req)
	}
	return rec.Code, rec.Body.String(), rec.Header()
}

func (r *swRig) state(t *testing.T) live.Switches {
	t.Helper()
	m, err := r.st.GetSettings(context.Background())
	require.NoError(t, err)
	return live.ReadSwitches(m)
}

func asOwner(r *http.Request) { asHub("owner", phoneOwner)(r) }

func TestTheTwoSwitchesAreOffUntilAPersonTurnsThemOn(t *testing.T) {
	rig := newSwitchRig(t)
	code, body, hdr := rig.call("GET", "", livePerson)
	require.Equal(t, http.StatusOK, code, body)
	assert.JSONEq(t, `{"allow_live_from_hub":false,"allow_public":false,"public_wait_until":0}`, body)
	assert.Equal(t, "no-store", hdr.Get("Cache-Control"))
	for _, k := range []string{settings.LiveFromHub, settings.LivePublic} {
		sp, ok := settings.Lookup(k)
		require.True(t, ok)
		assert.Equal(t, "false", sp.Default, k+" is off by default")
		assert.Equal(t, settings.ClassOwnRoute, sp.Class, k+": the generic settings PUT refuses it")
	}
	sp, _ := settings.Lookup(settings.LivePublicHubOnAt)
	assert.Equal(t, settings.ClassCoral, sp.Class, "the stored switch-on time is never written by a client")
}

func TestAPersonAtTheComputerTurnsASwitchOnAndOffAndItIsRecorded(t *testing.T) {
	rig := newSwitchRig(t)
	code, body, _ := rig.call("PUT", `{"allow_public":true}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
	assert.JSONEq(t, `{"allow_live_from_hub":false,"allow_public":true,"public_via":"here","public_wait_until":0}`, body, "turned on here: no wait")
	require.Len(t, rig.rows, 1)
	assert.Equal(t, "local", rig.rows[0].Actor)
	assert.Equal(t, "local", rig.rows[0].Source)
	assert.Equal(t, "off to on, here", rig.rows[0].Note)
	assert.Equal(t, []string{"live_switch|setting|allow_public"}, rig.acts)
	assert.Empty(t, rig.notices, "a person at the computer needs no notice of their own change")

	code, body, _ = rig.call("PUT", `{"allow_public":false,"allow_live_from_hub":true}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
	assert.JSONEq(t, `{"allow_live_from_hub":true,"allow_public":false,"live_from_hub_via":"here","public_via":"here","public_wait_until":0}`, body)
	assert.Equal(t, []string{"live_switch|setting|allow_public", "live_switch|setting|allow_live_from_hub", "live_switch|setting|allow_public"}, rig.acts, "two switches changed, two more rows, in a fixed order")
	assert.Equal(t, "on to off, here", rig.rows[2].Note)
}

func TestASwitchSetToWhatItIsChangesAndRecordsNothing(t *testing.T) {
	rig := newSwitchRig(t)
	code, body, _ := rig.call("PUT", `{"allow_public":false,"allow_live_from_hub":false}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
	assert.Empty(t, rig.rows)
	assert.Empty(t, rig.st.m, "nothing was written")
}

func TestTheOwnerThroughTheHubCanTurnASwitchOnAndItWaitsFifteenMinutesBeforeAPublicLink(t *testing.T) {
	rig := newSwitchRig(t)
	code, body, _ := rig.call("PUT", `{"allow_public":true}`, asOwner)
	require.Equal(t, http.StatusOK, code, body)
	want := rig.clock.t.Add(15 * time.Minute)
	assert.Contains(t, body, `"public_via":"hub"`)
	assert.Contains(t, body, `"public_by":"`+phoneOwner+`"`)
	assert.Contains(t, body, `"public_wait_until":`+itoa(want.Unix()))
	sw := rig.state(t)
	assert.True(t, sw.PublicWaiting(rig.clock.t.Add(14*time.Minute)), "still waiting at 14 minutes")
	assert.False(t, sw.PublicWaiting(want), "free at 15 minutes")

	require.Len(t, rig.rows, 1)
	assert.True(t, strings.HasPrefix(rig.rows[0].Actor, "hub:"), rig.rows[0].Actor)
	assert.NotContains(t, rig.rows[0].Actor, phoneOwner, "the record keeps an opaque id, not the label")
	assert.Equal(t, "hub", rig.rows[0].Source)
	assert.Equal(t, "off to on, from the Hub", rig.rows[0].Note)
	require.Len(t, rig.notices, 1)
	n := rig.notices[0]
	assert.Contains(t, n.msg, "Allow public links was turned on from the Hub by "+phoneOwner)
	assert.Equal(t, "Off", n.label)
	assert.Equal(t, "https://app.coralhub.dev", n.link, "the signed-in Hub page, nothing in it")
	for _, s := range []string{n.msg, n.link, rig.rows[0].Note, rig.rows[0].Actor, rig.rows[0].Title} {
		assert.NotContains(t, strings.ToLower(s), "token")
		assert.NotContains(t, s, "?")
	}
}

func TestTheWaitIsKeptByTheComputerAcrossARestartAndAClockSetBackNeverShortensIt(t *testing.T) {
	rig := newSwitchRig(t)
	code, body, _ := rig.call("PUT", `{"allow_public":true}`, asOwner)
	require.Equal(t, http.StatusOK, code, body)
	// a restart: a new handler over the same settings
	lh2 := openLiveHandler(newLiveBoard(t))
	rig.wire(lh2)
	rig.lh = lh2
	sw, err := lh2.Switches(context.Background())
	require.NoError(t, err)
	assert.True(t, sw.PublicWaiting(rig.clock.t.Add(5*time.Minute)), "the stored time survives a restart")
	// the clock set back: before the switch-on, the wait is longer, never shorter
	assert.True(t, sw.PublicWaiting(rig.clock.t.Add(-time.Hour)))
	assert.Equal(t, rig.clock.t.Add(15*time.Minute), sw.PublicWaitUntil())
	// a stored time nobody can read is a wait that is not over
	rig.st.m[settings.LivePublicHubOnAt] = "not a time"
	sw, _ = lh2.Switches(context.Background())
	assert.True(t, sw.PublicWaiting(rig.clock.t.Add(24*time.Hour)))
}

func TestEveryHubSwitchOnStartsTheWaitAgainAndAPersonHereEndsIt(t *testing.T) {
	rig := newSwitchRig(t)
	rig.call("PUT", `{"allow_public":true}`, asOwner)
	rig.clock.t = rig.clock.t.Add(10 * time.Minute)
	rig.call("PUT", `{"allow_public":false}`, asOwner)
	assert.False(t, rig.state(t).PublicWaiting(rig.clock.t), "off ends the wait")
	rig.clock.t = rig.clock.t.Add(time.Minute)
	rig.call("PUT", `{"allow_public":true}`, asOwner)
	again := rig.state(t)
	assert.Equal(t, rig.clock.t.Add(15*time.Minute), again.PublicWaitUntil(), "off then on starts it again")
	rig.call("PUT", `{"allow_public":true}`, asOwner)
	assert.Equal(t, again.PublicWaitUntil(), rig.state(t).PublicWaitUntil(), "turning on what is on restarts nothing")
	rig.call("PUT", `{"allow_public":false}`, livePerson)
	rig.call("PUT", `{"allow_public":true}`, livePerson)
	assert.False(t, rig.state(t).PublicWaiting(rig.clock.t), "a person turning it on here: no wait")
}

func TestAHubTurnOffShowsNoOffLinkAndAChangeStartsNoLink(t *testing.T) {
	rig := newSwitchRig(t)
	m, err := rig.lh.manager()
	require.NoError(t, err)
	before := len(m.List())
	rig.call("PUT", `{"allow_live_from_hub":true}`, asOwner)
	rig.call("PUT", `{"allow_live_from_hub":false}`, asOwner)
	require.Len(t, rig.notices, 2)
	assert.Equal(t, "Off", rig.notices[0].label)
	assert.Empty(t, rig.notices[1].label, "an off needs no Off button")
	assert.Empty(t, rig.notices[1].link)
	assert.Len(t, m.List(), before, "a switch change makes no link")
}

func TestOnlyTheOwnerOfThisComputerMayReadOrChangeTheSwitches(t *testing.T) {
	rig := newSwitchRig(t)
	cases := map[string]func(*http.Request){
		"a grantee":              asHub("grantee", "hub-user-9999ffff"),
		"another account's mark": asHub("owner", "hub-user-9999ffff"),
		"no role":                asHub("", phoneOwner),
		"an unstamped request": func(r *http.Request) {
			r.Header.Set(tunnel.ViaHeader, "x")
		},
		"a forged stamp": func(r *http.Request) {
			asOwner(r)
			r.Header.Set(tunnel.ViaHeader, "not-the-secret")
		},
		"an agent token here": func(r *http.Request) { livePerson(r); r.Header.Set(store.SessionTokenHeader, "some-agent-token") },
		"no caller at all":    func(r *http.Request) {},
	}
	for name, mod := range cases {
		for _, method := range []string{"GET", "PUT"} {
			code, body, _ := rig.call(method, `{"allow_public":true,"allow_live_from_hub":true}`, mod)
			assert.Contains(t, []int{http.StatusForbidden, http.StatusUnauthorized}, code, method+" "+name+": "+body)
		}
	}
	assert.Empty(t, rig.st.m, "a refused caller changed nothing")
	assert.Empty(t, rig.rows)
	assert.Empty(t, rig.notices)
}

func TestTheBodyIsExactlyTwoOptionalBooleans(t *testing.T) {
	rig := newSwitchRig(t)
	for name, body := range map[string]string{
		"empty":          ``,
		"no field":       `{}`,
		"an unknown one": `{"allow_public":true,"extra":1}`,
		"a string":       `{"allow_public":"true"}`,
		"a number":       `{"allow_public":1}`,
		"null":           `{"allow_public":null}`,
		"an array":       `[true]`,
		"trailing data":  `{"allow_public":true} {"allow_live_from_hub":true}`,
		"trailing junk":  `{"allow_public":true}x`,
		"not json":       `allow_public=true`,
		"the wait time":  `{"allow_public_hub_on_at":"2020-01-01T00:00:00Z"}`,
		"a source":       `{"allow_public_src":"here"}`,
		"too big":        `{"allow_public":true,"x":"` + strings.Repeat("a", 2048) + `"}`,
	} {
		code, out, _ := rig.call("PUT", body, asOwner)
		assert.Equal(t, http.StatusBadRequest, code, name+": "+out)
		assert.Contains(t, out, "bad_settings", name)
	}
	assert.Empty(t, rig.st.m, "no bad body changed anything")
	assert.Empty(t, rig.rows)
}

func TestTheSettingsRoutesAreClosedWhileTheGateIsShut(t *testing.T) {
	rig := newSwitchRig(t)
	rig.lh.open, rig.lh.oneAgent = false, false
	for _, method := range []string{"GET", "PUT"} {
		code, body, _ := rig.call(method, `{"allow_public":true}`, livePerson)
		assert.Equal(t, http.StatusNotFound, code, body)
		assert.Contains(t, body, "live_closed")
	}
	assert.Empty(t, rig.st.m)
}

// Turning the switch off ends the links started from the Hub, and only those: a link made here stays.
func TestTurningLiveFromTheHubOffStopsOnlyTheLinksStartedFromTheHub(t *testing.T) {
	rig := newSwitchRig(t)
	rig.call("PUT", `{"allow_live_from_hub":true}`, livePerson)
	m, err := rig.lh.manager()
	require.NoError(t, err)
	here, err := m.Create(liveHub, "team", "Operator", "lnk-11111111")
	require.NoError(t, err)
	code, body, _ := rig.call("PUT", `{"allow_live_from_hub":false}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
	l, err := m.Get(here.ID)
	require.NoError(t, err)
	assert.NotEqual(t, live.StateStopped, l.State, "a link made here is not covered")
}

func TestAHubAccountLabelIsAClosedCharsetOfFortyCharacters(t *testing.T) {
	assert.Equal(t, "alice-4f2.x@example.com", cleanHubLabel("alice-4f2.x@example.com"))
	assert.Equal(t, "albice", cleanHubLabel("al<b>ice/\\?=&#\n\t"))
	assert.Equal(t, "scriptalertscript", cleanHubLabel("<script>alert()</script>"), "markup characters are dropped")
	assert.Len(t, cleanHubLabel(strings.Repeat("a", 100)), 40)
	assert.Equal(t, "", cleanHubLabel("<>/?"))
	assert.Equal(t, "", plainHubPage("https://app.coralhub.dev/x?token=abc"), "a query is no link")
	assert.Equal(t, "", plainHubPage("https://user:pw@app.coralhub.dev"))
	assert.Equal(t, "", plainHubPage("javascript:alert(1)"))
	assert.Equal(t, "", plainHubPage("https://app.coralhub.dev/#frag"))
	assert.Equal(t, "https://app.coralhub.dev", plainHubPage("https://app.coralhub.dev"))
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

func TestAHubSwitchOnIsRefusedWhenItsRowCannotBeWritten(t *testing.T) {
	rig := newSwitchRig(t)
	rig.lh.SetActivity(func(context.Context, board.ActivityMeta, string, string, string, string, string) error {
		return errors.New("disk full")
	})
	code, body, _ := rig.call("PUT", `{"allow_public":true}`, asHub("owner", "u1"))
	assert.NotEqual(t, http.StatusOK, code, body)
	sw, err := rig.lh.Switches(context.Background())
	require.NoError(t, err)
	assert.False(t, sw.Public, "no record, no change")
	assert.True(t, sw.PublicHubOnAt.IsZero(), "and no wait started")
	assert.Empty(t, rig.notices, "and no notice for a change that did not happen")

	// a person here, or a Hub change to off, is still made when the row fails (it is logged)
	code, body, _ = rig.call("PUT", `{"allow_public":true}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
}

func TestTurningPublicLinksOffStopsEveryPublicLinkAndOnlyThose(t *testing.T) {
	rig := newSwitchRig(t)
	rig.call("PUT", `{"allow_public":true}`, livePerson)
	m, err := rig.lh.manager()
	require.NoError(t, err)
	pub, err := m.Create(liveHub, "team", "Operator", "lnk-11111111")
	require.NoError(t, err)
	_, err = m.SetViews(context.Background(), pub.ID, live.Views{Audience: live.AudiencePublic, ExpiresInS: 3600, DelayS: 30, PeriodDays: 7})
	require.NoError(t, err)
	named, err := m.Create(liveHub[:len(liveHub)-1]+"0", "team", "Operator", "lnk-11111111")
	require.NoError(t, err)
	code, body, _ := rig.call("PUT", `{"allow_public":false}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
	p, _ := m.Get(pub.ID)
	n, _ := m.Get(named.ID)
	assert.Equal(t, live.StateStopped, p.State)
	assert.NotEqual(t, live.StateStopped, n.State, "a named link is not covered by this switch")
}

// v2.2.0 slice 5 (the approved mock): a switch the Hub turns off leaves a notice that stays at this computer until dismissed, with the count of links it stopped; the notice goes when a person turns the switch back on.
func TestASwitchTheHubTurnsOffLeavesANoticeWithTheCountUntilItIsOnAgain(t *testing.T) {
	rig := newSwitchRig(t)
	code, body, _ := rig.call("PUT", `{"allow_public":true}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
	rig.notices = nil
	code, body, _ = rig.call("PUT", `{"allow_public":false}`, asOwner)
	require.Equal(t, http.StatusOK, code, body)
	require.Len(t, rig.notices, 1)
	assert.Contains(t, rig.notices[0].msg, "Allow public links was turned off from the Hub by "+phoneOwner)
	assert.Contains(t, rig.notices[0].msg, "No live links were stopped.")
	code, body, _ = rig.call("GET", "", livePerson)
	require.Equal(t, http.StatusOK, code, body)
	var v struct {
		HubNotice *hubNotice `json:"hub_notice"`
	}
	require.NoError(t, json.Unmarshal([]byte(body), &v))
	require.NotNil(t, v.HubNotice, body)
	assert.Equal(t, settings.LivePublic, v.HubNotice.Switch)
	assert.Equal(t, phoneOwner, v.HubNotice.By)
	assert.Equal(t, 0, v.HubNotice.Stopped)
	assert.Equal(t, rig.clock.t.Unix(), v.HubNotice.At)
	// a person turns it back on here: the notice is over
	code, body, _ = rig.call("PUT", `{"allow_public":true}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
	assert.NotContains(t, body, "hub_notice")
	// a switch a person turned off here leaves no notice
	code, body, _ = rig.call("PUT", `{"allow_live_from_hub":true}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
	code, body, _ = rig.call("PUT", `{"allow_live_from_hub":false}`, livePerson)
	require.Equal(t, http.StatusOK, code, body)
	assert.NotContains(t, body, "hub_notice")
}

func TestStoppedWordsReadWellForAnyCount(t *testing.T) {
	assert.Equal(t, "No live links were", stoppedWords(0))
	assert.Equal(t, "1 live link was", stoppedWords(1))
	assert.Equal(t, "2 live links were", stoppedWords(2))
}
