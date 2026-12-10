package peercred

import (
	"encoding/binary"
	"net/netip"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

var (
	shSrv = netip.MustParseAddrPort("127.0.0.1:8420")
	shA   = netip.MustParseAddrPort("127.0.0.1:50001")
	shB   = netip.MustParseAddrPort("127.0.0.1:50002")
	shC   = netip.MustParseAddrPort("127.0.0.1:50003")
)

// fakeShare is a tableShare over a clock the test moves and a table it names; reads counts the kernel reads.
type fakeShare struct {
	*tableShare
	mu    sync.Mutex
	clock time.Time
	table []byte
	reads atomic.Int32
}

func newFakeShare(table []byte) *fakeShare {
	f := &fakeShare{clock: time.Unix(1000, 0), table: table}
	f.tableShare = &tableShare{
		read: func() ([]byte, error) { f.reads.Add(1); f.mu.Lock(); defer f.mu.Unlock(); return f.table, nil },
		now:  func() time.Time { f.mu.Lock(); defer f.mu.Unlock(); return f.clock },
	}
	return f
}

func (f *fakeShare) advance(d time.Duration) { f.mu.Lock(); f.clock = f.clock.Add(d); f.mu.Unlock() }
func (f *fakeShare) setTable(b []byte)       { f.mu.Lock(); f.table = b; f.mu.Unlock() }
func (f *fakeShare) at() time.Time           { f.mu.Lock(); defer f.mu.Unlock(); return f.clock }

func parseLE(b []byte, c, s netip.AddrPort) (int, error) { return parsePCBList(b, c, s, true) }

func rows(pcbs ...pcb) []byte { return pcbList(binary.LittleEndian, pcbs...) }

// A client row, and the server's own end of the same connection (what a table that shows everyone has).
func conn(client netip.AddrPort, uid uint32) []pcb {
	return []pcb{{vflag: inpIPv4, local: client, remote: shSrv, uid: uid}, {vflag: inpIPv4, local: shSrv, remote: client, uid: uid}}
}

func TestTwoConnectionsAcceptedBeforeASnapshotShareItAndAreEachJudgedByTheirOwnRow(t *testing.T) {
	f := newFakeShare(rows(append(conn(shA, 501), conn(shB, 777)...)...))
	acceptedA, acceptedB := f.at().Add(-time.Millisecond), f.at().Add(-2*time.Millisecond)
	uidA, err := f.ownerFromTable(shA, shSrv, acceptedA, parseLE)
	require.NoError(t, err)
	uidB, err := f.ownerFromTable(shB, shSrv, acceptedB, parseLE)
	require.NoError(t, err)
	assert.Equal(t, 501, uidA)
	assert.Equal(t, 777, uidB, "another user's connection in the same snapshot is judged by its own row, not the first one's")
	assert.EqualValues(t, 1, f.reads.Load(), "the second connection used the first one's read")
}

func TestAConnectionAcceptedAfterTheSnapshotNeverUsesIt(t *testing.T) {
	// A's connection closed and another user's connection took the same client port: the snapshot still holds A's row.
	f := newFakeShare(rows(conn(shA, 501)...))
	_, err := f.ownerFromTable(shA, shSrv, f.at().Add(-time.Millisecond), parseLE)
	require.NoError(t, err)
	f.advance(5 * time.Millisecond)
	f.setTable(rows(conn(shA, 777)...)) // the new owner of that port
	uid, err := f.ownerFromTable(shA, shSrv, f.at().Add(-time.Millisecond), parseLE)
	require.NoError(t, err)
	assert.Equal(t, 777, uid, "the newer connection got the stale row's owner")
	assert.EqualValues(t, 2, f.reads.Load(), "a connection accepted after the snapshot reads the table itself")
}

func TestASnapshotOlderThanTheWindowOrAConnectionWithNoAcceptTimeIsNeverUsed(t *testing.T) {
	f := newFakeShare(rows(conn(shA, 501)...))
	acc := f.at().Add(-time.Millisecond)
	_, _ = f.ownerFromTable(shA, shSrv, acc, parseLE)
	f.advance(tableShareWindow + time.Millisecond)
	_, _ = f.ownerFromTable(shA, shSrv, acc, parseLE)
	assert.EqualValues(t, 2, f.reads.Load(), "a snapshot past the window is read again")
	_, _ = f.ownerFromTable(shA, shSrv, time.Time{}, parseLE)
	assert.EqualValues(t, 3, f.reads.Load(), "no accept time, no sharing")
}

func TestARowThatIsNotInTheSnapshotIsAskedOfTheKernelAgain(t *testing.T) {
	f := newFakeShare(rows(conn(shA, 501)...))
	acc := f.at().Add(-time.Millisecond)
	_, _ = f.ownerFromTable(shA, shSrv, acc, parseLE)
	f.setTable(rows(append(conn(shA, 501), conn(shC, 501)...)...)) // C came in after the first read, with an accept time before it
	uid, err := f.ownerFromTable(shC, shSrv, acc, parseLE)
	require.NoError(t, err)
	assert.Equal(t, 501, uid)
	assert.EqualValues(t, 2, f.reads.Load(), "no row in the snapshot means a fresh read, never a refusal from the snapshot")
}

func TestAHiddenTableIsNotReadAgainForAWhileAndAVisibleOneEndsThat(t *testing.T) {
	hidden := rows(pcb{vflag: inpIPv4, local: shSrv, remote: shA, uid: 501}) // the server's end only: the macOS 27 signed-process case
	f := newFakeShare(hidden)
	for i := 0; i < hiddenStreak; i++ {
		_, err := f.ownerFromTable(shA, shSrv, time.Time{}, parseLE)
		require.ErrorIs(t, err, errHidden)
	}
	n := f.reads.Load()
	uid0, err := f.ownerFromTable(shA, shSrv, time.Time{}, parseLE)
	require.ErrorIs(t, err, errHiddenCached)
	assert.Equal(t, -1, uid0, "errHiddenCached carries no owner: it is never an allow")
	assert.Equal(t, n, f.reads.Load(), "a table hidden three times in a row is not read for a few seconds")
	f.advance(hiddenFor + time.Second)
	f.setTable(rows(conn(shA, 501)...))
	uid, err := f.ownerFromTable(shA, shSrv, time.Time{}, parseLE)
	require.NoError(t, err)
	assert.Equal(t, 501, uid)
	_, err = f.ownerFromTable(shB, shSrv, time.Time{}, parseLE) // not hidden any more: B has no row, and that is a plain miss
	assert.NotErrorIs(t, err, errHiddenCached)
}

func TestTwoHiddenReadsAreNotEnoughToStopReading(t *testing.T) {
	f := newFakeShare(rows(pcb{vflag: inpIPv4, local: shSrv, remote: shA, uid: 501}))
	for i := 0; i < hiddenStreak-1; i++ {
		_, _ = f.ownerFromTable(shA, shSrv, time.Time{}, parseLE)
	}
	f.setTable(rows(conn(shA, 501)...))
	uid, err := f.ownerFromTable(shA, shSrv, time.Time{}, parseLE)
	require.NoError(t, err, "a closed connection's missing row looks hidden once; it must not switch the table off")
	assert.Equal(t, 501, uid)
}

func TestConcurrentOwnerChecksAgree(t *testing.T) { // run under -race
	f := newFakeShare(rows(append(conn(shA, 501), conn(shB, 777)...)...))
	acc := f.at().Add(-time.Millisecond)
	var wg sync.WaitGroup
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			c, want := shA, 501
			if i%2 == 1 {
				c, want = shB, 777
			}
			uid, err := f.ownerFromTable(c, shSrv, acc, parseLE)
			assert.NoError(t, err)
			assert.Equal(t, want, uid)
		}(i)
	}
	wg.Wait()
}

// errHiddenCached is never an allow: the darwin owner check sends it to the libproc check, as it does errHidden, and to nothing else.
func TestACachedHiddenTableGoesToTheLibprocCheckAndIsNeverAnAllow(t *testing.T) {
	src, err := os.ReadFile("peercred_darwin.go")
	require.NoError(t, err)
	want := "if errors.Is(err, errHidden) || errors.Is(err, errHiddenCached) {\n\t\treturn ownedByMyProcess(client, server)\n\t}"
	assert.Contains(t, string(src), want, "ownerIsMe must send errHiddenCached to ownedByMyProcess, the same as errHidden")
	assert.Equal(t, 1, strings.Count(string(src), "errHiddenCached"), "errHiddenCached must not be handled anywhere else in the darwin owner check")
}
