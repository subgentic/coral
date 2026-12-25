package board

import "context"

type storedActorKey struct{}

// WithStoredActor says who a write is recorded as when the caller is the Operator (task #29403): a server collaborator acts with the Operator's authority, so every permission check still sees
// "Operator", but the row the write leaves (a task's creator, its completer or canceller, the editor and the actor of its steps and amendments) names the collaborator, "collab:<id>". It changes no
// check and nobody else's record: a writer who is not the Operator keeps their own name.
func WithStoredActor(ctx context.Context, who string) context.Context {
	if who == "" {
		return ctx
	}
	return context.WithValue(ctx, storedActorKey{}, who)
}

// storedActor is the name a write stores for who: the collaborator's when the context names one and who is the Operator, else who.
func storedActor(ctx context.Context, who string) string {
	if v, _ := ctx.Value(storedActorKey{}).(string); v != "" && IsOperatorName(who) {
		return v
	}
	return who
}
