package routes

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestCallbackAddressesAreCheckedByTheirText(t *testing.T) {
	for url, want := range map[string]string{
		"https://example.com/done":       "",
		"https://example.com:8443/a?b=c": "",
		"http://example.com/done":        "must be an https address",
		"http://127.0.0.1:9/done":        "must be an https address", // loopback only when allowed
		"ftp://example.com/x":            "must be an https address",
		"https://user:pw@example.com/x":  "must not carry a user name or password",
		"https://example.com:99999/x":    "port",
		"/relative":                      "must be an https address",
		"https:///nohost":                "must be an https address",
	} {
		got := callbackURLProblem(url, false)
		if want == "" {
			assert.Empty(t, got, url)
		} else {
			assert.Contains(t, got, want, url)
		}
	}
	assert.Empty(t, callbackURLProblem("http://127.0.0.1:9/done", true), "http to this computer, when allowed")
	assert.Empty(t, callbackURLProblem("http://localhost:9/done", true))
	assert.NotEmpty(t, callbackURLProblem("http://10.0.0.1/done", true), "allowing loopback allows no other http address")
	assert.NotEmpty(t, callbackURLProblem("http://169.254.169.254/latest/meta-data", true))
}

func TestACallbackIsSignedWithTheIntakesSecret(t *testing.T) {
	secret, ts, body := "s3cret", "1765000000", []byte(`{"event":"ask.closed"}`)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(ts + "." + string(body)))
	assert.Equal(t, "sha256="+hex.EncodeToString(mac.Sum(nil)), callbackSignature(secret, ts, body))
	assert.NotEqual(t, callbackSignature(secret, ts, body), callbackSignature("other", ts, body), "another secret, another signature")
	assert.NotEqual(t, callbackSignature(secret, ts, body), callbackSignature(secret, "1765000001", body), "the time is signed")
	assert.NotEqual(t, callbackSignature(secret, ts, body), callbackSignature(secret, ts, []byte(`{"event":"x"}`)), "the body is signed")
}

type hit struct {
	sig, ts, delivery, ctype, body string
}

func callbackServer(t *testing.T, status func(n int32) int) (*httptest.Server, *atomic.Int32, *atomic.Pointer[hit]) {
	t.Helper()
	var n atomic.Int32
	var last atomic.Pointer[hit]
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		last.Store(&hit{sig: r.Header.Get(callbackSigHeader), ts: r.Header.Get(callbackTimeHeader), delivery: r.Header.Get(callbackDeliveryHdr), ctype: r.Header.Get("Content-Type"), body: string(b)})
		w.WriteHeader(status(n.Add(1)))
	}))
	t.Cleanup(ts.Close)
	return ts, &n, &last
}

func TestTheCallbackGoesToThisComputerOnlyWhenAllowedAndCarriesAValidSignature(t *testing.T) {
	srv, n, last := callbackServer(t, func(int32) int { return 200 })
	body := []byte(`{"event":"ask.closed","intake_id":"in-1"}`)

	err := newCallbackSender(false).send(t.Context(), srv.URL, "k", "in-1", body)
	require.Error(t, err, "127.0.0.1 is refused unless allowed")
	assert.Zero(t, n.Load(), "and nothing was sent")

	s := newCallbackSender(true)
	s.now = func() time.Time { return time.Unix(1765000000, 0) }
	require.NoError(t, s.send(t.Context(), srv.URL, "k", "in-1", body))
	require.EqualValues(t, 1, n.Load())
	h := last.Load()
	assert.Equal(t, string(body), h.body)
	assert.Equal(t, "application/json", h.ctype)
	assert.Equal(t, "in-1", h.delivery)
	assert.Equal(t, strconv.FormatInt(1765000000, 10), h.ts)
	assert.Equal(t, callbackSignature("k", h.ts, body), h.sig, "the receiver can check the signature")
}

func TestTheCallbackRefusesPrivateAndMetadataAddressesAfterTheNameIsResolved(t *testing.T) {
	s := newCallbackSender(true) // even with loopback allowed, nothing else on the inside is
	for _, u := range []string{
		"https://169.254.169.254/latest/meta-data/", // the cloud metadata address
		"https://10.1.2.3/hook",                     // 10/8
		"https://192.168.1.10/hook",
		"https://172.16.0.5/hook",
		"https://100.64.0.1/hook", // CGNAT
		"https://[::1]/hook",      // IPv6 loopback is loopback: allowed here only over http
		"https://[fe80::1]/hook",  // link-local
		"https://0.0.0.0/hook",
		"https://[::ffff:10.0.0.1]/hook", // a private address written as IPv6
	} {
		err := s.send(t.Context(), u, "k", "in-1", []byte("{}"))
		require.Error(t, err, u)
		if !strings.Contains(u, "[::1]") { // https to ::1 is allowed by the address check and fails only because nothing listens
			assert.ErrorIs(t, err, errCallbackAddress, u)
		}
	}
	// A name that resolves to a private address is refused at the connection, not at the name: localhost is loopback.
	err := newCallbackSender(false).send(t.Context(), "https://localhost:1/hook", "k", "in-1", []byte("{}"))
	assert.ErrorIs(t, err, errCallbackAddress)
}

func TestARedirectIsNeverFollowed(t *testing.T) {
	target, targetHits, _ := callbackServer(t, func(int32) int { return 200 }) // on loopback, which is allowed here: following the redirect would succeed
	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL+"/inside", http.StatusFound)
	}))
	defer redirector.Close()
	err := newCallbackSender(true).send(t.Context(), redirector.URL, "k", "in-1", []byte("{}"))
	require.Error(t, err)
	assert.Contains(t, err.Error(), "redirect")
	assert.Zero(t, targetHits.Load(), "the redirect target was never called")

	toPrivate := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://169.254.169.254/latest/meta-data/", http.StatusTemporaryRedirect)
	}))
	defer toPrivate.Close()
	err = newCallbackSender(true).send(t.Context(), toPrivate.URL, "k", "in-1", []byte("{}"))
	require.Error(t, err)
	assert.Contains(t, err.Error(), "redirect")
}

func TestACallbackErrorHoldsNeitherTheSecretNorTheAddressNorTheAnswer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, "internal stack trace with SECRET-ANSWER")
	}))
	defer srv.Close()
	err := newCallbackSender(true).send(t.Context(), srv.URL+"/path?token=abc", "SECRET-KEY", "in-1", []byte("{}"))
	require.Error(t, err)
	for _, bad := range []string{"SECRET-KEY", "SECRET-ANSWER", "token=abc", "127.0.0.1"} {
		assert.NotContains(t, err.Error(), bad)
	}
	assert.Contains(t, err.Error(), "500")
	assert.Error(t, newCallbackSender(true).send(t.Context(), srv.URL, "k", "x", make([]byte, callbackMaxBody+1)), "a body over the cap is not sent")
}
