package routes

import (
	"context"
	"net"
	"net/http/httptest"
	"net/netip"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/internal/auth"
	"github.com/subgentic/coral/internal/peercred"
)

// tcpConn is a connection with loopback TCP addresses and nothing else: auth.ConnContext reads only its addresses.
type tcpConn struct{ net.Conn }

func (tcpConn) RemoteAddr() net.Addr { return &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 40001} }
func (tcpConn) LocalAddr() net.Addr  { return &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 8420} }

// Task #26500: the file manager reveal (task #26423) is for Coral's own user on this computer. A loopback connection that belongs to another OS user, or that cannot be attributed,
// is refused and not offered the menu item, even when it carries a dashboard cookie.
func TestRevealCallerNeedsTheConnectionToBeCorallsOwnUser(t *testing.T) {
	for _, tc := range []struct {
		name    string
		verdict peercred.Verdict
		want    bool
	}{
		{"own user", peercred.Self, true},
		{"another OS user", peercred.OtherUser, false},
		{"a relay", peercred.Relay, false},
		{"unattributed", peercred.Unattributed, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Cleanup(auth.SetPeerAttribution(func(netip.AddrPort, netip.AddrPort) (peercred.Verdict, error) { return tc.verdict, nil }))
			r := httptest.NewRequest("GET", "/api/system/editors", nil)
			r.RemoteAddr = "127.0.0.1:40001"
			ctx := auth.ConnContext(context.WithValue(r.Context(), callerKindKey{}, callerDashCookie), tcpConn{})
			r = r.WithContext(ctx)
			require.Equal(t, tc.want, revealCaller(r))
		})
	}
}
