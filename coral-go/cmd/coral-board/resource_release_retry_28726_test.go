package main

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// #28726: one release call that failed left the slot held until its lease ran out, with the command long finished and the line stuck behind it.
func TestTheReleaseAtTheEndOfARunIsTriedAgainWhenTheServerFails(t *testing.T) {
	isolateBoardEnv(t)
	prevTries, prevAfter := releaseTries, releaseRetryAfter
	releaseTries, releaseRetryAfter = 5, time.Millisecond
	defer func() { releaseTries, releaseRetryAfter = prevTries, prevAfter }()
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) < 3 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	serverURL = srv.URL
	if !releaseRunSlot("go-pool", map[string]any{"subscriber_id": "Me", "run_id": "r1"}) {
		t.Fatal("the release was never heard")
	}
	if n := calls.Load(); n != 3 {
		t.Fatalf("calls = %d, want 3 (two failures, then the answer)", n)
	}
}

func TestADefiniteAnswerToTheReleaseIsNotRepeated(t *testing.T) {
	isolateBoardEnv(t)
	prevAfter := releaseRetryAfter
	releaseRetryAfter = time.Millisecond
	defer func() { releaseRetryAfter = prevAfter }()
	for _, code := range []int{http.StatusOK, http.StatusConflict, http.StatusNotFound} {
		var calls atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			w.WriteHeader(code)
		}))
		serverURL = srv.URL
		if !releaseRunSlot("go-pool", map[string]any{"subscriber_id": "Me", "run_id": "r1"}) || calls.Load() != 1 {
			t.Fatalf("status %d: one call expected, got %d", code, calls.Load())
		}
		srv.Close()
	}
}

func TestTheReleaseGivesUpAfterItsTriesAndSaysHowToFreeTheSlot(t *testing.T) {
	isolateBoardEnv(t)
	prevTries, prevAfter := releaseTries, releaseRetryAfter
	releaseTries, releaseRetryAfter = 3, time.Millisecond
	defer func() { releaseTries, releaseRetryAfter = prevTries, prevAfter }()
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer srv.Close()
	serverURL = srv.URL
	if releaseRunSlot("go-pool", map[string]any{"subscriber_id": "Me"}) {
		t.Fatal("a server that never answered was reported as having heard")
	}
	if calls.Load() != 3 {
		t.Fatalf("calls = %d, want 3", calls.Load())
	}
}
