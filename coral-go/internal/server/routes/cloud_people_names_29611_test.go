package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/devicekey"
)

// Task #29611 part B (Hub #382364): a Coral Hub person names themselves; here beats self; the name rules, the stamp pair and the rate limit.

const (
	nameUserA = "hub-user-00000a0a"
	nameUserB = "hub-user-00000b0b"
)

func freshLimiter(t *testing.T) {
	t.Helper()
	old := selfNameLimiter
	selfNameLimiter = &nameLimiter{max: 5, window: time.Hour}
	t.Cleanup(func() { selfNameLimiter = old })
}

func putMe(link, user, name string) *http.Request {
	b, _ := json.Marshal(map[string]string{"name": name})
	r := peopleStamped(tunneledHub(httptest.NewRequest(http.MethodPut, "/api/people/me/name", strings.NewReader(string(b)))), link, user)
	return r.WithContext(devicekey.WithRelayed(r.Context(), devicekey.Relayed{Kind: devicekey.PersonSelfName, Method: "PUT", Path: "/api/people/me/name"})) // the guard verified a signature (the server test proves the guard)
}

func putMeUnsigned(link, user, name string) *http.Request {
	b, _ := json.Marshal(map[string]string{"name": name})
	return peopleStamped(tunneledHub(httptest.NewRequest(http.MethodPut, "/api/people/me/name", strings.NewReader(string(b)))), link, user)
}

func getMe(link, user string) *http.Request {
	return peopleStamped(tunneledHub(httptest.NewRequest(http.MethodGet, "/api/people/me", nil)), link, user)
}

func TestAnUnsignedHubPutOfAPersonsNameIsRefusedBeforeAnythingIsRead(t *testing.T) {
	freshLimiter(t)
	p := newPeopleRig(t)
	for i := 0; i < 7; i++ { // the refusals do not use up the person's five writes
		code, out := p.do(t, putMeUnsigned(managedLink, nameUserA, "Dana"))
		require.Equal(t, http.StatusForbidden, code)
		require.Equal(t, "device_required", out["error"])
	}
	require.Empty(t, mustName(t, p, managedLink, nameUserA))
	code, _ := p.do(t, putMe(managedLink, nameUserA, "Dana"))
	require.Equal(t, http.StatusOK, code)
	// this computer's own dashboard names anyone without a signature
	require.NoError(t, p.bs.SetHubPersonName(context.Background(), managedLink, nameUserB, "Eli", board.NameSetBySelf))
	kB, _ := p.bs.PersonKey(context.Background(), managedLink, nameUserB)
	code, _ = p.do(t, dashboardRequest(httptest.NewRequest(http.MethodPut, "/api/people/"+kB+"/name", strings.NewReader(`{"name":"Eli P"}`))))
	require.Equal(t, http.StatusOK, code)
}

func TestACoralHubPersonNamesThemselvesAndOnlyThemselves(t *testing.T) {
	freshLimiter(t)
	p := newPeopleRig(t)
	code, out := p.do(t, putMe(managedLink, nameUserA, "  Dana   Kim "))
	require.Equal(t, http.StatusOK, code, out)
	require.Equal(t, "Dana Kim", out["name"])
	// the other person on the same Hub is untouched, and a body that names a key or a pair changes nothing
	b := peopleStamped(tunneledHub(httptest.NewRequest(http.MethodPut, "/api/people/me/name", strings.NewReader(`{"name":"Eli Park","key":"x","link_id":"`+managedLink+`","hub_user":"`+nameUserA+`"}`))), managedLink, nameUserB)
	b = b.WithContext(devicekey.WithRelayed(b.Context(), devicekey.Relayed{Kind: devicekey.PersonSelfName, Method: "PUT", Path: "/api/people/me/name"}))
	code, out = p.do(t, b)
	require.Equal(t, http.StatusOK, code, out)
	n, _ := p.bs.HubPersonName(context.Background(), managedLink, nameUserA)
	require.Equal(t, "Dana Kim", n)
	n, _ = p.bs.HubPersonName(context.Background(), managedLink, nameUserB)
	require.Equal(t, "Eli Park", n)

	// GET /api/people/me: the name, in exactly the five fields
	code, out = p.do(t, getMe(managedLink, nameUserA))
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, "Dana Kim", out["name"])
	require.Len(t, out, 5)
	for _, k := range []string{"name", "from", "kind", "max", "computer"} {
		require.Contains(t, out, k)
	}

	// the people read: a Hub viewer sees the Coral Hub person's name and the fixed source text, the dashboard also who gave it
	code, out = p.do(t, peopleStamped(tunneledHub(httptest.NewRequest(http.MethodGet, "/api/people", nil)), managedLink, nameUserB))
	require.Equal(t, http.StatusOK, code)
	kA, _ := p.bs.PersonKey(context.Background(), managedLink, nameUserA)
	row := rowByKey(t, out, kA)
	require.Equal(t, map[string]any{"key": kA, "name": "Dana Kim", "from": "Coral Hub", "kind": "coral-hub", "n": row["n"]}, row)
	code, out = p.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/people", nil)))
	require.Equal(t, http.StatusOK, code)
	row = rowByKey(t, out, kA)
	require.Equal(t, "Dana Kim", row["name"])
	require.Equal(t, "self", row["set"])
}

