package routes

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/pkg/tunnel"
)

// A signed upload over 1 MiB (task #21917, Security's conditions on its design note). With the trusted-device switch on, a hub-write whose body is too large to hold carries the hash the signer signed in
// Coral-Device-Body-Sha256. The guard verifies the signature on that header value FIRST (so an unsigned or replayed request never makes it read a byte), then streams the body into a private file through a SHA-256 and a
// byte counter, compares the hash with the signed one, and only on a match lets the handler run, reading that very file: the bytes the handler parses are the bytes that were hashed, and nothing is stored before the
// check. A mismatch, a short or a long body is body_hash and the file is gone.

const (
	streamPerLink  = 2 // spools at once on one link
	streamPerHost  = 4 // spools at once on this computer
	streamChunk    = 64 << 10
	streamDirName  = "relayed-spool"
	streamFilePart = "spool-*.tmp"
)

var (
	streamIdle  = 30 * time.Second // no byte for this long frees the slot (a variable so a test need not wait)
	streamTotal = 5 * time.Minute  // the whole body is read within this
)

var errSpoolWrite = errors.New("spool_write")

// relayedSpoolDir is the folder the spools are made in (set at startup by SetRelayedSpoolDir): 0700, under the data dir, swept of stale files when it is set.
var relayedSpoolDir = ""

// SetRelayedSpoolDir makes the spool folder under dataDir (0700) and removes any file a crashed run left in it.
func SetRelayedSpoolDir(dataDir string) {
	if dataDir == "" {
		return
	}
	d := filepath.Join(dataDir, streamDirName)
	if err := os.MkdirAll(d, 0o700); err != nil {
		slog.Warn("[device] the spool folder for signed uploads could not be made; signed uploads over 1 MiB stay refused", "error", err)
		return
	}
	_ = os.Chmod(d, 0o700)
	if es, err := os.ReadDir(d); err == nil {
		for _, e := range es {
			if strings.HasPrefix(e.Name(), "spool-") {
				_ = os.Remove(filepath.Join(d, e.Name()))
			}
		}
	}
	relayedSpoolDir = d
}

type spoolSlots struct {
	mu    sync.Mutex
	link  map[string]int
	total int
}

var spools = &spoolSlots{link: map[string]int{}}

// acquire takes a slot for the link, at once or never: a request that waits holds a Hub connection until it gives up (#23706).
func (s *spoolSlots) acquire(link string) (release func(), ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.total >= streamPerHost || s.link[link] >= streamPerLink {
		return nil, false
	}
	s.total++
	s.link[link]++
	var once sync.Once
	return func() {
		once.Do(func() {
			s.mu.Lock()
			s.total--
			if s.link[link]--; s.link[link] <= 0 {
				delete(s.link, link)
			}
			s.mu.Unlock()
		})
	}, true
}

// spoolFile is the request body the handler gets: the hashed bytes, read from the file they were written to. Closing it closes (and, where the system cannot unlink an open file, removes) the file.
type spoolFile struct {
	f    *os.File
	name string
}

func (s *spoolFile) Read(p []byte) (int, error) { return s.f.Read(p) }
func (s *spoolFile) Close() error {
	err := s.f.Close()
	if s.name != "" {
		_ = os.Remove(s.name)
	}
	return err
}

