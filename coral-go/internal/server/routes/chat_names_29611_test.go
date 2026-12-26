package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// Task #29611 part A (Hub #382364): the person's name and where they come from on each chat row and each live input frame: four Hub-safe fields, resolved at read time.

type chatRig struct {
	*peopleRig
	sh *SessionsHandler
}

func newChatRig(t *testing.T) *chatRig {
	t.Helper()
	p := newPeopleRig(t)
	setLinkKindsOf(func(ctx context.Context) (map[string]store.CloudLink, error) {
		ls, err := p.h.links.ListLinks(ctx)
		out := map[string]store.CloudLink{}
		for _, l := range ls {
			out[l.LinkID] = l
		}
		return out, err
	})
	t.Cleanup(func() { setLinkKindsOf(func(context.Context) (map[string]store.CloudLink, error) { return nil, nil }) })
	return &chatRig{peopleRig: p, sh: &SessionsHandler{bs: p.bs}}
}

func via(link, user string) context.Context {
	if strings.HasPrefix(user, board.HubPersonPrefix) { // a person's 128-bit id beside a short label every account here shares (task #29631)
		return board.WithActionVia(context.Background(), board.ActionVia{LinkID: link, HubUser: "hub-user-0000face", HubPerson: user})
	}
	return board.WithActionVia(context.Background(), board.ActionVia{LinkID: link, HubUser: user})
}

func (c *chatRig) type_(t *testing.T, ctx context.Context, session, text string) string {
	t.Helper()
	_, person, err := c.bs.NoteInputActor(ctx, session, "Operator", text)
	require.NoError(t, err)
	return person
}

func (c *chatRig) directoryRow(t *testing.T, key string) map[string]any {
	t.Helper()
	_, out := c.do(t, dashboardRequest(httptest.NewRequest(http.MethodGet, "/api/people", nil)))
	return rowByKey(t, out, key)
}

func fieldsOf(m map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range m {
		if strings.HasPrefix(k, "person") {
			out[k] = v
		}
	}
	return out
}

func TestChatRowsCarryTheFourSafeFieldsForEveryKindOfPersonAndNothingElse(t *testing.T) {
	c := newChatRig(t)
	ctx := context.Background()
	require.NoError(t, c.bs.SetHubPersonName(ctx, selfLink, nameUserA, "Dana Kim", board.NameSetBySelf))
	require.NoError(t, c.bs.SetHubPersonName(ctx, board.PersonLocal, "", "Sam", board.NameSetHere))
	kSelf := c.type_(t, via(selfLink, nameUserA), "s1", "one")
	kHub := c.type_(t, via(managedLink, nameUserB), "s1", "two")
	kLocal := c.type_(t, ctx, "s1", "three")
	require.Equal(t, board.PersonLocal, kLocal)
	msgs := []map[string]any{
		{"type": "user", "content": "one"}, {"type": "assistant", "content": "ok"}, {"type": "user", "content": "two"}, {"type": "user", "content": "three"}, {"type": "user", "content": "typed raw in the terminal"},
	}
	got := c.sh.withInputPersons(ctx, "s1", msgs, len(msgs))

	nSelf, nHub := c.directoryRow(t, kSelf)["n"], c.directoryRow(t, kHub)["n"]
	want := []map[string]any{
		{"person": kSelf, "person_name": "Dana Kim", "person_from": "self-hosted", "person_kind": "self-hosted", "person_n": nSelf},
		{},
		{"person": kHub, "person_from": "Coral Hub", "person_kind": "coral-hub", "person_n": nHub}, // unnamed: the reader draws "Operator" or "Operator N"
		{"person": board.PersonLocal, "person_name": "Sam", "person_from": "this computer", "person_kind": "local"},
		{}, // a line typed raw in the terminal: no sender, so no field
	}
	for i := range want {
		b1, _ := json.Marshal(fieldsOf(got[i]))
		wb := map[string]any{}
		for k, v := range want[i] {
			if f, ok := v.(float64); ok {
				wb[k] = f
			} else {
				wb[k] = v
			}
		}
		b2, _ := json.Marshal(wb)
		require.JSONEq(t, string(b2), string(b1), "message %d", i)
	}
	require.NotZero(t, nSelf)
	// nothing but those fields was added, and nothing sensitive is anywhere in a row
	for _, m := range got {
		raw, _ := json.Marshal(m)
		for _, leak := range []string{selfLink, managedLink, nameUserA, nameUserB, "hub_user", "email", "link", `"set"`, "Acme Hub", "h:"} {
			require.NotContains(t, string(raw), leak)
		}
	}
	require.Empty(t, msgs[0]["person_name"], "the reader's own messages are not written to")
}

