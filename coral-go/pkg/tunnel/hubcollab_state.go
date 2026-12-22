package tunnel

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"sync"
)

// The collaborator epoch floors of ONE tunnel connection (#28585, U4). Memory only and per connection: a second Hub link has its own, a reconnect starts empty and unsynced, and a Coral restart
// forgets everything, so a collaborator stream is refused (never queued) until the Hub has sent the floors on this connection (collab-sync). Floors only rise. Both a revoke and a higher epoch on a new
// stream raise a floor and end the open streams of that collaborator below it, and nobody else's.
//
// The two messages ride the Hub's own service stream, on the connector, and never reach the local server:
//
//	POST /api/cloud/collab-sync    {"floors":{"hub-uid-<32 hex>":"<epoch>", ...}}   (an empty object counts)
//	POST /api/cloud/collab-revoke  {"hub_server_collab":"hub-uid-<32 hex>","min_epoch":"<epoch>"}   (min_epoch = the revoked epoch + 1)
//
// A stream a person or collaborator opened on these paths is refused: only a complete service stamp is taken.
const (
	CollabSyncPath   = "/api/cloud/collab-sync"
	CollabRevokePath = "/api/cloud/collab-revoke"
	// CollabSyncMaxBytes is the most a sync body may be, CollabRevokeMaxBytes a revoke body; the length is checked before anything is parsed.
	CollabSyncMaxBytes   = 512 * 1024
	CollabRevokeMaxBytes = 4 * 1024
	// CollabSyncMaxEntries is the most floors one sync may carry.
	CollabSyncMaxEntries = 4096
)

// ErrCollabNotSynced: a collaborator stream arrived before the Hub's collab-sync on this connection. ErrCollabStale: its epoch is below the floor.
var (
	ErrCollabNotSynced = errors.New("tunnel: collaborator floors not synced on this connection")
	ErrCollabStale     = errors.New("tunnel: collaborator epoch below the floor")
)

type collabOpen struct {
	id    string
	epoch uint64
	end   func()
}

type collabState struct {
	mu     sync.Mutex
	synced bool
	floor  map[string]uint64
	open   map[*collabOpen]struct{}
}

// raise lifts the floor of id to at least min and returns what to end: the open streams of id below it. mu is held.
func (c *collabState) raise(id string, min uint64) []*collabOpen {
	if c.floor == nil {
		c.floor = map[string]uint64{}
	}
	if min > c.floor[id] {
		c.floor[id] = min
	}
	var ending []*collabOpen
	for o := range c.open {
		if o.id == id && o.epoch < c.floor[id] {
			ending = append(ending, o)
		}
	}
	return ending
}

func endAll(l []*collabOpen) {
	for _, o := range l {
		o.end()
	}
}

// applySync sets the floors from a good sync and marks the connection synced. The ends run outside the lock.
func (c *collabState) applySync(floors map[string]uint64) {
	c.mu.Lock()
	var ending []*collabOpen
	for id, min := range floors {
		ending = append(ending, c.raise(id, min)...)
	}
	c.synced = true
	c.mu.Unlock()
	endAll(ending)
}

func (c *collabState) applyRevoke(id string, min uint64) {
	c.mu.Lock()
	ending := c.raise(id, min)
	c.mu.Unlock()
	endAll(ending)
}

// admit lets a collaborator stream in when the connection is synced and the epoch is not below the floor; a higher epoch raises the floor. end closes the stream. release removes it.
func (c *collabState) admit(id string, epoch uint64, end func()) (release func(), err error) {
	c.mu.Lock()
	if !c.synced {
		c.mu.Unlock()
		return nil, ErrCollabNotSynced
	}
	if epoch < c.floor[id] {
		c.mu.Unlock()
		return nil, ErrCollabStale
	}
	ending := c.raise(id, epoch)
	o := &collabOpen{id: id, epoch: epoch, end: end}
	if c.open == nil {
		c.open = map[*collabOpen]struct{}{}
	}
	c.open[o] = struct{}{}
	c.mu.Unlock()
	endAll(ending)
	return func() {
		c.mu.Lock()
		delete(c.open, o)
		c.mu.Unlock()
	}, nil
}

func parseEpoch(s string) (uint64, bool) {
	if !ValidCollabEpoch(s) {
		return 0, false
	}
	n, err := strconv.ParseUint(s, 10, 64)
	return n, err == nil && n > 0
}

// strictObject reads one JSON object token by token: every key once (after unescaping, so a literal and an escaped spelling of one key are a repeat), each value read by val. Anything else
// (a non-object, a repeat, trailing text) is false.
func strictObject(dec *json.Decoder, val func(key string) bool) bool {
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return false
	}
	seen := map[string]bool{}
	for dec.More() {
		t, err := dec.Token()
		k, isString := t.(string)
		if err != nil || !isString || seen[k] {
			return false
		}
		seen[k] = true
		if !val(k) {
			return false
		}
	}
	t, err := dec.Token()
	return err == nil && t == json.Delim('}')
}

