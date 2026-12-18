// Package nativebadge reads the same Needs-you count as the Inbox without opening a GUI.
package nativebadge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/subgentic/coral/internal/auth"
	"github.com/subgentic/coral/internal/cliauth"
)

// Label is compact native icon text. An empty label removes the badge.
func Label(count int) string {
	if count <= 0 {
		return ""
	}
	if count > 99 {
		return "•"
	}
	return strconv.Itoa(count)
}

// DockLabel keeps the full count where the Dock provides room.
func DockLabel(count int) string {
	if count <= 0 {
		return ""
	}
	return strconv.Itoa(count)
}

// MenuTitle always spells out the exact count, including when the icon has a dot.
func MenuTitle(count int) string { return fmt.Sprintf("Needs you (%d)", max(0, count)) }

// Read uses Coral's existing list; limit only limits items, never its count.
// Only the local server is read: a remote window must not use this computer's identity.
func Read(ctx context.Context, baseURL, dataDir string) (int, error) {
	u, err := url.Parse(baseURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || !auth.IsLoopbackHost(u.Hostname()) || u.User != nil {
		return 0, errors.New("badge server must be local")
	}
	u.Path, u.RawPath, u.RawQuery, u.Fragment = "/api/needs-you", "", "limit=1", ""
	client := &http.Client{Timeout: 4 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if tok, err := cliauth.ReadToken(dataDir); err == nil {
		client.Transport = cliauth.Transport{Base: http.DefaultTransport, Token: tok, Dir: dataDir}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return 0, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("badge read: HTTP %d", resp.StatusCode)
	}
	var a struct {
		Count       *int     `json:"count"`
		Unread      []string `json:"unread_sources"`
		NotIncluded []string `json:"not_included"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32<<10)).Decode(&a); err != nil {
		return 0, err
	}
	if a.Count == nil || *a.Count < 0 || len(a.Unread) > 0 {
		return 0, errors.New("incomplete badge count")
	}
	for _, missing := range a.NotIncluded {
		if missing == "unreachable_machines" {
			return 0, errors.New("incomplete badge count")
		}
	}
	return *a.Count, nil
}

// Watch updates only when a complete count changes, keeping the last known badge
// on errors. Unreachable servers back off; stopping cancels an in-flight request.
func Watch(ctx context.Context, baseURL, dataDir string, update func(int)) {
	watch(ctx, func(ctx context.Context) (int, error) { return Read(ctx, baseURL, dataDir) }, update, 5*time.Second, 30*time.Second)
}

func watch(ctx context.Context, read func(context.Context) (int, error), update func(int), interval, backoff time.Duration) {
	last, have := 0, false
	for ctx.Err() == nil {
		count, err := read(ctx)
		if ctx.Err() != nil {
			return
		}
		delay := interval
		if err != nil {
			delay = backoff
		} else if !have || count != last {
			last, have = count, true
			update(count)
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}
