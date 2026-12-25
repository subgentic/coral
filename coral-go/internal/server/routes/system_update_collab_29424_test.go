package routes

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29424 (Hub #29389 Slice B): a server collaborator the owner invited may check for and start this computer's update through the Hub, under the computer's own "Coral Hub may update this
// computer" setting and nothing of its own. Their id and epoch are bound into the acknowledgement, the audit and the Operator's Activity, and the person here is told of every one.

// collabUpd is what the connector sets for a collaborator on the update routes (no owner marker: a collaborator is never also the owner).
func collabUpd(id, epoch string) map[string]string {
	return map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubServerCollabHeader: id, tunnel.HubCollabEpochHeader: epoch, tunnel.HubUserHeader: "hub-user-1234abcd"}
}

type collabNotices struct {
	mu sync.Mutex
	ns []Notification
}

func (c *collabNotices) push(n Notification) { c.mu.Lock(); c.ns = append(c.ns, n); c.mu.Unlock() }
func (c *collabNotices) all() []Notification {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]Notification(nil), c.ns...)
}

func TestACollaboratorChecksAndRelaunchesUnderTheComputersOwnSetting(t *testing.T) {
	e := newRelaunchEnv(t)
	rec, notes := &activityRows{}, &collabNotices{}
	e.h.Activity, e.h.Notify = rec.record, notes.push
	c := collabUpd(collabOne, "3")

	code, out := e.checkHub("", "", c)
	require.Equal(t, http.StatusAccepted, code, "%v", out)
	require.Eventually(t, func() bool { return e.checksRun() == 1 }, 2*time.Second, 10*time.Millisecond)

	code, st := e.status(c)
	require.Equal(t, http.StatusOK, code)
	rl := st["relaunch"].(map[string]any)
	require.Equal(t, true, rl["available"], "%v", rl)
	code, out = e.post(ack(rl["ack"].(string)), c)
	require.Equal(t, http.StatusAccepted, code, "%v", out)
	require.Len(t, e.up.applies, 1)

	rows := rec.all()
	require.Len(t, rows, 2)
	assert.Equal(t, board.ActHubUpdateCheck, rows[0].action)
	assert.Equal(t, board.ActHubUpdateRelaunch, rows[1].action)
	for _, r := range rows {
		assert.Equal(t, "collab:"+collabOne, r.meta.Actor, "the Activity row names the collaborator, never the owner's hub label")
		assert.Equal(t, "hub", r.meta.Source)
		assert.Contains(t, r.meta.Note, "epoch 3")
	}
	e.up.mu.Lock()
	var started, checked *RelaunchAudit
	for i := range e.up.audits {
		switch e.up.audits[i].Code {
		case "started":
			started = &e.up.audits[i]
		case "check_started":
			checked = &e.up.audits[i]
		}
	}
	e.up.mu.Unlock()
	require.NotNil(t, started)
	require.NotNil(t, checked)
	for _, a := range []*RelaunchAudit{started, checked} {
		assert.Equal(t, "collab:"+collabOne, a.By, "the update audit names the collaborator")
		assert.Equal(t, "3", a.Epoch)
		assert.Equal(t, "hub", a.Source)
	}
	ns := notes.all()
	require.Len(t, ns, 2, "the person here is told of the check and of the relaunch")
	for _, n := range ns {
		assert.Equal(t, "warning", n.Level)
		assert.Contains(t, n.Message, "collab:"+collabOne)
	}
	assert.Contains(t, ns[0].Message, "check for an update")
	assert.Contains(t, ns[1].Message, "started an update")
}

func TestTheOwnerAndThePersonHereGetNoCollaboratorNotice(t *testing.T) {
	e := newRelaunchEnv(t)
	notes := &collabNotices{}
	e.h.Notify = notes.push
	owner := hubHdr(ownerA)
	code, _ := e.checkHub("", "", owner)
	require.Equal(t, http.StatusAccepted, code)
	rl := func() map[string]any { _, st := e.status(owner); return st["relaunch"].(map[string]any) }()
	code, _ = e.post(ack(rl["ack"].(string)), owner)
	require.Equal(t, http.StatusAccepted, code)
	assert.Empty(t, notes.all(), "the notice is for a collaborator's action: the owner knows what they did")
}

func TestACollaboratorIsRefusedWhenTheComputerDoesNotAllowTheHubToUpdate(t *testing.T) {
	c := collabUpd(collabOne, "3")
	t.Run("the switch is off", func(t *testing.T) {
		e := newRelaunchEnv(t)
		notes := &collabNotices{}
		e.h.Notify = notes.push
		e.settings[HubRelaunchSetting] = "false"
		code, out := e.checkHub("", "", c)
		assert.Equal(t, http.StatusForbidden, code)
		assert.Equal(t, "hub_relaunch_off", out["code"])
		code, out = e.post(`{"ack":"x"}`, c)
		assert.Equal(t, http.StatusForbidden, code)
		assert.Equal(t, "hub_relaunch_off", out["code"])
		assert.Zero(t, e.checksRun())
		assert.Empty(t, e.up.applies)
		assert.Empty(t, notes.all(), "a refusal started nothing: it is in the audit, not a notice")
	})
	t.Run("the setting is unreadable", func(t *testing.T) {
		e := newRelaunchEnv(t)
		e.h.Settings = func(context.Context) (map[string]string, error) { return nil, errors.New("db down") }
		code, out := e.checkHub("", "", c)
		assert.Equal(t, http.StatusForbidden, code, "fail closed")
		assert.Equal(t, "hub_relaunch_off", out["code"])
		code, _ = e.post(`{"ack":"x"}`, c)
		assert.Equal(t, http.StatusForbidden, code)
		assert.Empty(t, e.up.applies)
	})
	t.Run("the mode cap is below Launch", func(t *testing.T) {
		e := newRelaunchEnv(t)
		e.settings[MaxModeSetting] = "interact"
		code, out := e.checkHub("", "", c)
		assert.Equal(t, http.StatusForbidden, code)
		assert.Equal(t, "max_mode", out["code"])
	})
	t.Run("the Operator opted out", func(t *testing.T) {
		e := newRelaunchEnv(t)
		e.settings[HubOperatorDisabledSetting] = "true"
		code, _ := e.checkHub("", "", c)
		assert.Equal(t, http.StatusForbidden, code)
	})
	t.Run("Windows still needs someone at the computer", func(t *testing.T) {
		e := newRelaunchEnv(t)
		relaunchNeedsLocalApproval = true // newRelaunchEnv restores it
		code, out := e.post(`{"ack":"x"}`, c)
		assert.Equal(t, http.StatusConflict, code)
		assert.Equal(t, reasonLocalApproval, out["code"])
		assert.Empty(t, e.up.applies)
	})
}