func rowByKey(t *testing.T, out map[string]any, key string) map[string]any {
	t.Helper()
	for _, one := range out["people"].([]any) {
		if m := one.(map[string]any); m["key"] == key {
			return m
		}
	}
	require.Failf(t, "no such row", key)
	return nil
}

func TestTheNameSetAtThisComputerBeatsTheOneAPersonTypes(t *testing.T) {
	freshLimiter(t)
	p := newPeopleRig(t)
	ctx := context.Background()
	code, _ := p.do(t, putMe(managedLink, nameUserA, "Dana"))
	require.Equal(t, http.StatusOK, code)
	kA, _ := p.bs.PersonKey(ctx, managedLink, nameUserA)
	dash := func(name string) *http.Request {
		return dashboardRequest(httptest.NewRequest(http.MethodPut, "/api/people/"+kA+"/name", strings.NewReader(`{"name":`+peopleJSON(name)+`}`)))
	}
	// the row must exist for the dashboard to find the person by key: the posts or inputs make it; a stored name does too
	code, out := p.do(t, dash("Dana at the desk"))
	require.Equal(t, http.StatusOK, code, out)
	code, out = p.do(t, putMe(managedLink, nameUserA, "Mine"))
	require.Equal(t, http.StatusConflict, code)
	require.Equal(t, "name_set_here", out["code"])
	require.Equal(t, "Dana at the desk", mustName(t, p, managedLink, nameUserA))
	// cleared at this computer, the person may name themselves again
	code, _ = p.do(t, dash(""))
	require.Equal(t, http.StatusOK, code)
	code, _ = p.do(t, putMe(managedLink, nameUserA, "Mine"))
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, "Mine", mustName(t, p, managedLink, nameUserA))
}

func mustName(t *testing.T, p *peopleRig, link, user string) string {
	t.Helper()
	n, err := p.bs.HubPersonName(context.Background(), link, user)
	require.NoError(t, err)
	return n
}

func TestASelfNameWriteNeedsAWholeStampAndIsLimited(t *testing.T) {
	freshLimiter(t)
	p := newPeopleRig(t)
	// no person behind the stamp: never a link-wide row
	code, _ := p.do(t, putMe(managedLink, "", "Dana"))
	require.Equal(t, http.StatusForbidden, code)
	require.Empty(t, mustName(t, p, managedLink, ""))
	// a request the connector did not stamp, and one for a link that is not here
	r := httptest.NewRequest(http.MethodPut, "/api/people/me/name", strings.NewReader(`{"name":"Dana"}`))
	code, _ = p.do(t, r)
	require.Equal(t, http.StatusForbidden, code)
	code, _ = p.do(t, putMe("lnk-0000dead", nameUserA, "Dana"))
	require.Equal(t, http.StatusForbidden, code)
	// the person's own rate: five writes an hour, the sixth is refused; another person is not held back
	for i, n := range []string{"Dana", "Dana B", "Dana C", "Dana D", "Dana E"} {
		code, out := p.do(t, putMe(managedLink, nameUserA, n))
		require.Equal(t, http.StatusOK, code, "write %d: %v", i+1, out)
	}
	code, out := p.do(t, putMe(managedLink, nameUserA, "Dana F"))
	require.Equal(t, http.StatusTooManyRequests, code)
	require.Equal(t, "too_many", out["code"])
	require.Equal(t, "Dana E", mustName(t, p, managedLink, nameUserA))
	code, _ = p.do(t, putMe(managedLink, nameUserB, "Eli"))
	require.Equal(t, http.StatusOK, code)
	// the window moves: an hour later the person may write again
	l := &nameLimiter{max: 5, window: time.Hour}
	now := time.Now()
	for i := 0; i < 5; i++ {
		require.True(t, l.allow("k", now))
	}
	require.False(t, l.allow("k", now.Add(59*time.Minute)))
	require.True(t, l.allow("k", now.Add(61*time.Minute)))
}

