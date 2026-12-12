package queueroutes

import (
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/tunnel"
)

// The "ended" notice names the run's log, and only a path that can be believed and typed back.
func TestTheEndedNoticeNamesTheRunLog(t *testing.T) {
	zero := 0
	require.Equal(t, "[Coral] Your run on go-pool ended with exit 0. Read its output.", FinishedRunTextLog("go-pool", &zero, ""), "no log: the notice as it was")
	require.Equal(t, FinishedRunText("go-pool", &zero), FinishedRunTextLog("go-pool", &zero, ""))
	one := 1
	require.Equal(t, "[Coral] Your run on go-pool ended with exit 1. Its full output is in /Users/me/coral-data/run_logs/run-1-ab.log. Read its output.", FinishedRunTextLog("go-pool", &one, "/Users/me/coral-data/run_logs/run-1-ab.log"))
}

func TestARunLogPathIsBelievedOnlyFromThisComputerAndOnlyWhenPlain(t *testing.T) {
	local := httptest.NewRequest("POST", "/api/resources/go-pool/release", nil)
	local.RemoteAddr = "127.0.0.1:5555"
	good := "/Users/me/coral-data/run_logs/run-20261212T010101Z-ab12.log"
	require.Equal(t, good, runLogFrom(local, good))
	require.Equal(t, `C:\Users\me\coral-data\run_logs\run-1.log`, runLogFrom(local, `C:\Users\me\coral-data\run_logs\run-1.log`))
	for _, bad := range []string{"", "relative/run.log", "/tmp/a (1).log", "/tmp/`x`.log", "/tmp/$HOME.log", "/tmp/a\nb.log", "/tmp/a'b.log"} {
		require.Equal(t, "", runLogFrom(local, bad), "%q", bad)
	}
	remote := httptest.NewRequest("POST", "/api/resources/go-pool/release", nil)
	remote.RemoteAddr = "203.0.113.5:5555"
	require.Equal(t, "", runLogFrom(remote, good), "from another computer")
	viaHub := httptest.NewRequest("POST", "/api/resources/go-pool/release", nil)
	viaHub.RemoteAddr = "127.0.0.1:5555"
	viaHub.Header.Set(tunnel.ViaHeader, "1")
	require.Equal(t, "", runLogFrom(viaHub, good), "carried by the Hub's tunnel")
}
