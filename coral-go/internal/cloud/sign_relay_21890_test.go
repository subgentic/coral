package cloud_test

import (
	"log/slog"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
)

// #21890 slice 3: the flag. Off, or with no key, nothing is signed and nothing is an error: an unsigned relay is what is sent today.
func TestSignRelayTextIsOffUnlessTheFlagAndAKeyAreThere(t *testing.T) {
	k, err := devicekey.LoadOrCreateComputerSignKey(t.TempDir())
	require.NoError(t, err)
	txt := devicekey.RelayText{MessageID: "m", Body: devicekey.RelayBody{FromBoard: "a", SubscriberID: "s", Content: "c"}, Sender: k.Fingerprint(), Target: k.Fingerprint(), HubID: "https://hub.example", ServerID: "x", Ts: time.Unix(1_800_000_000, 0).Unix(), Nonce: "n"}
	mk := func(flag bool, key *devicekey.ComputerSignKey) *cloud.Manager {
		return cloud.New(cloud.Options{HubURL: "https://hub.example", SignRelays: flag, ComputerSignKey: key, Logger: slog.New(slog.DiscardHandler)})
	}
	sig, err := mk(false, k).SignRelayText(txt)
	require.NoError(t, err)
	assert.Empty(t, sig, "flag off")
	sig, err = mk(true, nil).SignRelayText(txt)
	require.NoError(t, err)
	assert.Empty(t, sig, "no key")
	sig, err = mk(true, k).SignRelayText(txt)
	require.NoError(t, err)
	assert.NotEmpty(t, sig, "flag on and a key")
	assert.Equal(t, k.Fingerprint(), mk(true, k).ComputerSigFP())
}
