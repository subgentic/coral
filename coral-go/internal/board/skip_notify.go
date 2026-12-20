package board

import "context"

type skipNotifyKey struct{}

// WithSkipNotify marks system board posts stored under ctx as log-only (skip_notify = 1, task #28339):
// the message is persisted to board history/UI and returned on the next ReadMessages, while unread counts
// and BoardNotifier wakeup queries skip it. Only honored for system posts (is_system = true); ordinary
// agent/operator/cross-team posts always ignore it.
func WithSkipNotify(ctx context.Context) context.Context {
	return context.WithValue(ctx, skipNotifyKey{}, true)
}

// SkipNotifyFrom reports whether ctx carries WithSkipNotify.
func SkipNotifyFrom(ctx context.Context) bool {
	v, _ := ctx.Value(skipNotifyKey{}).(bool)
	return v
}

// PostSystemMessageSilent is PostSystemMessage with WithSkipNotify(ctx): persists to the board
// for audit/history without triggering a standalone unread wakeup.
func (s *Store) PostSystemMessageSilent(ctx context.Context, project, sender, content string, targetGroupID *string) (*Message, error) {
	return s.PostSystemMessage(WithSkipNotify(ctx), project, sender, content, targetGroupID)
}

// PostSystemDefusedMessageSilent is PostSystemDefusedMessage with WithSkipNotify(ctx): persists
// already-defused system text to the board without triggering a standalone unread wakeup.
func (s *Store) PostSystemDefusedMessageSilent(ctx context.Context, project, sender, content string, targetGroupID *string) (*Message, error) {
	return s.PostSystemDefusedMessage(WithSkipNotify(ctx), project, sender, content, targetGroupID)
}
