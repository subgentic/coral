package tunnel

import (
	"context"
	"regexp"
)

// hubUserValue is the form of a Coral Hub user id, as coral-hub sends it in X-Coral-Hub-User.
var hubUserValue = regexp.MustCompile(`^hub-user-[0-9a-f]{8}$`)

// ValidHubUser reports whether s is a Coral Hub user id (hub-user-<8 hex>).
func ValidHubUser(s string) bool { return len(s) <= 32 && hubUserValue.MatchString(s) }

// hubPersonValue is the form of a Hub person id (task #29631, Hub #382644): a version and 128 bits, hub-person-v1- and 32 lower-case hex digits (46 bytes). The Hub derives it per link from the account, so it
// is the same for an account on one link and different on every other link and computer. Only the versions this Coral knows are accepted; a later version is not a person here, and the person cannot name themselves.
var hubPersonValue = regexp.MustCompile(`^hub-person-v1-[0-9a-f]{32}$`)

// ValidHubPerson reports whether s is a Hub person id of a version this Coral knows (hub-person-v1-<32 hex>).
func ValidHubPerson(s string) bool { return len(s) == 46 && hubPersonValue.MatchString(s) }

type hubUserKey struct{}
type hubPersonKey struct{}

// WithHubPerson returns ctx carrying the Hub person id a request is for. Session.RoundTrip and Session.DialWS send it in the stream's Header.HubPerson. Anything but a valid id of a known version is ignored.
func WithHubPerson(ctx context.Context, id string) context.Context {
	if !ValidHubPerson(id) {
		return ctx
	}
	return context.WithValue(ctx, hubPersonKey{}, id)
}

func hubPersonFrom(ctx context.Context) string {
	u, _ := ctx.Value(hubPersonKey{}).(string)
	return u
}

// WithHubUser returns ctx carrying the Coral Hub user a request is for. Session.RoundTrip and
// Session.DialWS send it in the stream's Header.HubUser, so the connector can cap what one
// viewer holds open (#3642). Anything but a valid id is ignored.
func WithHubUser(ctx context.Context, user string) context.Context {
	if !ValidHubUser(user) {
		return ctx
	}
	return context.WithValue(ctx, hubUserKey{}, user)
}

func hubUserFrom(ctx context.Context) string {
	u, _ := ctx.Value(hubUserKey{}).(string)
	return u
}
