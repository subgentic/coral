package board

import "context"

type recordedActorKey struct{}

// WithRecordedActor says who a write is RECORDED as when it is made with the Operator's authority by someone else: a server collaborator ("collab:<id>", task #29403), who acts with the Operator's rights and
// is stored as themselves, never as the owner. It changes only what is written as the author, closer or actor; every permission check still sees "Operator".
func WithRecordedActor(ctx context.Context, who string) context.Context {
	if who == "" {
		return ctx
	}
	return context.WithValue(ctx, recordedActorKey{}, who)
}

// recordedAs is the name a write by `actor` is stored under: the recorded actor when the request carries one and the actor is the Operator, else the actor unchanged.
func recordedAs(ctx context.Context, actor string) string {
	if who, _ := ctx.Value(recordedActorKey{}).(string); who != "" && IsOperatorName(actor) {
		return who
	}
	return actor
}
