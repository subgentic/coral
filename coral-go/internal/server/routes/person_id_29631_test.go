package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29631 (Hub #382644): a person is their 128-bit id, not the 32-bit label they share with strangers. Two accounts with one label on one link are two people with their own row, key, name and rate limit.

func TestTwoAccountsWithOneShortLabelAreTwoPeopleWithTheirOwnRowKeyNameAndLimit(t *testing.T) {
	p := newPeopleRig(t)
	ctx := context.Background()
	for i := 0; i < 5; i++ { // five writes for A use up A's hour
		code, out := p.do(t, putMe(managedLink, pidA, fmt.Sprintf("Dana %c", 'A'+i)))
		require.Equal(t, http.StatusOK, code, out)
	}
	code, out := p.do(t, putMe(managedLink, pidA, "Dana Z"))
	require.Equal(t, http.StatusTooManyRequests, code, out)
	code, out = p.do(t, putMe(managedLink, pidB, "Eli Park")) // the same label, another person: their own bucket
	require.Equal(t, http.StatusOK, code, out)
	a, _ := p.bs.HubPersonName(ctx, managedLink, pidA)
	b, _ := p.bs.HubPersonName(ctx, managedLink, pidB)
	require.Equal(t, "Dana E", a)
	require.Equal(t, "Eli Park", b)
	kA, _ := p.bs.PersonKey(ctx, managedLink, pidA)
	kB, _ := p.bs.PersonKey(ctx, managedLink, pidB)
	require.NotEqual(t, kA, kB, "two people, two keys")
	// each reads only their own name
	_, meA := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/people/me", nil), managedLink, pidA))
	_, meB := p.do(t, peopleStamped(httptest.NewRequest(http.MethodGet, "/api/people/me", nil), managedLink, pidB))
	require.Equal(t, "Dana E", meA["name"])
	require.Equal(t, "Eli Park", meB["name"])
}

func TestALegacyRowAndItsHereOverrideStayWhereTheyAreWhenAPersonIdWrites(t *testing.T) {
	p := newPeopleRig(t)
	ctx := context.Background()
	const label = "hub-user-0000face" // the label a person id's stamp carries in these tests
	require.NoError(t, p.bs.SetHubPersonName(ctx, managedLink, label, "Old Name", board.NameSetHere))
	code, out := p.do(t, putMe(managedLink, pidA, "Dana Kim"))
	require.Equal(t, http.StatusOK, code, out) // the here override sits on the label row; the id's row is its own
	n, setBy, err := p.bs.HubPersonRow(ctx, managedLink, label)
	require.NoError(t, err)
	require.Equal(t, "Old Name", n)
	require.Equal(t, board.NameSetHere, setBy, "the legacy row and its override are untouched")
	n, setBy, _ = p.bs.HubPersonRow(ctx, managedLink, pidA)
	require.Equal(t, "Dana Kim", n)
	require.Equal(t, board.NameSetBySelf, setBy)
	kOld, _ := p.bs.PersonKey(ctx, managedLink, label)
	kNew, _ := p.bs.PersonKey(ctx, managedLink, pidA)
	require.NotEqual(t, kOld, kNew, "never merged")
}

func TestAStampWithOnlyTheShortLabelCannotNameAnyoneAndSpendsNothing(t *testing.T) {
	p := newPeopleRig(t)
	b, _ := jsonBody(map[string]string{"name": "Dana Kim"})
	for i := 0; i < 7; i++ {
		r := peopleStamped(tunneledHub(httptest.NewRequest(http.MethodPut, "/api/people/me/name", strings.NewReader(b))), managedLink, "hub-user-0000000a")
		r = withSignature(r)
		code, out := p.do(t, r)
		require.Equal(t, http.StatusForbidden, code)
		require.Equal(t, "person_id_required", out["code"])
	}
	n, _ := p.bs.HubPersonName(context.Background(), managedLink, "hub-user-0000000a")
	require.Empty(t, n)
	code, _ := p.do(t, putMe(managedLink, pidA, "Dana Kim"))
	require.Equal(t, http.StatusOK, code, "the refusals did not use the person's writes")
}

func TestTheRowCapPerLinkRefusesANewPersonAndStillRenamesOne(t *testing.T) {
	p := newPeopleRig(t)
	ctx := context.Background()
	for i := 0; i < board.MaxSelfNamedPerLink; i++ {
		require.NoError(t, p.bs.SetHubPersonName(ctx, managedLink, fmt.Sprintf("hub-person-v1-%032x", i+1000), fmt.Sprintf("Person %d", i), board.NameSetBySelf))
	}
	code, out := p.do(t, putMe(managedLink, pidA, "Dana Kim"))
	require.Equal(t, http.StatusConflict, code)
	require.Equal(t, "too_many_people", out["code"])
	n, _ := p.bs.HubPersonName(ctx, managedLink, pidA)
	require.Empty(t, n)
	// one already there can rename, and another link has its own room
	code, out = p.do(t, putMe(managedLink, fmt.Sprintf("hub-person-v1-%032x", 1000), "Renamed One"))
	require.Equal(t, http.StatusOK, code, out)
	code, out = p.do(t, putMe(selfLink, pidB, "Eli Park"))
	require.Equal(t, http.StatusOK, code, out)
}

func TestGetSelfAnswersTheLinkTheComputerAndWhetherThereIsAPersonAndNothingMore(t *testing.T) {
	p := newPeopleRig(t)
	r := chiRouter(p.h)
	req := func(link, user string) (int, map[string]any) {
		rq := httptest.NewRequest(http.MethodGet, "/api/device-keys/self", nil)
		if link != "" {
			rq = peopleStamped(rq, link, user)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, rq)
		out := map[string]any{}
		_ = jsonUnmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	code, out := req(managedLink, pidA)
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, managedLink, out["link"])
	require.Equal(t, true, out["person"])
	for k := range out {
		require.Contains(t, []string{"link", "computer", "person"}, k, "only these fields, never the label, the person id or a key")
	}
	code, out = req(managedLink, "hub-user-0000000a") // an old Hub: no person id
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, false, out["person"])
	code, _ = req("", "") // a local call
	require.Equal(t, http.StatusNotFound, code)
	// a forged stamp (no secret) is a local call too
	forged := httptest.NewRequest(http.MethodGet, "/api/device-keys/self", nil)
	forged.Header.Set(tunnel.ViaHeader, "not-the-secret")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, forged)
	require.Equal(t, http.StatusNotFound, w.Code)
	_ = cloud.ViaSecret
}

func jsonBody(v any) (string, error) {
	b, err := json.Marshal(v)
	return string(b), err
}

// withSignature marks a request as one whose v4 signature the guard verified (the server test proves the guard).
func withSignature(r *http.Request) *http.Request {
	return r.WithContext(devicekey.WithRelayed(r.Context(), devicekey.Relayed{Kind: devicekey.PersonSelfNameID, Method: "PUT", Path: "/api/people/me/name"}))
}

func chiRouter(h *CloudHandler) chi.Router {
	r := chi.NewRouter()
	r.Get("/api/device-keys/self", h.TunnelSelf)
	return r
}