func TestTheNameRulesAndNoOracleOnTheOtherPersonsName(t *testing.T) {
	freshLimiter(t)
	p := newPeopleRig(t)
	for _, n := range []string{"dana@example.com", "foo.com", "http://x", "Admin", "Owner", "Operator"} {
		freshLimiter(t) // a refused name counts toward the five writes an hour
		code, out := p.do(t, putMe(managedLink, nameUserA, n))
		require.Equal(t, http.StatusBadRequest, code, n)
		require.Equal(t, "bad_name", out["code"], n)
	}
	code, _ := p.do(t, putMe(managedLink, nameUserA, "Dana Kim"))
	require.Equal(t, http.StatusOK, code)
	code, out := p.do(t, putMe(selfLink, nameUserB, "dana  kim"))
	require.Equal(t, http.StatusConflict, code)
	require.Equal(t, "name_taken", out["code"])
	body, _ := json.Marshal(out)
	for _, leak := range []string{nameUserA, managedLink, "Dana", "Coral Hub"} {
		require.NotContains(t, string(body), leak, "it never says whose name it is")
	}
	// an agent's name is refused too
	_, err := p.bs.Subscribe(context.Background(), "team1", "Builder", "Builder Bot", "s-1", nil, "")
	require.NoError(t, err)
	code, _ = p.do(t, putMe(managedLink, nameUserB, "Builder Bot"))
	require.Equal(t, http.StatusBadRequest, code)
}

func TestAStoredNameThatNoLongerPassesTheRulesIsNotShown(t *testing.T) {
	p := newPeopleRig(t)
	ctx := context.Background()
	require.NoError(t, p.bs.SetHubPersonName(ctx, managedLink, nameUserA, "legacy.example.com", board.NameSetBySelf)) // stored before the rules grew
	require.NoError(t, p.bs.SetHubPersonName(ctx, selfLink, nameUserB, "Eli Park", board.NameSetBySelf))
	require.NoError(t, p.bs.SetHubPersonName(ctx, board.PersonLocal, "", "Admin", board.NameSetHere))
	for _, r := range []*http.Request{
		dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/people", nil)),
		peopleStamped(tunneledHub(httptest.NewRequest(http.MethodGet, "/api/people", nil)), selfLink, nameUserB),
	} {
		_, out := p.do(t, r)
		kA, _ := p.bs.PersonKey(ctx, managedLink, nameUserA)
		kB, _ := p.bs.PersonKey(ctx, selfLink, nameUserB)
		if row := rowByKeyOpt(out, kA); row != nil {
			require.Empty(t, row["name"])
		}
		if row := rowByKeyOpt(out, kB); row != nil {
			require.Equal(t, "Eli Park", row["name"])
		}
		require.Empty(t, rowByKey(t, out, board.PersonLocal)["name"])
	}
	_, out := p.do(t, getMe(managedLink, nameUserA))
	require.Empty(t, out["name"])
}

func rowByKeyOpt(out map[string]any, key string) map[string]any {
	for _, one := range out["people"].([]any) {
		if m := one.(map[string]any); m["key"] == key {
			return m
		}
	}
	return nil
}

// A Hub person reads no other person's key route over the tunnel: PUT /api/people/{key}/name is the dashboard's alone.
func TestAHubPersonCannotNameSomeoneElseByKey(t *testing.T) {
	p := newPeopleRig(t)
	require.NoError(t, p.bs.SetHubPersonName(context.Background(), selfLink, nameUserB, "Eli", board.NameSetBySelf))
	kB, _ := p.bs.PersonKey(context.Background(), selfLink, nameUserB)
	r := peopleStamped(tunneledHub(httptest.NewRequest(http.MethodPut, "/api/people/"+kB+"/name", strings.NewReader(`{"name":"Mallory"}`))), managedLink, nameUserA)
	code, _ := p.do(t, r)
	require.Equal(t, http.StatusForbidden, code)
	require.Equal(t, "Eli", mustName(t, p, selfLink, nameUserB))
}
