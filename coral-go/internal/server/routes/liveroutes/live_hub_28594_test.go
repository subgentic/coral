package liveroutes

import (
	"context"
	"net/http"
	"regexp"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #28594 (Hub #365813, #365826, #365909, #365979) through the routes: the exact target, the stale instance, the Hub's Idempotency-Key and the two ids in the answer.

const hubIdemKey = "7d5a0e3c-1f4b-4c8d-ae9f-3a4b5c6d7e8f"

func withIdem(keys ...string) func(*http.Request) {
	return func(r *http.Request) {
		pairedOwner(r)
		for _, k := range keys {
			r.Header.Add(tunnel.IdempotencyKeyHeader, k)
		}
	}
}

func (g *hubRig) create(t *testing.T, body string, mod func(*http.Request)) (int, map[string]any) {
	t.Helper()
	g.on(t, settings.LiveFromHub)
	return g.do(t, "POST", "/api/live/links", "", body, mod)
}

func TestACreateAnswersTheIdAndTheOpaqueHubLinkEachInItsOwnShape(t *testing.T) {
	g := newHubRig(t)
	code, out := g.create(t, createBody, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Regexp(t, regexp.MustCompile(`^[0-9a-f]{24}$`), out["id"], "the id here: 24 lower-case hex")
	assert.True(t, live.ValidHubID(out["hub_link"].(string)), "the Hub link: a canonical lower-case v4 UUID: %v", out["hub_link"])
	assert.Equal(t, g.link(t, out["id"].(string)).HubLink, out["hub_link"])
	// every later answer of a call through the Hub carries both, and nothing that would find the Hub page
	code, out = g.goLive(t, out["id"].(string))
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.True(t, live.ValidHubID(out["hub_link"].(string)))
	assert.Regexp(t, regexp.MustCompile(`^[0-9a-f]{24}$`), out["id"])
	for _, k := range []string{"url", "token", "viewers", "views", "agents", "via"} {
		assert.NotContains(t, out, k)
	}
}

func TestTheExactTargetOrBadAgent(t *testing.T) {
	g := newHubRig(t)
	for name, body := range map[string]string{
		"another case":      `{"team":"team","agent_key":"backend dev"}`,
		"padded":            `{"team":"team","agent_key":" Backend Dev"}`,
		"a role, not a key": `{"team":"team","agent_key":"backend"}`,
		"no such agent":     `{"team":"team","agent_key":"Nobody"}`,
		"no such team":      `{"team":"nowhere","agent_key":"Backend Dev"}`,
	} {
		code, out := g.create(t, body, pairedOwner)
		assert.Equal(t, http.StatusBadRequest, code, name)
		assert.Equal(t, "bad_agent", out["error"], name)
	}
	assert.Empty(t, g.fc.made, "nothing was made on the Hub")
	assert.Empty(t, g.rows, "and no row of the record: nothing was started")
}

func TestTheHubsKeyIsSentUnchangedAndARetryAfterALostReplyMakesOneLink(t *testing.T) {
	g := newHubRig(t)
	g.fc.loseNext = true
	code, out := g.create(t, createBody, withIdem(hubIdemKey))
	assert.Equal(t, http.StatusBadGateway, code, "%v", out)
	code, out = g.create(t, createBody, withIdem(hubIdemKey))
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, []string{hubIdemKey, hubIdemKey}, g.fc.requests, "the exact key on both calls")
	assert.Len(t, g.fc.made, 1)
	// done: a repeat answers the same link and the Hub is not asked again
	code, again := g.create(t, createBody, withIdem(hubIdemKey))
	require.Equal(t, http.StatusOK, code, "%v", again)
	assert.Equal(t, out, again, "the same id and Hub link")
	assert.Len(t, g.fc.requests, 2)
	m, err := g.lh.manager()
	require.NoError(t, err)
	assert.Len(t, m.List(), 1)
}

func TestTheSameKeyForAnotherAgentIs409IdempotencyConflict(t *testing.T) {
	g := newHubRig(t)
	_, err := g.lh.bs.Subscribe(context.Background(), "team", "QA Engineer", "qa", "sess-qa", nil, "all")
	require.NoError(t, err)
	code, out := g.create(t, createBody, withIdem(hubIdemKey))
	require.Equal(t, http.StatusOK, code, "%v", out)
	code, out = g.create(t, `{"team":"team","agent_key":"QA Engineer"}`, withIdem(hubIdemKey))
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "idempotency_conflict", out["error"])
	assert.Len(t, g.fc.requests, 1)
	// two agents of one team keep their own link, each under its own key
	code, qa := g.create(t, `{"team":"team","agent_key":"QA Engineer"}`, withIdem("8e6b1f4d-2a5c-4d9e-bfa0-4b5c6d7e8f90"))
	require.Equal(t, http.StatusOK, code, "%v", qa)
	assert.NotEqual(t, out["id"], qa["id"])
	assert.Equal(t, "QA Engineer", g.link(t, qa["id"].(string)).Views.AgentKey)
}

