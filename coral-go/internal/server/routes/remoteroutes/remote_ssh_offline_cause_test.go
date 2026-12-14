package remoteroutes

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"testing"
	"time"

	"github.com/subgentic/coral/internal/sshprov"
	"github.com/subgentic/coral/internal/store"
	proxy "github.com/subgentic/coral/pkg/hubproxy"
)

// Why a computer reached over SSH does not answer (task #26560): "ssh" when SSH itself did not connect, "coral" when it did and nothing answered at Coral's port, "" while it answers, for a refusal of its own,
// and for a computer reached by its address (whose reasons are probeFailure's sentences).
func TestSSHOfflineCause(t *testing.T) {
	str := func(s string) *string { return &s }
	sshErr := `Get "http://remote.invalid/api/health": ` + sshprov.ErrStreamUnreachable.Error()
	for _, c := range []struct {
		name string
		row  store.RemoteServer
		want string
	}{
		{"ssh failed (the poller's error)", store.RemoteServer{Transport: store.RemoteTransportSSH, Status: store.RemoteStatusUnreachable, LastError: str(sshErr)}, "ssh"},
		{"ssh failed (Test's sentence)", store.RemoteServer{Transport: store.RemoteTransportSSH, Status: store.RemoteStatusUnreachable, LastError: str(sshprov.ErrStreamUnreachable.Error())}, "ssh"},
		{"coral not running", store.RemoteServer{Transport: store.RemoteTransportSSH, Status: store.RemoteStatusUnreachable, LastError: str(`Get "http://remote.invalid/api/sessions/live": EOF`)}, "coral"},
		{"no error recorded", store.RemoteServer{Transport: store.RemoteTransportSSH, Status: store.RemoteStatusUnreachable}, "coral"},
		{"online", store.RemoteServer{Transport: store.RemoteTransportSSH, Status: store.RemoteStatusOnline, LastError: str(sshErr)}, ""},
		{"key refused", store.RemoteServer{Transport: store.RemoteTransportSSH, Status: store.RemoteStatusUnauthorized}, ""},
		{"by address", store.RemoteServer{Transport: store.RemoteTransportHTTP, Status: store.RemoteStatusUnreachable, LastError: str(sshErr)}, ""},
	} {
		if got := sshOfflineCause(&c.row); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
		if got := viewRemote(&c.row).OfflineCause; got != c.want {
			t.Errorf("%s: the view says %q, want %q", c.name, got, c.want)
		}
	}
}

// failingTarget answers every request with one error, as a stream target whose SSH did not connect does.
type failingTarget struct{ err error }

func (f failingTarget) RoundTrip(*http.Request) (*http.Response, error) { return nil, f.err }
func (f failingTarget) DialWS(context.Context, string, string, []string) (proxy.WSConn, error) {
	return nil, f.err
}

// Test of a computer reached over SSH keeps SSH's own fixed sentence when SSH did not connect, so the page can say SSH failed and not that Coral is not running (task #26560); any other failure stays "could not connect".
func TestCheckTargetHealthSaysWhenSSHFailed(t *testing.T) {
	got := CheckTargetHealth(context.Background(), failingTarget{fmt.Errorf("dial: %w", sshprov.ErrStreamUnreachable)}, time.Second)
	if got.Status != store.RemoteStatusUnreachable || got.Err != sshprov.ErrStreamUnreachable.Error() {
		t.Errorf("SSH failed: %+v", got)
	}
	if sshOfflineCause(&store.RemoteServer{Transport: store.RemoteTransportSSH, Status: got.Status, LastError: &got.Err}) != "ssh" {
		t.Errorf("Test's sentence is not read as SSH failing")
	}
	got = CheckTargetHealth(context.Background(), failingTarget{io.EOF}, time.Second)
	if got.Status != store.RemoteStatusUnreachable || got.Err != "could not connect" {
		t.Errorf("Coral not answering: %+v", got)
	}
}
