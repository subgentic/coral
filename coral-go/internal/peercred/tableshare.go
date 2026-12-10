package peercred

import (
	"errors"
	"fmt"
	"net/netip"
	"sync"
	"time"
)

// One read of the kernel's socket table, shared by the connections that can use it (task #25562). Every new loopback connection (each coral-board, coral-agent and hook call is one) makes the
// server read the whole table (270 KB on a Mac, 0.5 ms of kernel time and 570 KB of garbage); with twenty agents that was 4 to 11% of a core. This is the check that keeps other users of the computer
// out, so what may be shared is narrow:
//   - A connection may use a snapshot only if the snapshot was taken AFTER the server accepted that connection. A row for the connection's addresses in such a snapshot is the connection's own:
//     two live connections never have the same pair of addresses, and the connection was live when the snapshot began. A snapshot from before the accept could hold an older connection with the
//     same addresses (a client port reused), and is never used for a newer one. A connection with no known accept time (the zero time) never uses a snapshot.
//   - The answer is the row's own for those addresses, so two connections from different users that use one snapshot are each judged by their own row.
//   - Only a row found is answered from a snapshot. No row, a table the OS hides, an unknown layout or any error is answered by a fresh read, as before.
//   - A snapshot is used for at most tableShareWindow after it was taken.
const tableShareWindow = 20 * time.Millisecond

// hiddenFor is how long a table found hidden (hiddenStreak times in a row) is not read again: the macOS 27 signed-process case (#12529), where the pcblist never shows the client's socket and the
// answer comes from libproc. A table that shows the client resets the streak at once.
const (
	hiddenStreak = 3
	hiddenFor    = 10 * time.Second
)

type tableShare struct {
	mu     sync.Mutex
	taken  time.Time // when the read that made b began
	b      []byte
	hidden int       // consecutive reads that found the table hidden
	until  time.Time // the table is not read before this while hidden >= hiddenStreak

	read func() ([]byte, error) // the kernel's table (a test seam)
	now  func() time.Time       // a test seam
}

// ownerFromTable returns the uid of the connection client -> server from a table shared with the connections that can use it. parse is parsePCBList's shape. fresh says the table was read for
// this call (not shared); a caller that gets a refusal from a shared snapshot has already been answered by a fresh read here.
func (s *tableShare) ownerFromTable(client, server netip.AddrPort, accepted time.Time, parse func(b []byte, client, server netip.AddrPort) (int, error)) (uid int, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if s.hidden >= hiddenStreak && now.Before(s.until) {
		return -1, errHiddenCached // the caller goes to libproc, as it does for a hidden table
	}
	if !accepted.IsZero() && s.b != nil && !s.taken.Before(accepted) && now.Sub(s.taken) < tableShareWindow {
		if uid, err := parse(s.b, client, server); err == nil {
			return uid, nil
		}
		// anything but a row found: ask the kernel again
	}
	began := s.now()
	b, err := s.read()
	if err != nil {
		s.b = nil
		return -1, err
	}
	s.b, s.taken = b, began
	uid, err = parse(b, client, server)
	if errors.Is(err, errHidden) {
		s.hidden++
		s.until = s.now().Add(hiddenFor)
	} else {
		s.hidden = 0
	}
	return uid, err
}

// errHiddenCached is errHidden without a read: the table was hidden hiddenStreak times in a row, a moment ago.
// It is never an allow: ownerFromTable returns uid -1 with it, and the caller (ownerIsMe on darwin) treats it exactly as errHidden,
// sending the connection to the libproc check of this user's own processes, which is what decides. Nothing may map it to "same user".
var errHiddenCached = fmt.Errorf("%w: the table was hidden from this process on the last reads", ErrLayout)
