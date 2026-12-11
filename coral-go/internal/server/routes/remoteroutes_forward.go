package routes

import (
	"context"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/server/routes/remoteroutes"
	"github.com/subgentic/coral/internal/sshprov"
	"github.com/subgentic/coral/internal/store"
	proxy "github.com/subgentic/coral/pkg/hubproxy"
)

// The remote computers' routes live in remoteroutes (task #25656); these keep the names the server, the provisioner and the sessions list use.
type (
	RemoteServersHandler = remoteroutes.RemoteServersHandler
	RemoteResolver       = remoteroutes.RemoteResolver
	RemoteHealth         = remoteroutes.RemoteHealth
	FailureSink          = remoteroutes.FailureSink
	SSHLinkKeyMaker      = remoteroutes.SSHLinkKeyMaker
)

// NewRemoteServersHandler creates the registry handler over this hub's link id.
func NewRemoteServersHandler(db *store.DB, cfg *config.Config) *RemoteServersHandler {
	return remoteroutes.NewRemoteServersHandler(db, cfg, HubLinkID)
}

// NewRemoteResolver wraps the registry store for use by the proxy and poller.
func NewRemoteResolver(s *store.RemoteServerStore) *RemoteResolver {
	return remoteroutes.NewRemoteResolver(s)
}

// MountRemoteProxy registers the hub proxy on r, with the person signed in at this hub carried to the computer (proxyContext).
func MountRemoteProxy(r chi.Router, resolver proxy.Resolver) http.Handler {
	return remoteroutes.MountRemoteProxy(r, resolver, proxyContext)
}

// CheckRemoteHealth probes a remote's /api/health.
func CheckRemoteHealth(ctx context.Context, baseURL, apiKey string, allowPrivate bool, timeout time.Duration) RemoteHealth {
	return remoteroutes.CheckRemoteHealth(ctx, baseURL, apiKey, allowPrivate, timeout)
}

// CheckTargetHealth probes a computer's /api/health through its target (an ssh stream or plain HTTP).
func CheckTargetHealth(ctx context.Context, t proxy.Target, timeout time.Duration) RemoteHealth {
	return remoteroutes.CheckTargetHealth(ctx, t, timeout)
}

// SSHCreateLinkKey makes a request key on a computer over SSH, for a second Hub's join (#21220).
func SSHCreateLinkKey(ctx context.Context, sshTarget, name string) (string, error) {
	return remoteroutes.SSHCreateLinkKey(ctx, sshTarget, name)
}

func remoteErr(w http.ResponseWriter, err error) { remoteroutes.RemoteErr(w, err) }

func sshTargetOf(stored string) (sshprov.Target, error) { return remoteroutes.SSHTargetOf(stored) }

func newSSHTarget(rs *store.RemoteServer, key string) (*sshprov.StreamTarget, error) {
	return remoteroutes.NewSSHTarget(rs, key)
}
