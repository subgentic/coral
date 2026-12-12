package devicekey_test

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/devicekey"
)

func sp(s string) *string { return &s }

func baseText(t *testing.T, k *devicekey.ComputerSignKey) devicekey.RelayText {
	t.Helper()
	n, err := devicekey.NewRelayNonce()
	require.NoError(t, err)
	return devicekey.RelayText{MessageID: "msg-1", Body: devicekey.RelayBody{FromBoard: "alpha", SubscriberID: "sub-1", SessionName: sp("Dev"), Content: "hello\nworld\x00", To: sp("beta")},
		Sender: k.Fingerprint(), Target: fp("B"), HubID: ccHub, ServerID: ccServer, Ts: t0.Unix(), Nonce: n}
}

func TestARelaySignatureVerifiesOverTheTextBRecomputes(t *testing.T) {
	k, err := devicekey.LoadOrCreateComputerSignKey(t.TempDir())
	require.NoError(t, err)
	txt := baseText(t, k)
	sig, err := k.SignRelay(txt)
	require.NoError(t, err)
	pk := b64.EncodeToString(k.Pub())
	require.NoError(t, devicekey.VerifyRelaySig(pk, txt, sig, t0))
	require.NoError(t, devicekey.VerifyRelaySig(pk, txt, sig, t0.Add(4*time.Minute)))
	assert.ErrorIs(t, devicekey.VerifyRelaySig(pk, txt, sig, t0.Add(6*time.Minute)), devicekey.ErrRelaySigBad, "outside the window")
	assert.ErrorIs(t, devicekey.VerifyRelaySig(pk, txt, sig, t0.Add(-6*time.Minute)), devicekey.ErrRelaySigBad)
	_, err = devicekey.NewRelayNonce()
	require.NoError(t, err)
}

// MUST G: every value B acts on is in the signed text, so changing any one of them breaks the signature.
func TestChangingAnyValueBActsOnBreaksTheRelaySignature(t *testing.T) {
	k, err := devicekey.LoadOrCreateComputerSignKey(t.TempDir())
	require.NoError(t, err)
	txt := baseText(t, k)
	sig, err := k.SignRelay(txt)
	require.NoError(t, err)
	pk := b64.EncodeToString(k.Pub())
	for name, mut := range map[string]func(*devicekey.RelayText){
		"message_id":    func(x *devicekey.RelayText) { x.MessageID = "msg-2" },
		"from_board":    func(x *devicekey.RelayText) { x.Body.FromBoard = "gamma" },
		"subscriber_id": func(x *devicekey.RelayText) { x.Body.SubscriberID = "sub-2" },
		"session_name":  func(x *devicekey.RelayText) { x.Body.SessionName = sp("Other") },
		"content":       func(x *devicekey.RelayText) { x.Body.Content += "!" },
		"to":            func(x *devicekey.RelayText) { x.Body.To = sp("delta") },
		"target":        func(x *devicekey.RelayText) { x.Target = fp("C") },
		"hub id":        func(x *devicekey.RelayText) { x.HubID = "https://other.example" },
		"server id":     func(x *devicekey.RelayText) { x.ServerID = "other" },
		"ts":            func(x *devicekey.RelayText) { x.Ts++ },
		"nonce":         func(x *devicekey.RelayText) { x.Nonce = "AAAAAAAAAAAAAAAAAAAAAA" },
	} {
		c := txt
		mut(&c)
		assert.ErrorIs(t, devicekey.VerifyRelaySig(pk, c, sig, t0), devicekey.ErrRelaySigBad, name)
	}
}

// 9.2: absent is not empty, and a value cannot shift into its neighbour.
func TestTheRelayTextTellsAbsentFromEmptyAndKeepsFieldsApart(t *testing.T) {
	k, err := devicekey.LoadOrCreateComputerSignKey(t.TempDir())
	require.NoError(t, err)
	a, b := baseText(t, k), baseText(t, k)
	b.Nonce = a.Nonce
	a.Body.To, b.Body.To = nil, sp("")
	assert.NotEqual(t, devicekey.RelayTextBytes(a), devicekey.RelayTextBytes(b), "absent `to` differs from empty")
	a.Body.To, b.Body.To = sp("x"), sp("x")
	a.Body.SessionName, b.Body.SessionName = nil, sp("")
	assert.NotEqual(t, devicekey.RelayTextBytes(a), devicekey.RelayTextBytes(b), "absent `session_name` differs from empty")

	c, d := baseText(t, k), baseText(t, k)
	d.Nonce = c.Nonce
	c.Body.FromBoard, c.Body.SubscriberID = "ab", "c"
	d.Body.FromBoard, d.Body.SubscriberID = "a", "bc"
	assert.NotEqual(t, devicekey.RelayTextBytes(c), devicekey.RelayTextBytes(d))

	e := baseText(t, k)
	e.Body.FromBoard = "a\x00b"
	assert.Nil(t, devicekey.RelayTextBytes(e), "a NUL in a short field gives no text")
	e = baseText(t, k)
	e.Body.Content = "any\x00byte"
	assert.NotNil(t, devicekey.RelayTextBytes(e), "content may hold any byte")
	assert.True(t, strings.HasPrefix(string(devicekey.RelayTextBytes(e)), devicekey.RelayTextPrefix))
}