// spoolBody reads exactly want bytes of r.Body into a private file, hashing them, and returns the file rewound for reading. The read deadline moves on with each chunk (a sender that stalls frees its slot after
// streamIdle) and the whole read is cut at streamTotal. Short, long or a different hash is ErrBodyHash; a failed write (a full disk) is errSpoolWrite and nothing is kept.
func spoolBody(w http.ResponseWriter, r *http.Request, want int64, signed string) (*spoolFile, error) {
	if relayedSpoolDir == "" {
		return nil, errSpoolWrite
	}
	f, err := os.CreateTemp(relayedSpoolDir, streamFilePart) // 0600, random name
	if err != nil {
		return nil, errSpoolWrite
	}
	name := f.Name()
	keepName := ""
	if runtime.GOOS == "windows" { // an open file cannot be unlinked there: it is removed when the body is closed
		keepName = name
	} else {
		_ = os.Remove(name) // no path is left to swap; the open descriptor is the file
	}
	ok := false
	defer func() {
		if !ok {
			f.Close()
			if keepName != "" {
				_ = os.Remove(keepName)
			}
		}
	}()
	h := sha256.New()
	rc := http.NewResponseController(w)
	start := time.Now()
	buf := make([]byte, streamChunk)
	var n int64
	for n <= want {
		if time.Since(start) > streamTotal {
			return nil, devicekey.ErrBodyHash
		}
		_ = rc.SetReadDeadline(time.Now().Add(streamIdle))
		k, rerr := r.Body.Read(buf)
		if k > 0 {
			n += int64(k)
			if n > want {
				return nil, devicekey.ErrBodyHash // longer than the length it declared
			}
			h.Write(buf[:k])
			if _, werr := f.Write(buf[:k]); werr != nil {
				return nil, errSpoolWrite
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return nil, devicekey.ErrBodyHash
		}
	}
	_ = rc.SetReadDeadline(time.Time{})
	if n != want || subtle.ConstantTimeCompare([]byte(hex.EncodeToString(h.Sum(nil))), []byte(signed)) != 1 {
		return nil, devicekey.ErrBodyHash
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, errSpoolWrite
	}
	ok = true
	return &spoolFile{f: f, name: keepName}, nil
}

// refuseSpoolBusy is the answer when no slot is free: a limit on this one upload, not an overloaded computer, so it is marked and the dashboard does not pause its pollers (#3434).
func refuseSpoolBusy(w http.ResponseWriter) {
	httputil.WriteActionLimitBody(w, 5, map[string]string{"error": "busy"})
}

// relayedStream is the guard's path for a signed body it streams: only the generic hub-write, only a route with a raised body limit, a declared length within that limit, a slot at once; then the signature on the
// header's hash, then the spool, then the handler (reading the file with the route's own limit still applied).
func relayedStream(w http.ResponseWriter, r *http.Request, next http.Handler, v *devicekey.Verifier, via cloud.Via, target string, kind devicekey.Kind, key, hash, certHeader string, on bool,
	pin devicekey.OwnerPinFunc, refuse func(string, error)) {
	limit := bodyLimitFor(r)
	if kind != devicekey.HubWrite || limit <= defaultBodyLimit {
		refuse(key, devicekey.ErrWrongRequest)
		return
	}
	if r.ContentLength < 0 {
		refuse(key, devicekey.ErrBadForm)
		return
	}
	if r.ContentLength > limit {
		refuse(key, devicekey.ErrBodyTooLarge)
		return
	}
	release, ok := spools.acquire(via.LinkID)
	if !ok { // at once, nothing read: a queued upload would hold a Hub connection
		refuseSpoolBusy(w)
		return
	}
	defer release()
	now := time.Now()
	m, err := v.HandleRelayedRequest(r.Context(), devicekey.RelayedRequest{Link: via.LinkID, HubUser: via.HubUser, Method: r.Method, Target: target,
		KID: r.Header.Get(tunnel.DeviceKeyHeader), Sig: r.Header.Get(tunnel.DeviceSigHeader), Ts: r.Header.Get(tunnel.DeviceTsHeader), Nonce: r.Header.Get(tunnel.DeviceNonceHeader),
		Cert: certHeader, Revoke: r.Header.Get(tunnel.DeviceRevokeHeader), StreamHash: hash, RequireTrusted: on}, pin, now)
	if err != nil {
		refuse(key, err)
		return
	}
	sp, err := spoolBody(w, r, r.ContentLength, hash)
	if errors.Is(err, errSpoolWrite) { // a full disk or no spool folder: refused, nothing stored
		slog.Warn("[device] a signed upload could not be spooled", "link", via.LinkID)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInsufficientStorage)
		_, _ = w.Write([]byte(`{"error":"body_too_large"}`))
		return
	}
	if err != nil {
		refuse(key, err)
		return
	}
	defer sp.Close()
	r.Body = http.MaxBytesReader(w, sp, limit)
	next.ServeHTTP(w, r.WithContext(devicekey.WithRelayed(r.Context(), m)))
}
