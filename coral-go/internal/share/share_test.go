package share

import (
	"context"
	"errors"
	"net/http"
	"testing"
)

type fakeProvider struct {
	id, label string
	st        Status
	stErr     error
	caps      Capabilities
}

func (f *fakeProvider) ID() string                                   { return f.id }
func (f *fakeProvider) Label() string                                { return f.label }
func (f *fakeProvider) Capabilities() Capabilities                   { return f.caps }
func (f *fakeProvider) Status(context.Context) (Status, error)       { return f.st, f.stErr }
func (f *fakeProvider) Disconnect(context.Context) error             { return nil }
func (f *fakeProvider) Upload(context.Context, File) (Handle, error) { return Handle{}, nil }
func (f *fakeProvider) ShareByEmail(context.Context, Handle, []string, Role) error {
	return ErrUnsupported
}
func (f *fakeProvider) CreateLink(context.Context, Handle, LinkSettings) (Link, error) {
	return Link{}, ErrUnsupported
}
func (f *fakeProvider) Connect(context.Context, string) (string, *http.Cookie, error) {
	return "", nil, ErrUnavailable
}

func TestTheRegistryKeepsProvidersInOrderAndRefusesABadOrRepeatedID(t *testing.T) {
	r := NewRegistry()
	for _, id := range []string{"dropbox", "gdrive", "box"} {
		if err := r.Register(&fakeProvider{id: id, label: id}); err != nil {
			t.Fatalf("register %s: %v", id, err)
		}
	}
	var got []string
	for _, p := range r.List() {
		got = append(got, p.ID())
	}
	if want := "dropbox,gdrive,box"; join(got) != want {
		t.Fatalf("order %s, want %s", join(got), want)
	}
	if err := r.Register(&fakeProvider{id: "dropbox"}); err == nil {
		t.Error("a second provider with the same id was accepted: two providers would share one token")
	}
	for _, bad := range []string{"", "Dropbox", "a b", "../x", "x:y", "1abc", "this-id-is-far-too-long-to-key-a-url-or-a-table"} {
		if err := r.Register(&fakeProvider{id: bad}); err == nil {
			t.Errorf("provider id %q accepted", bad)
		}
	}
	if err := r.Register(nil); err == nil {
		t.Error("a nil provider was accepted")
	}
	if p, ok := r.Get("gdrive"); !ok || p.ID() != "gdrive" {
		t.Error("Get did not find a registered provider")
	}
	if _, ok := r.Get("nope"); ok {
		t.Error("Get found a provider that is not registered")
	}
}

func join(s []string) string {
	out := ""
	for i, x := range s {
		if i > 0 {
			out += ","
		}
		out += x
	}
	return out
}

func TestViewsListOnlyAvailableProvidersAndNeverHideOnAStatusError(t *testing.T) {
	r := NewRegistry()
	_ = r.Register(&fakeProvider{id: "dropbox", label: "Dropbox", st: Status{Available: true, Connected: true, Account: "a"}, caps: Capabilities{Email: true, Link: true, LinkAudiences: []string{"team", "public"}}})
	_ = r.Register(&fakeProvider{id: "nokey", label: "No key", st: Status{Available: false}})
	_ = r.Register(&fakeProvider{id: "nothing", label: "Nothing", st: Status{Available: true}}) // available but can neither email nor link
	_ = r.Register(&fakeProvider{id: "broken", label: "Broken", stErr: errors.New("db down"), caps: Capabilities{Link: true}})
	v := r.Views(context.Background())
	if len(v) != 2 || v[0].ID != "dropbox" || v[1].ID != "broken" {
		t.Fatalf("views %+v: want dropbox and broken (a provider with no key built in is hidden; one whose status cannot be read is still offered)", v)
	}
	if !v[0].Connected || v[0].Label != "Dropbox" || !v[0].Capabilities.Email {
		t.Errorf("first view %+v", v[0])
	}
	if v[0].Capabilities.LinkAudiences[0] != "public" {
		t.Errorf("link audiences %v are not sorted", v[0].Capabilities.LinkAudiences)
	}
	if !v[1].Available || v[1].Connected {
		t.Errorf("a provider whose status failed is offered as available and not connected, got %+v", v[1])
	}
}