func TestARelaySignatureNamesItsOwnSenderAndNoOtherKeyVerifiesIt(t *testing.T) {
	k, _ := devicekey.LoadOrCreateComputerSignKey(t.TempDir())
	other, _ := devicekey.LoadOrCreateComputerSignKey(t.TempDir())
	txt := baseText(t, k)
	_, err := other.SignRelay(txt)
	assert.ErrorIs(t, err, devicekey.ErrRelaySigBad, "a key signs only a text that names it as the sender")
	sig, err := k.SignRelay(txt)
	require.NoError(t, err)
	assert.ErrorIs(t, devicekey.VerifyRelaySig(b64.EncodeToString(other.Pub()), txt, sig, t0), devicekey.ErrRelaySigBad)
	assert.ErrorIs(t, devicekey.VerifyRelaySig("short", txt, sig, t0), devicekey.ErrRelaySigBad)
	assert.ErrorIs(t, devicekey.VerifyRelaySig(b64.EncodeToString(k.Pub()), txt, "not base64 !", t0), devicekey.ErrRelaySigBad)
	other2 := txt
	other2.Sender = other.Fingerprint()
	assert.ErrorIs(t, devicekey.VerifyRelaySig(b64.EncodeToString(k.Pub()), other2, sig, t0), devicekey.ErrRelaySigBad, "the sender in the text must be the key's own fingerprint")
}

// MUST C: a relay text is never a certificate, a grant or a revoke, whatever the same key signs.
func TestARelaySignatureIsNotAnyOfTheOtherSignedTexts(t *testing.T) {
	k, _ := devicekey.LoadOrCreateComputerSignKey(t.TempDir())
	txt := baseText(t, k)
	assert.True(t, strings.HasPrefix(string(devicekey.RelayTextBytes(txt)), "coral-hub/device-keys/5/relay-text"))
	for _, p := range []string{"computer-cert", "relay-grant", "computer-revoke"} {
		assert.False(t, strings.HasPrefix(string(devicekey.RelayTextBytes(txt)), "coral-hub/device-keys/5/"+p))
	}
}

// MUST E and 9.3: the target comes only from a verified certificate for the address A itself chose.
func TestTheTargetComesOnlyFromACertificateForTheAddressTheSenderChose(t *testing.T) {
	c := devicekey.ComputerCert{OwnerKID: fp("A"), ComputerFP: fp("B"), HubID: ccHub, ServerID: ccServer, NotBefore: t0.Unix() - 60, NotAfter: t0.Unix() + 3600, Epoch: 3}
	got, err := devicekey.RelayTarget(c, ccHub, ccServer, 3, t0)
	require.NoError(t, err)
	assert.Equal(t, fp("B"), got)
	got, err = devicekey.RelayTarget(c, "https://APP.coralhub.dev:443/", ccServer, 2, t0)
	require.NoError(t, err)
	assert.Equal(t, fp("B"), got, "two spellings of one origin")

	_, err = devicekey.RelayTarget(c, ccHub, "11111111-2222-3333-4444-000000000000", 3, t0)
	assert.ErrorIs(t, err, devicekey.ErrRelayTarget, "C's valid certificate under B's address: another server id")
	_, err = devicekey.RelayTarget(c, "https://other.example", ccServer, 3, t0)
	assert.ErrorIs(t, err, devicekey.ErrRelayTarget, "another Hub")
	_, err = devicekey.RelayTarget(c, "", ccServer, 3, t0)
	assert.ErrorIs(t, err, devicekey.ErrRelayTarget, "no address chosen: no fallback to the Hub's list")
	_, err = devicekey.RelayTarget(c, ccHub, ccServer, 4, t0)
	assert.ErrorIs(t, err, devicekey.ErrRelayTarget, "below the highest epoch seen")
	_, err = devicekey.RelayTarget(c, ccHub, ccServer, 3, t0.Add(2*time.Hour))
	assert.ErrorIs(t, err, devicekey.ErrRelayTarget, "stale")
	_, err = devicekey.RelayTarget(c, ccHub, ccServer, 3, t0.Add(-time.Hour))
	assert.ErrorIs(t, err, devicekey.ErrRelayTarget, "not yet valid")
	c.ComputerFP = "short"
	_, err = devicekey.RelayTarget(c, ccHub, ccServer, 3, t0)
	assert.ErrorIs(t, err, devicekey.ErrRelayTarget)
}