func TestARenameShowsOnTheNextReadAndAnUnsafeStoredNameIsLeftOut(t *testing.T) {
	c := newChatRig(t)
	ctx := context.Background()
	k := c.type_(t, via(managedLink, nameUserA), "s1", "hi")
	read := func() map[string]any {
		return c.sh.withInputPersons(ctx, "s1", []map[string]any{{"type": "user", "content": "hi"}}, 1)[0]
	}
	require.NotContains(t, read(), "person_name")
	require.NoError(t, c.bs.SetSelfPersonName(ctx, managedLink, nameUserA, "Dana"))
	require.Equal(t, "Dana", read()["person_name"])
	require.NoError(t, c.bs.SetSelfPersonName(ctx, managedLink, nameUserA, "Dana K"))
	require.Equal(t, "Dana K", read()["person_name"], "history follows the rename")
	require.NoError(t, c.bs.SetHubPersonName(ctx, managedLink, nameUserA, "legacy@example.com", board.NameSetBySelf)) // stored before the rules grew
	m := read()
	require.NotContains(t, m, "person_name", "unsafe: the reader falls back to the alias")
	require.Equal(t, "Coral Hub", m["person_from"])
	require.Equal(t, k, m["person"])
	// a link that was removed: no field of the four (the row is "Operator")
	_, err := c.sh.bs.Subscribe(ctx, "x", "y", "z", "s-x", nil, "")
	require.NoError(t, err)
	setLinkKindsOf(func(context.Context) (map[string]store.CloudLink, error) { return map[string]store.CloudLink{}, nil })
	m = read()
	require.Equal(t, k, m["person"])
	for _, f := range []string{"person_name", "person_from", "person_kind", "person_n"} {
		require.NotContains(t, m, f)
	}
}

// A paginated chat: the window is a tail of the transcript; its rows are matched and named as they are in a whole read.
func TestAWindowedChatReadNamesItsRowsToo(t *testing.T) {
	c := newChatRig(t)
	ctx := context.Background()
	require.NoError(t, c.bs.SetHubPersonName(ctx, selfLink, nameUserA, "Dana", board.NameSetBySelf))
	c.type_(t, via(managedLink, nameUserB), "s1", "first")
	k := c.type_(t, via(selfLink, nameUserA), "s1", "second")
	c.type_(t, via(selfLink, nameUserA), "s1", "third")
	window := []map[string]any{{"type": "user", "content": "second"}, {"type": "user", "content": "third"}} // a page of three: total 3, window 2
	got := c.sh.withInputPersons(ctx, "s1", window, 3)
	for i, m := range got {
		require.Equal(t, k, m["person"], i)
		require.Equal(t, "Dana", m["person_name"], i)
		require.Equal(t, "self-hosted", m["person_from"], i)
	}
	none := c.sh.withInputPersons(ctx, "s1", []map[string]any{{"type": "assistant", "content": "x"}}, 1)
	require.Equal(t, map[string]any{}, fieldsOf(none[0]))
}