func TestAKeyThatIsNotACanonicalV4UuidOrIsGivenTwiceIs400AndMakesNothing(t *testing.T) {
	g := newHubRig(t)
	for name, keys := range map[string][]string{
		"short":      {"abc"},
		"upper case": {"7D5A0E3C-1F4B-4C8D-AE9F-3A4B5C6D7E8F"},
		"no dashes":  {"7d5a0e3c1f4b4c8dae9f3a4b5c6d7e8f"},
		"not v4":     {"7d5a0e3c-1f4b-1c8d-ae9f-3a4b5c6d7e8f"},
		"twice":      {hubIdemKey, hubIdemKey},
		"empty":      {""},
	} {
		code, out := g.create(t, createBody, withIdem(keys...))
		assert.Equal(t, http.StatusBadRequest, code, name)
		assert.Equal(t, "bad_idempotency_key", out["error"], name)
	}
	assert.Empty(t, g.fc.requests)
	assert.Empty(t, g.rows)
}

func TestAReplacedOrLeftAgentMakesThePreviewAndTheGoLive409TargetStale(t *testing.T) {
	g := newHubRig(t)
	code, out := g.create(t, createBody, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	id := out["id"].(string)
	code, _ = g.do(t, "GET", "/preview", id, "", pairedOwner)
	require.Equal(t, http.StatusOK, code, "the agent is the one it was made for")
	// the agent leaves the team
	ok, err := g.lh.bs.Unsubscribe(context.Background(), "team", "Backend Dev")
	require.NoError(t, err)
	require.True(t, ok)
	code, out = g.do(t, "GET", "/preview", id, "", pairedOwner)
	assert.Equal(t, http.StatusConflict, code, "%v", out)
	assert.Equal(t, "target_stale", out["error"])
	code, out = g.do(t, "POST", "/go-live", id, `{"hash":"x","read":true}`, pairedOwner)
	assert.Equal(t, http.StatusConflict, code, "%v", out)
	assert.Equal(t, "target_stale", out["error"])
	assert.Equal(t, live.StateDraft, g.link(t, id).State, "nothing went live")
}

func TestStopWorksTwiceAndWithTheSwitchOff(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	require.NoError(t, g.st.SetSetting(context.Background(), settings.LiveFromHub, "False"))
	for i := 0; i < 2; i++ {
		code, out := g.do(t, "POST", "/stop", id, `{}`, pairedOwner)
		assert.Equal(t, http.StatusOK, code, "stop %d: %v", i+1, out)
	}
	assert.Equal(t, live.StateStopped, g.link(t, id).State)
}

func TestThereIsNoFirstPublicCooldownAndTheSettingsAnswerHasNoWaitField(t *testing.T) {
	g := newHubRig(t)
	id := g.made(t)
	g.on(t, settings.LivePublic)
	// the stored switch-on time of an earlier build is ignored
	require.NoError(t, g.st.SetSetting(context.Background(), settings.LivePublicHubOnAt, g.clock.t.UTC().Format("2006-01-02T15:04:05.999999999Z07:00")))
	code, out := g.do(t, "PUT", "/views", id, `{"agent_key":"Backend Dev","audience":"public","expires_in_s":86400,"delay_s":30}`, pairedOwner)
	require.Equal(t, http.StatusOK, code, "%v", out)
	code, out = g.goLive(t, id)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "public", out["audience"])
	assert.NotEqual(t, "public_wait", out["error"])
}
