package routes

import (
	"encoding/base64"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
)

// Task #29671: the ok answer of POST /api/device-keys/pair. The signal is a boolean and MACs, never the person; a pairing that made none sends today's answer.
func TestThePairOkAnswerCarriesTheSignalAndNeverThePerson(t *testing.T) {
	enc := base64.RawURLEncoding.EncodeToString
	mac, commit := make([]byte, 32), make([]byte, 32)
	for i := range commit {
		mac[i], commit[i] = byte(i), byte(255-i)
	}
	read := func(res cloud.PairAnswerResult) map[string]any {
		b, err := json.Marshal(pairOKReply(res))
		require.NoError(t, err)
		var m map[string]any
		require.NoError(t, json.Unmarshal(b, &m))
		return m
	}
	base := cloud.PairAnswerResult{State: "ok", Reply: []byte("reply-reply-reply-reply-reply-12"), Computer: "comp"}

	bound := base
	bound.Bind = &cloud.PairBind{Link: "lnk-0123abcd", PersonBound: true, BindMAC: mac, PersonCommit: commit}
	m := read(bound)
	assert.Equal(t, map[string]any{"status": "ok", "reply_mac": enc(base.Reply), "computer": "comp", "link": "lnk-0123abcd", "person_bound": true, "bind_mac": enc(mac), "person_commit": enc(commit)}, m)

	unbound := base
	unbound.Bind = &cloud.PairBind{Link: "lnk-0123abcd", PersonBound: false, BindMAC: mac}
	m = read(unbound)
	assert.Equal(t, false, m["person_bound"])
	assert.NotContains(t, m, "person_commit", "an unbound answer carries no commitment")
	assert.Equal(t, enc(mac), m["bind_mac"])

	m = read(base) // an answer that made no signal is exactly today's
	assert.Equal(t, map[string]any{"status": "ok", "reply_mac": enc(base.Reply), "computer": "comp"}, m)

	withAnchor := bound
	withAnchor.Anchor = "listed"
	assert.Equal(t, "listed", read(withAnchor)["anchor"])
	for _, v := range []map[string]any{read(bound), read(unbound), read(withAnchor)} {
		for k := range v {
			assert.NotContains(t, k, "hub_person", "the person is never a field")
		}
	}
}