func TestALiveInputFrameCarriesTheSameFieldsFromTheStampedPairWithoutANumber(t *testing.T) {
	c := newChatRig(t)
	ctx := context.Background()
	require.NoError(t, c.bs.SetHubPersonName(ctx, selfLink, nameUserA, "Dana Kim", board.NameSetBySelf))
	require.NoError(t, c.bs.SetHubPersonName(ctx, board.PersonLocal, "", "Sam", board.NameSetHere))
	frame := func(cx context.Context) map[string]any {
		id, person, err := c.bs.NoteInputActor(cx, "s1", "Operator", "x")
		require.NoError(t, err)
		return c.sh.inputFrame(cx, id, person, "typed")
	}
	f := frame(via(selfLink, nameUserA))
	require.Equal(t, "Dana Kim", f["person_name"])
	require.Equal(t, "self-hosted", f["person_from"])
	require.Equal(t, "self-hosted", f["person_kind"])
	require.NotContains(t, f, "person_n", "no directory scan on a live frame")
	require.Len(t, f, 8, "type, id, person, kind, at and the three fields")
	f = frame(via(managedLink, nameUserB))
	require.Equal(t, map[string]any{"person_from": "Coral Hub", "person_kind": "coral-hub"}, fieldsOf2(f))
	f = frame(ctx)
	require.Equal(t, map[string]any{"person_name": "Sam", "person_from": "this computer", "person_kind": "local"}, fieldsOf2(f))
	raw, _ := json.Marshal(f)
	for _, leak := range []string{selfLink, managedLink, nameUserA, "hub_user", "email"} {
		require.NotContains(t, string(raw), leak)
	}
	// an unsafe stored name is left out
	require.NoError(t, c.bs.SetHubPersonName(ctx, selfLink, nameUserA, "foo.com", board.NameSetBySelf))
	require.NotContains(t, frame(via(selfLink, nameUserA)), "person_name")
	// a link that is gone: none of them
	setLinkKindsOf(func(context.Context) (map[string]store.CloudLink, error) { return map[string]store.CloudLink{}, nil })
	require.Empty(t, fieldsOf2(frame(via(selfLink, nameUserA))))
	// no person (an agent): no frame fields at all
	require.Equal(t, 5, len(c.sh.inputFrame(ctx, 1, "", "typed")))
}

func fieldsOf2(f map[string]any) map[string]any {
	out := fieldsOf(f)
	delete(out, "person")
	return out
}

// A key link watches and is told nothing: the frame is never written to its socket.
func TestAKeyLinkViewIsNotToldOfAnInput(t *testing.T) {
	c := newChatRig(t)
	c.sh.inputViews.add("s1", &terminalStream{keyLink: true}) // a nil socket: a write would panic
	require.NotPanics(t, func() {
		c.sh.inputViews.announce("s1", c.sh.inputFrame(context.Background(), 1, board.PersonLocal, "typed"))
	})
}

// coral-hub #382380: person_from comes from the kind alone. A link's label (an email address, or "Operator") is never on a chat row or a frame, and not on a Hub viewer's people read either.
func TestPersonFromIsTheKindsFixedTextWhateverTheLinkIsCalled(t *testing.T) {
	for _, label := range []string{"alice@example.com", "Operator"} {
		c := newChatRig(t)
		ctx := context.Background()
		for _, l := range []string{selfLink, managedLink} {
			_, err := c.db.Exec(`UPDATE cloud_link SET label = ? WHERE link_id = ?`, label, l)
			require.NoError(t, err)
		}
		kSelf := c.type_(t, via(selfLink, nameUserA), "s1", "one")
		kHub := c.type_(t, via(managedLink, nameUserB), "s1", "two")
		kLocal := c.type_(t, ctx, "s1", "three")
		msgs := []map[string]any{{"type": "user", "content": "one"}, {"type": "user", "content": "two"}, {"type": "user", "content": "three"}}
		got := c.sh.withInputPersons(ctx, "s1", msgs, 3) // the chat read
		want := map[string]string{kSelf: "self-hosted", kHub: "Coral Hub", kLocal: "this computer"}
		for _, m := range got {
			require.Equal(t, want[m["person"].(string)], m["person_from"], label)
		}
		for key, pair := range map[string][2]string{kSelf: {selfLink, nameUserA}, kHub: {managedLink, nameUserB}} { // the terminal frame
			f := c.sh.inputFrame(via(pair[0], pair[1]), 7, key, "typed")
			require.Equal(t, want[key], f["person_from"], label)
		}
		require.Equal(t, "this computer", c.sh.inputFrame(ctx, 7, kLocal, "typed")["person_from"])
		raw, _ := json.Marshal(got)
		fr, _ := json.Marshal(c.sh.inputFrame(via(selfLink, nameUserA), 7, kSelf, "typed"))
		for _, b := range [][]byte{raw, fr} {
			require.NotContains(t, string(b), label)
			require.NotContains(t, string(b), "example.com")
		}
		// a Hub viewer's people read says the same
		_, out := c.do(t, peopleStamped(tunneledHub(httptest.NewRequest(http.MethodGet, "/api/people", nil)), selfLink, nameUserA))
		for _, one := range out["people"].([]any) {
			m := one.(map[string]any)
			require.Equal(t, map[string]string{"local": "this computer", "self-hosted": "self-hosted", "coral-hub": "Coral Hub"}[m["kind"].(string)], m["from"], label)
		}
		b, _ := json.Marshal(out)
		require.NotContains(t, string(b), "example.com")
	}
}