func stringValue(dec *json.Decoder) (string, bool) {
	t, err := dec.Token()
	s, ok := t.(string)
	return s, err == nil && ok
}

func endOfBody(dec *json.Decoder) bool { _, err := dec.Token(); return err == io.EOF }

// parseCollabSync is the floors of a body that is exactly {"floors":{id:"epoch",...}}: at most CollabSyncMaxEntries, each key a ValidHubUserID, each value a canonical epoch string. The size is the
// caller's to check first.
func parseCollabSync(b []byte) (map[string]uint64, bool) {
	if bytes.IndexByte(b, '\\') >= 0 { // no valid key, id or decimal has a backslash: an escaped spelling is refused, not decoded
		return nil, false
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	var floors map[string]uint64
	ok := strictObject(dec, func(k string) bool {
		if k != "floors" || floors != nil {
			return false
		}
		floors = map[string]uint64{}
		return strictObject(dec, func(id string) bool {
			v, vok := stringValue(dec)
			n, eok := parseEpoch(v)
			if !vok || !eok || !ValidHubUserID(id) || len(floors) >= CollabSyncMaxEntries {
				return false
			}
			floors[id] = n
			return true
		})
	})
	if !ok || floors == nil || !endOfBody(dec) {
		return nil, false
	}
	return floors, true
}

// parseCollabRevoke is the id and min epoch of a body that is exactly {"hub_server_collab":"hub-uid-...","min_epoch":"<epoch>"}.
func parseCollabRevoke(b []byte) (string, uint64, bool) {
	if bytes.IndexByte(b, '\\') >= 0 {
		return "", 0, false
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	var id string
	var min uint64
	got := 0
	ok := strictObject(dec, func(k string) bool {
		v, vok := stringValue(dec)
		if !vok {
			return false
		}
		got++
		switch k {
		case "hub_server_collab":
			id = v
			return ValidHubUserID(v)
		case "min_epoch":
			var eok bool
			min, eok = parseEpoch(v)
			return eok
		}
		return false
	})
	if !ok || got != 2 || !endOfBody(dec) {
		return "", 0, false
	}
	return id, min, true
}

// isCollabControl reports whether a request is for one of the two control paths.
func isCollabControl(h Header) bool {
	return h.Method == http.MethodPost && (h.Path == CollabSyncPath || h.Path == CollabRevokePath)
}

// serveCollabControl answers a sync or a revoke. Only the Hub's own complete service stamp is taken (a collaborator, owner, guide or team stream, or a service stream with a query, is 403; a body over its cap is 400); the answer is 200 {"ok":true}, 403 for any other stream, or 400 for a body that is not exactly the message.
func (l *LocalHandler) serveCollabControl(s *Stream) {
	h := s.Header
	if s.collab == nil || !h.HubService || !ValidHubAsker(HubAsker{Server: h.AskServer, Board: h.AskBoard}) || h.Query != "" {
		_ = s.RespondWhole(ResponseHeader{Status: http.StatusForbidden}, []byte(`{}`)) // a person's, a collaborator's or any other stream
		return
	}
	max := int64(CollabSyncMaxBytes)
	if h.Path == CollabRevokePath {
		max = CollabRevokeMaxBytes
	}
	if h.ContentLength < 0 || h.ContentLength > max {
		_ = s.RespondWhole(ResponseHeader{Status: http.StatusBadRequest}, []byte(`{}`))
		return
	}
	body, err := io.ReadAll(io.LimitReader(s.RequestBody(max), max+1))
	if err != nil || int64(len(body)) > max {
		_ = s.RespondWhole(ResponseHeader{Status: http.StatusBadRequest}, []byte(`{}`))
		return
	}
	ok := false
	if h.Path == CollabSyncPath {
		var floors map[string]uint64
		if floors, ok = parseCollabSync(body); ok {
			s.collab.applySync(floors)
		}
	} else {
		var id string
		var min uint64
		if id, min, ok = parseCollabRevoke(body); ok {
			s.collab.applyRevoke(id, min)
		}
	}
	if !ok {
		_ = s.RespondWhole(ResponseHeader{Status: http.StatusBadRequest}, []byte(`{}`))
		return
	}
	_ = s.RespondWhole(ResponseHeader{Status: http.StatusOK}, []byte(`{"ok":true}`))
}

// collabGate admits a collaborator stream: it must be a complete stamp on a connection that advertised CapServerCollab, synced, with an epoch not below the floor. ok false means the stream was
// refused (and answered). release removes the open stream; end is what a revoke calls to close it.
func collabGate(s *Stream, h Header, end func()) (release func(), ok bool) {
	if h.ServerCollabID == "" {
		return func() {}, true
	}
	epoch, eok := parseEpoch(h.CollabEpoch)
	if s.collab == nil || !s.collabCap || !collabStamped(h) || !eok {
		s.Reject(CodeBadRequest, "bad request", 0)
		return nil, false
	}
	rel, err := s.collab.admit(h.ServerCollabID, epoch, end)
	if err != nil {
		s.Reject(CodePathNotAllowed, "path not allowed", 0)
		return nil, false
	}
	return rel, true
}
