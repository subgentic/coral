package routes

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/subgentic/coral/internal/httputil"
)

// The callback of an ask (goal #382, task #24682): when the goal an ask started closes, Coral POSTs the summary as JSON to the callback_url the ask named, signed with the intake's secret. The address is the
// ask poster's, so it is treated as untrusted:
//   - https only; http only to this computer (a loopback address) and only when CORAL_INTAKE_CALLBACK_LOOPBACK=1 is set (tests, a connector on the same computer);
//   - no user name or password in it; no proxy;
//   - the address Coral connects to is checked when the connection is made, after DNS: a private, link-local (the cloud metadata address included), loopback, multicast, unspecified or reserved address is
//     refused whatever the name said, so a name that resolves inside, or changes its answer between a check and a connect, gets nothing;
//   - a redirect is never followed (a redirect answer is a failed try), so an address that passes cannot send Coral to one that would not;
//   - 5 s to connect, 10 s in all, at most 4 KB of the answer read and none of it kept or shown;
//   - the body holds only what Closeout holds: no folder, secret or terminal text.

const (
	callbackEnv         = "CORAL_INTAKE_CALLBACK_LOOPBACK"
	callbackMaxBody     = 64 << 10
	callbackMaxAnswer   = 4 << 10
	callbackSigHeader   = "X-Coral-Signature"
	callbackTimeHeader  = "X-Coral-Timestamp"
	callbackDeliveryHdr = "X-Coral-Delivery"
)

// callbackBackoff is the wait after the first, second, third and fourth failed try; a fifth failure ends the tries.
var callbackBackoff = []time.Duration{time.Minute, 5 * time.Minute, 30 * time.Minute, 2 * time.Hour}

// callbackMaxTries is how many times a callback is tried in all.
var callbackMaxTries = len(callbackBackoff) + 1

// callbackLoopbackAllowed is whether this Coral may call an address on this computer: off unless the environment says so.
func callbackLoopbackAllowed() bool { return strings.TrimSpace(getenv(callbackEnv)) == "1" }

var getenv = os.Getenv

// callbackURLProblem says why an address cannot be a callback (""), by its text alone: the address a name resolves to is checked when Coral connects.
func callbackURLProblem(raw string, allowLoopback bool) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return "must be an https address"
	}
	if u.User != nil {
		return "must not carry a user name or password"
	}
	host := u.Hostname()
	if host == "" {
		return "must be an https address"
	}
	if p := u.Port(); p != "" {
		if n, err := strconv.Atoi(p); err != nil || n < 1 || n > 65535 {
			return "has a port that is not valid"
		}
	}
	switch u.Scheme {
	case "https":
		return ""
	case "http":
		if allowLoopback && isLoopbackHost(host) {
			return ""
		}
		return "must be an https address"
	}
	return "must be an https address"
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// callbackSender sends a signed callback. The zero value is not usable: make one with newCallbackSender.
type callbackSender struct {
	allowLoopback bool
	client        *http.Client
	now           func() time.Time
}

func newCallbackSender(allowLoopback bool) *callbackSender {
	dialer := &net.Dialer{
		Timeout: 5 * time.Second,
		// Control runs for every connection Coral makes, after the name is resolved and before it connects: the one place the real address is known.
		Control: func(network, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return errCallbackAddress
			}
			ip := net.ParseIP(host)
			if ip == nil {
				return errCallbackAddress
			}
			if !callbackIPAllowed(ip, allowLoopback) {
				return errCallbackAddress
			}
			return nil
		},
	}
	tr := &http.Transport{
		Proxy:                  nil,
		DialContext:            dialer.DialContext,
		TLSHandshakeTimeout:    5 * time.Second,
		ResponseHeaderTimeout:  8 * time.Second,
		DisableKeepAlives:      true,
		MaxResponseHeaderBytes: 16 << 10,
	}
	return &callbackSender{allowLoopback: allowLoopback, now: time.Now, client: &http.Client{
		Transport:     tr,
		Timeout:       10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// callbackIPAllowed is whether Coral may call ip: loopback only when allowed, nothing private, link-local, unspecified or reserved. The dial's Control hook and send's check of a literal address share it.
func callbackIPAllowed(ip net.IP, allowLoopback bool) bool {
	if allowLoopback && ip.IsLoopback() {
		return true
	}
	return !httputil.IsIPBlocked(ip)
}

var errCallbackAddress = errors.New("the address is one Coral does not call (private, loopback, link-local or reserved)")

// callbackSignature is the signature of a body sent at a time: HMAC-SHA256 of "<unix time>.<body>" with the intake's secret, in hex. The receiver recomputes it and compares in constant time; the time lets it
// refuse an old delivery.
func callbackSignature(secret, timestamp string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(timestamp))
	mac.Write([]byte("."))
	mac.Write(body)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

// send makes one try. The error is a short plain sentence that holds neither the secret, the address nor the answer's text.
func (c *callbackSender) send(ctx context.Context, rawURL, secret, delivery string, body []byte) error {
	if len(body) > callbackMaxBody {
		return errors.New("the summary is too large to send")
	}
	if p := callbackURLProblem(rawURL, c.allowLoopback); p != "" {
		return errors.New("the callback address " + p)
	}
	// A literal address is refused here, before any dial: Windows refuses to connect to 0.0.0.0 before the dial's Control hook runs, so the hook alone gave "could not be reached" there (task #26970). A name is still checked at the connection.
	if u, err := url.Parse(rawURL); err == nil {
		if ip := net.ParseIP(u.Hostname()); ip != nil && !callbackIPAllowed(ip, c.allowLoopback) {
			return errCallbackAddress
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, rawURL, bytes.NewReader(body))
	if err != nil {
		return errors.New("the callback address is not valid")
	}
	ts := strconv.FormatInt(c.now().Unix(), 10)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Coral-Intake/1")
	req.Header.Set(callbackDeliveryHdr, delivery)
	req.Header.Set(callbackTimeHeader, ts)
	req.Header.Set(callbackSigHeader, callbackSignature(secret, ts, body))
	resp, err := c.client.Do(req)
	if err != nil {
		if errors.Is(err, errCallbackAddress) || strings.Contains(err.Error(), errCallbackAddress.Error()) {
			return errCallbackAddress
		}
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			return errors.New("the callback address did not answer in time")
		}
		return errors.New("the callback address could not be reached")
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, callbackMaxAnswer))
	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		return nil
	case resp.StatusCode >= 300 && resp.StatusCode < 400:
		return errors.New("the callback address answered with a redirect, which is not followed")
	default:
		return fmt.Errorf("the callback address answered %d", resp.StatusCode)
	}
}
