package routes

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/subgentic/coral/internal/devicekey"
)

// Cross-computer relays (#21890, slice 5b-2): the shadow check of a relayed message's computer signature. It reads the values the signature covers from the raw body (before any trim, with presence), counts the verdict, and never
// changes what the relay path does: the verdict is for the counters and the log only.

// relayObserver is the shadow check, set by the server. It gets the relay as B received it (Hub id and sender server id are the manager's own and B's stamp, filled by the caller below).
type relayObserver func(ctx context.Context, in devicekey.RelayIn) error

// SetRelayObserver installs the shadow check of relayed messages; nil (the default) checks nothing.
func (h *BoardHandler) SetRelayObserver(fn func(ctx context.Context, in devicekey.RelayIn) error) {
	h.relayObserve = fn
}

// rawRelayFields is the raw body of a relayed message: the five forwarded fields with presence, and the two optional keys the Hub may add beside message_id (in the relay object or at the top).
type rawRelayFields struct {
	FromBoard    *string `json:"from_board"`
	SubscriberID *string `json:"subscriber_id"`
	SessionName  *string `json:"session_name"`
	Content      *string `json:"content"`
	To           *string `json:"to"`
	RelaySig     string  `json:"relay_sig"`
	RelayCert    string  `json:"relay_cert"`
	Relay        *struct {
		RelaySig  string `json:"relay_sig"`
		RelayCert string `json:"relay_cert"`
	} `json:"relay"`
}

// Headers the Hub may use instead of the body keys (its choice): read when the body has neither key.
const (
	relaySigHeader  = "Coral-Relay-Sig"
	relayCertHeader = "Coral-Relay-Cert"
)

// relayInFromRaw builds the relay as B received it from the raw body. A conflict between the two places a Hub could put a key is a malformed pair (an unparsable cert), counted as bad_form, never resolved by choosing one.
func relayInFromRaw(raw []byte, hdr http.Header, src, target, messageID string) (devicekey.RelayIn, bool) {
	var f rawRelayFields
	if json.Unmarshal(raw, &f) != nil {
		return devicekey.RelayIn{}, false
	}
	sig, cert := f.RelaySig, f.RelayCert
	if f.Relay != nil {
		switch {
		case sig == "" && cert == "":
			sig, cert = f.Relay.RelaySig, f.Relay.RelayCert
		case (f.Relay.RelaySig != "" && f.Relay.RelaySig != sig) || (f.Relay.RelayCert != "" && f.Relay.RelayCert != cert):
			sig, cert = "conflict", "conflict"
		}
	}
	if sig == "" && cert == "" {
		sig, cert = hdr.Get(relaySigHeader), hdr.Get(relayCertHeader)
	}
	return devicekey.RelayIn{
		Cert: cert, Sig: sig, MessageID: messageID,
		Body:     devicekey.RelayBody{FromBoard: deref(f.FromBoard), SubscriberID: deref(f.SubscriberID), SessionName: f.SessionName, Content: deref(f.Content), To: f.To},
		ServerID: src, Kind: devicekey.KindMessage, Board: target,
	}, true
}

// SetRelayEnforce installs the question "must relayed messages be signed right now": the person's switch AND a stored own certificate still in date, read on every relay. nil (the default) never enforces.
func (h *BoardHandler) SetRelayEnforce(fn func(ctx context.Context) bool) { h.relayEnforce = fn }

// relayEnforcing is whether this relay must be signed.
func (h *BoardHandler) relayEnforcing(ctx context.Context) bool {
	return h.relayEnforce != nil && h.relayEnforce(ctx)
}

// checkRelay is the computer-signature check of one admitted relay. It always counts the verdict. When enforce is false the verdict is for the counters and the log only and the result is nil; when true, an unsigned, unparsable
// or badly signed relay returns the error and the caller refuses it with the uniform answer.
func (h *BoardHandler) checkRelay(ctx context.Context, r *http.Request, raw []byte, src, target, messageID string, enforce bool) error {
	if h.relayObserve == nil {
		if enforce {
			return devicekey.ErrRelayUnsigned
		}
		return nil
	}
	in, ok := relayInFromRaw(raw, r.Header, src, target, messageID)
	if !ok {
		if enforce {
			return devicekey.ErrBadForm
		}
		return nil
	}
	err := h.relayObserve(ctx, in)
	if !enforce {
		return nil
	}
	return err
}
