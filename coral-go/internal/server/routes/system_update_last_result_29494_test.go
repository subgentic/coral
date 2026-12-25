package routes

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29494 (coral-hub #380171): a collaborator's relaunch is recorded as collab:<their id>. The status still shows that result, as the fixed word "collaborator" and never the id, to the owner and
// to a Launch collaborator alike; local and owner results are unchanged and anything malformed is still dropped.

func TestACollaboratorsRelaunchResultIsShownAsTheFixedWordCollaborator(t *testing.T) {
	e := newRelaunchEnv(t)
	e.up.rec.LastResult = &UpdateResult{At: e.now, From: "1.4.130", To: "1.4.131", Result: resultRelaunched, By: "collab:" + collabOne}
	want := map[string]any{"at": "2026-10-20T12:00:00Z", "from": "1.4.130", "to": "1.4.131", "result": "relaunched", "by": "collaborator"}
	for name, hdr := range map[string]map[string]string{"the owner": hubHdr(ownerA), "a Launch collaborator": collabUpd(collabOne, "3"), "another collaborator": collabUpd(collabTwo, "1")} {
		code, st := e.status(hdr)
		require.Equal(t, 200, code, name)
		assert.Equal(t, want, st["last_result"], name)
		raw, _ := json.Marshal(st)
		assert.NotContains(t, string(raw), collabOne, name+": the collaborator's id never goes on the wire")
		assert.NotContains(t, string(raw), "collab:", name)
	}
}

func TestLocalAndOwnerResultsAreUnchangedAndAMalformedActorIsStillDropped(t *testing.T) {
	e := newRelaunchEnv(t)
	for _, by := range []string{"local", "hub:" + ownerA} {
		e.up.rec.LastResult = &UpdateResult{At: e.now, From: "1.4.130", To: "1.4.131", Result: resultRelaunched, By: by}
		_, st := e.status(hubHdr(ownerA))
		assert.Equal(t, map[string]any{"at": "2026-10-20T12:00:00Z", "from": "1.4.130", "to": "1.4.131", "result": "relaunched", "by": by}, st["last_result"], by)
	}
	for _, by := range []string{
		"collab:", "collab:hub-uid-0123", "collab:" + collabOne + "x", "collab:HUB-UID-0123456789ABCDEF0123456789ABCDEF", "collab:hub-uid-0123456789abcdef0123456789abcde@",
		"collab:" + collabOne + "\n", "collaborator", "COLLAB:" + collabOne, " collab:" + collabOne, "collab:person@example.invalid", "hub:collab:" + collabOne, "",
	} {
		e.up.rec.LastResult = &UpdateResult{At: e.now, From: "1.4.130", To: "1.4.131", Result: resultRelaunched, By: by}
		_, st := e.status(hubHdr(ownerA))
		assert.Nil(t, st["last_result"], "%q", by)
	}
}
