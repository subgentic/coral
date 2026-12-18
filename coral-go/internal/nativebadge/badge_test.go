package nativebadge

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
)

func TestLabelsAndClearing(t *testing.T) {
	for _, tc := range []struct {
		n                int
		icon, dock, menu string
	}{
		{-1, "", "", "Needs you (0)"}, {0, "", "", "Needs you (0)"}, {1, "1", "1", "Needs you (1)"}, {99, "99", "99", "Needs you (99)"}, {100, "•", "100", "Needs you (100)"},
	} {
		if Label(tc.n) != tc.icon || DockLabel(tc.n) != tc.dock || MenuTitle(tc.n) != tc.menu {
			t.Fatalf("count %d: incorrect labels", tc.n)
		}
	}
}

func TestReadCountNotPageLength(t *testing.T) {
	for _, tc := range []struct {
		body   string
		status int
		want   int
		fail   bool
	}{
		{`{"count":42,"items":[{}],"not_included":["welcome","failed_runs"]}`, 200, 42, false},
		{`{"count":0,"items":[]}`, 200, 0, false},
		{`{"count":-1}`, 200, 0, true}, {`{}`, 200, 0, true}, {`{"count":1.5}`, 200, 0, true},
		{`{"count":0,"unread_sources":["files"]}`, 200, 0, true},
		{`{"count":1,"not_included":["unreachable_machines"]}`, 200, 0, true},
		{`not json`, 200, 0, true}, {`{"count":0}`, 403, 0, true},
	} {
		t.Run(tc.body, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.RequestURI() != "/api/needs-you?limit=1" {
					t.Errorf("unexpected request: %s", r.URL)
				}
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			}))
			defer server.Close()
			n, err := Read(context.Background(), server.URL, t.TempDir())
			if (err != nil) != tc.fail || n != tc.want {
				t.Fatalf("count %d, err %v", n, err)
			}
		})
	}
}

func TestReadRefusesRemoteAndRedirect(t *testing.T) {
	if _, err := Read(context.Background(), "https://example.com", t.TempDir()); err == nil {
		t.Fatal("remote accepted")
	}
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("redirect followed") }))
	defer destination.Close()
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, destination.URL, 302) }))
	defer source.Close()
	if _, err := Read(context.Background(), source.URL, t.TempDir()); err == nil {
		t.Fatal("redirect accepted")
	}
}

func TestWatchChangesRetainsErrorsClearsAndStops(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	calls := 0
	var got []int
	watch(ctx, func(context.Context) (int, error) {
		calls++
		switch calls {
		case 1, 2:
			return 3, nil
		case 3:
			return 0, errors.New("offline")
		case 4:
			return 0, nil
		}
		cancel()
		return 99, nil
	}, func(n int) { got = append(got, n) }, time.Nanosecond, time.Nanosecond)
	if !reflect.DeepEqual(got, []int{3, 0}) {
		t.Fatalf("updates %v", got)
	}
}

func TestWatchFailureUsesBackoffAndCancelsRequest(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	calls := 0
	watch(ctx, func(context.Context) (int, error) { calls++; return 0, errors.New("offline") }, func(int) { t.Error("failed read changed badge") }, time.Nanosecond, time.Hour)
	if calls != 1 {
		t.Fatalf("backoff made %d reads", calls)
	}
	ctx, cancel = context.WithCancel(context.Background())
	watch(ctx, func(c context.Context) (int, error) { cancel(); <-c.Done(); return 1, nil }, func(int) { t.Error("updated after cancellation") }, time.Hour, time.Hour)
}
