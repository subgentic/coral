package background

import (
	"context"
	"log/slog"
	"strconv"

	"github.com/subgentic/coral/internal/store"
)

// The origin of an automated session (task #26579): the caller that starts a run puts it on the context, and the launcher records it on the session it starts, so History can leave the
// run's chat out by default. A launch with none on its context is the person's own work.
type launchOrigin struct{ kind, ref string }

type launchOriginKey struct{}

func withLaunchOrigin(ctx context.Context, kind string, runID int64) context.Context {
	return context.WithValue(ctx, launchOriginKey{}, launchOrigin{kind: kind, ref: strconv.FormatInt(runID, 10)})
}

// recordLaunchOrigin writes the context's origin for a session just started.
func (l *AgentLauncher) recordLaunchOrigin(ctx context.Context, sessionID string) {
	o, ok := ctx.Value(launchOriginKey{}).(launchOrigin)
	if !ok || l.sessDB == nil {
		return
	}
	if err := l.sessDB.SetSessionOrigin(ctx, sessionID, o.kind, o.ref); err != nil {
		slog.Warn("could not record where an automated session came from", "session_id", sessionID, "origin", o.kind, "error", err)
	}
}

// jobOriginKind is what a scheduled run's session is: an API run is the __oneshot__ sentinel job's, any other is a scheduled job's.
func jobOriginKind(job store.ScheduledJob) string {
	if job.Name == "__oneshot__" {
		return store.OriginOneshot
	}
	return store.OriginJob
}
