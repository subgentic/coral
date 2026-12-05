package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strings"

	"github.com/subgentic/coral/internal/codexplugins"
	"github.com/subgentic/coral/internal/foldertrust"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
)

var codexPublisherID = regexp.MustCompile(`^github\.com/[a-z0-9][a-z0-9-]{0,38}$`)

func publisherGrants(raw string) []string {
	var ids []string
	if len(raw) > 8192 || json.Unmarshal([]byte(raw), &ids) != nil || len(ids) > 64 {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	for _, id := range ids {
		if codexPublisherID.MatchString(id) && !seen[id] {
			out = append(out, id)
			seen[id] = true
		}
	}
	return out
}

func CodexPublishersFromSettings(ss *store.SessionStore) func() []string {
	return func() []string {
		s, err := ss.GetSettings(context.Background())
		if err != nil {
			return nil
		}
		return publisherGrants(setreg.Raw(s, setreg.CodexTrustedPublishers))
	}
}

type codexPublisherOffer struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Sources []string `json:"sources"`
	Trusted bool     `json:"trusted"`
}

func codexPublisherOffers(grants []string) []codexPublisherOffer {
	home, _ := os.UserHomeDir()
	byID := map[string]*codexPublisherOffer{}
	for _, id := range grants {
		byID[id] = &codexPublisherOffer{ID: id, Name: strings.TrimPrefix(id, "github.com/"), Trusted: true, Sources: []string{}}
	}
	for _, p := range codexplugins.Discover(foldertrust.CodexConfigPath(home)) {
		o := byID[p.PublisherID]
		if o == nil {
			o = &codexPublisherOffer{ID: p.PublisherID, Name: p.Publisher, Sources: []string{}}
			byID[p.PublisherID] = o
		}
		o.Name = p.Publisher
		found := false
		for _, s := range o.Sources {
			if s == p.Source {
				found = true
			}
		}
		if !found {
			o.Sources = append(o.Sources, p.Source)
		}
	}
	out := []codexPublisherOffer{}
	for _, o := range byID {
		sort.Strings(o.Sources)
		out = append(out, *o)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// This branch of the existing local owner-only hook-trust endpoint changes one
// source-bound grant atomically. Request text cannot supply a publisher label,
// plugin path, command or hash. Unknown identities may only be removed.
func (h *CloudHandler) setCodexPublisher(w http.ResponseWriter, r *http.Request, id string, on bool) {
	if !codexPublisherID.MatchString(id) {
		errBadRequest(w, "Choose an installed publisher source")
		return
	}
	if on {
		found := false
		for _, p := range codexPublisherOffers(nil) {
			if p.ID == id && len(p.Sources) > 0 {
				found = true
			}
		}
		if !found {
			errBadRequest(w, "That publisher source is no longer installed or cannot be verified")
			return
		}
	}
	full := false
	_, err := h.ss.EditSettingList(r.Context(), setreg.CodexTrustedPublishers, 0, func(ids []string) []string {
		var out []string
		exists := false
		for _, old := range ids {
			if !codexPublisherID.MatchString(old) {
				continue
			}
			if old == id {
				exists = true
				if !on {
					continue
				}
			}
			out = append(out, old)
		}
		if on && !exists {
			if len(out) >= 64 {
				full = true
			} else {
				out = append(out, id)
			}
		}
		return out
	})
	if err != nil {
		errInternalServer(w, "Could not save trusted publishers")
		return
	}
	if full {
		writeError(w, http.StatusConflict, "publisher_limit", "Remove a trusted publisher before adding another")
		return
	}
	writeJSON(w, http.StatusOK, h.codexTrustStatus(r))
}
