package server

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29661 (Hub #383045): one signed v4 person-self-name-id write, sent many times at once and again after the computer starts again, is taken once.

// restart stops this rig's server and starts another on the same files with a new database handle, session store, manager, verifier and router, as a restarted Coral does; the computer key is the same one.
func (g *relayRig) restart() {
	g.t.Helper()
	old := g.d.r
	old.stop()
	old.srv.Close()
	old.db.Close()
	db, err := storetest.Open(g.t, old.cfg.DBPath)
	require.NoError(g.t, err)
	stack := newTermStack(g.t)
	srv := newTestServer(g.t, old.cfg, db, stack.backend, stack.terminal)
	srv.cloudHandler.SetPeerCheck(func(*http.Request) (bool, bool) { return false, false })
	ss := store.NewSessionStore(db)
	m := cloud.New(cloud.Options{HubURL: "https://app.coralhub.dev", Store: store.NewCloudStore(db, store.NewRemoteServerStore(db, old.dir)), MaxMode: func() tunnel.Mode { return tunnel.TierLaunch },
		Devices: ss, ComputerKey: g.d.key, Logger: slog.New(slog.DiscardHandler)})
	srv.SetCloud(m)
	g.t.Cleanup(func() { srv.Close(); db.Close() })
	g.reopened, g.alt = srv, srv.Router()
}

func (g *relayRig) personName(ctx context.Context, person string) string {
	g.t.Helper()
	bs := g.d.r.srv.boardStore
	if g.reopened != nil {
		bs = g.reopened.boardStore
	}
	n, err := bs.HubPersonName(ctx, testLinkID, person)
	require.NoError(g.t, err)
	return n
}

func TestAConcurrentDuplicateOfASignedSelfNameWriteIsTakenOnceAndRefusedAfterARestart(t *testing.T) {
	g := newRelayRig(t)
	ctx := context.Background()
	const target = "/api/people/me/name"
	base := relayReq{kind: devicekey.PersonSelfNameID, method: "PUT", target: target, body: `{"name":"Dana Kim"}`, priv: g.boundP, kid: g.bndPK, actor: relayPerson}
	q, sig := g.sign(base) // one signed request

	const copies = 10
	var wg sync.WaitGroup
	start := make(chan struct{})
	recs := make([]int, copies)
	codes := make([]string, copies)
	for i := 0; i < copies; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			rec := g.send(q, sig)
			recs[i], codes[i] = rec.Code, relayCode(rec)
		}()
	}
	close(start)
	wg.Wait()
	ok, repeats := 0, 0
	for i := range recs {
		switch {
		case recs[i] == http.StatusOK:
			ok++
		case codes[i] == "nonce_repeat":
			repeats++
		default:
			t.Errorf("copy %d: %d %q is neither the one write nor nonce_repeat", i, recs[i], codes[i])
		}
	}
	assert.Equal(t, 1, ok, "exactly one copy is taken")
	assert.Equal(t, copies-1, repeats, "every other copy is nonce_repeat")
	assert.Equal(t, "Dana Kim", g.personName(ctx, relayPersonID))

	// exactly one write was made: it used one of the person's five an hour, so four more different signed writes pass and the next is the limit's
	for i, name := range []string{"Dana A", "Dana B", "Dana C", "Dana D"} {
		next := base
		next.body = `{"name":"` + name + `"}`
		rec := g.signed(next)
		require.Equal(t, http.StatusOK, rec.Code, "write %d after the duplicates: %s", i+2, rec.Body.String())
	}
	last := base
	last.body = `{"name":"Dana E"}`
	assert.Equal(t, http.StatusTooManyRequests, g.signed(last).Code, "the fifth write in the hour is the limit's: the duplicates spent one, not more")

	// the computer starts again: the nonce is in the database, not in memory. Put a name there that only a second write could replace.
	require.NoError(t, g.d.r.srv.boardStore.SetHubPersonName(ctx, testLinkID, relayPersonID, "Set Elsewhere", board.NameSetBySelf))
	g.restart()
	require.Equal(t, "Set Elsewhere", g.personName(ctx, relayPersonID), "the name survived the restart")
	rec := g.send(q, sig)
	assert.Equal(t, "nonce_repeat", relayCode(rec), "the same signed request after a restart: %d %s", rec.Code, rec.Body.String())
	assert.Equal(t, "Set Elsewhere", g.personName(ctx, relayPersonID), "and no second write")
	// the restarted server is a real one: a new signed request is taken
	fresh := base
	fresh.body = `{"name":"Dana Kim"}`
	assert.Equal(t, http.StatusOK, g.signed(fresh).Code)
	assert.Equal(t, "Dana Kim", g.personName(ctx, relayPersonID))
}

// The one line a Hub's self-naming write leaves says only the status: no link, account label, person id or name (Security's SHOULD on #29631).
func TestASelfNameWriteLogsOnlyItsStatusAndNotTheLinkTheLabelThePersonOrTheName(t *testing.T) {
	g := newRelayRig(t)
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	defer slog.SetDefault(old)
	const name = "Dana Kim"
	rec := g.signed(relayReq{kind: devicekey.PersonSelfNameID, method: "PUT", target: "/api/people/me/name", body: `{"name":"` + name + `"}`, priv: g.boundP, kid: g.bndPK, actor: relayPerson})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	out := buf.String()
	assert.Contains(t, out, "a relayed self-naming write was accepted")
	assert.Contains(t, out, `"status":200`)
	for what, secret := range map[string]string{"the link id": testLinkID, "the account label": relayPerson, "the person id": relayPersonID, "the name": name, "the owner label": relayOwner} {
		assert.NotContains(t, out, secret, what)
	}
	// every other relayed write keeps its attribution line (#21941): TestAHubRelayedWriteIsLoggedWithTheLinkAndTheAccount... in routes
}