func TestACollaboratorIsNeverTheActualOwnerSoTheSwitchStaysThePersonsAlone(t *testing.T) {
	e := newRelaunchEnv(t)
	id := e.h.identify(collabReq(t, "POST", "/api/system/update/check-hub", collabOne))
	require.True(t, id.Owner, "a collaborator holds the owner's rights on the owner routes")
	require.True(t, id.Collab)
	assert.False(t, id.IsActualOwner(), "but the owner's own word, which the switches ask for, is not theirs")
	assert.Equal(t, collabOne, id.HubUserID)
	assert.Equal(t, "3", id.CollabEpoch)
	// and the tunnel never stamps one on the routes that change the update's settings
	for _, c := range []struct{ m, p string }{
		{"PUT", "/api/system/update/settings"}, {"PUT", "/api/cloud/hub-relaunch"}, {"POST", "/api/system/update/relaunch-local"}, {"POST", "/api/system/update/install"}, {"POST", "/api/system/update/check"},
	} {
		assert.False(t, tunnel.CollabStampRoute(c.m, c.p), c.m+" "+c.p)
	}
}

func TestACollaboratorsAcknowledgementIsBoundToTheirIdAndEpoch(t *testing.T) {
	e := newRelaunchEnv(t)
	rec, notes := &activityRows{}, &collabNotices{}
	e.h.Activity, e.h.Notify = rec.record, notes.push
	issued := func(hdr map[string]string) string {
		_, st := e.status(hdr)
		return st["relaunch"].(map[string]any)["ack"].(string)
	}
	tok := issued(collabUpd(collabOne, "3"))
	for name, hdr := range map[string]map[string]string{
		"a later epoch (revoked, then invited again)": collabUpd(collabOne, "4"),
		"another collaborator":                        collabUpd(collabTwo, "3"),
		"the owner":                                   hubHdr(ownerA),
	} {
		code, out := e.post(ack(tok), hdr)
		assert.Equal(t, http.StatusConflict, code, name)
		assert.Equal(t, "stale_ack", out["code"], name)
	}
	assert.Empty(t, e.up.applies, "no refused attempt started anything")
	assert.Empty(t, notes.all())

	// the other way round: a token the owner or another collaborator was given is no good to this one
	for name, other := range map[string]string{"the owner's": issued(hubHdr(ownerA)), "another collaborator's": issued(collabUpd(collabTwo, "3")), "an earlier epoch's": issued(collabUpd(collabOne, "2"))} {
		code, out := e.post(ack(other), collabUpd(collabOne, "3"))
		assert.Equal(t, http.StatusConflict, code, name)
		assert.Equal(t, "stale_ack", out["code"], name)
	}
	assert.Empty(t, e.up.applies)

	// revoked after the status and before the relaunch: the request is no longer a collaborator's at all (the Hub stamps nothing, or the owner's route 403s it)
	code, out := e.post(ack(tok), map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubUserHeader: "hub-user-1234abcd"})
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "owner_only", out["code"])
	assert.Empty(t, e.up.applies)

	// and the same token still starts the update for the one it was issued to, once
	code, out = e.post(ack(tok), collabUpd(collabOne, "3"))
	require.Equal(t, http.StatusAccepted, code, "%v", out)
	assert.Len(t, e.up.applies, 1)
}

func TestAnOrdinaryHubGuestIsStillRefusedTheUpdate(t *testing.T) {
	e := newRelaunchEnv(t)
	guest := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubUserHeader: "hub-user-1234abcd"}
	code, out := e.checkHub("", "", guest)
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "owner_only", out["code"])
	code, out = e.post(`{"ack":"x"}`, guest)
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "owner_only", out["code"])
	// a collaborator stamp with no connector secret is a header any process can send
	code, _ = e.checkHub("", "", map[string]string{tunnel.HubServerCollabHeader: collabOne, tunnel.HubCollabEpochHeader: "3", tunnel.HubUserHeader: "hub-user-1234abcd"})
	assert.Equal(t, http.StatusForbidden, code)
	// a collaborator header beside the owner marker is no collaborator and no owner
	both := collabUpd(collabOne, "3")
	both[tunnel.HubRoleHeader] = "owner"
	code, _ = e.checkHub("", "", both)
	assert.Equal(t, http.StatusForbidden, code)
	assert.Zero(t, e.checksRun())
}
