package config

import (
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/logsafe"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/subgentic/coral/internal/secfile"
)

// EnsureDataDir creates Coral's data folder if it doesn't exist, readable by this user only:
// 0700 on Unix; on Windows, where a mode does nothing, a protected DACL that grants the
// current user and SYSTEM and nobody else, inherited by everything Coral writes in it
// (#3637, Security's SHOULD on #3631). An existing folder is left as it is; DataDirBroadReaders
// reports one that others can read.
//
// On Windows an EXISTING folder that other accounts can read (a CORAL_DATA_DIR such as D:\coral inherits Users:(RX) from the
// drive root, which exposes the databases, the API key and the tokens) is tightened when this user owns it: it gets that same
// protected owner-only list and its existing files and folders are re-protected (links and junctions are never followed). One
// this user does not own, or whose list cannot be changed, stops Coral from starting (ErrSharedDataDir) unless
// --allow-shared-data-dir (CORAL_ALLOW_SHARED_DATA_DIR=1) says to run on it anyway.
func EnsureDataDir(dir string) error {
	if dir == "" {
		return errors.New("no data folder")
	}
	fi, err := os.Lstat(dir)
	existed := err == nil
	if err != nil && untrustedMountRefusal(err) {
		return behindJunction(dir, err)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if !existed {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
		return protectDataDir(dir)
	}
	// An existing folder is not made again: MkdirAll follows a link, and on a Windows that refuses to traverse a junction (untrusted mount point) it came back as a raw mkdir
	// error instead of the refusal below. Only a file in the folder's place is an error here.
	if !fi.IsDir() && fi.Mode()&(os.ModeSymlink|os.ModeIrregular) == 0 {
		return fmt.Errorf("the data folder %s is not a folder", dir)
	}
	notice, err := secureExistingDataDir(dir)
	if err != nil {
		if AllowSharedDataDir() {
			log.Printf("[security] %v (continuing: --allow-shared-data-dir)", err)
			setDataDirNotice(fmt.Sprintf("Coral is running on a data folder other accounts can read, as --allow-shared-data-dir says: %v", err))
			return nil
		}
		return err
	}
	if notice != "" {
		log.Printf("[security] %s", notice)
		setDataDirNotice(notice)
		SetDataDirMadePrivate(dir, true)
		// The marker outlives this process: until a start has renewed what is in the folder, each start renews it. The folder is private
		// now, so the marker is too.
		if err := writeRenewPending(dir); err != nil {
			log.Printf("[security] could not write %s: %v", logsafe.Path(RenewPendingFile), err)
		}
	}
	return nil
}

// RenewPendingFile marks a data folder that Coral made private until a start has renewed what is in it (the API key, the agents'
// tokens, the stored remote servers' marks). It is removed only when that has all been done (ClearDataDirRenewal).
const RenewPendingFile = ".renew-pending"

// writeRenewPending creates dir's RenewPendingFile as a new private file: whatever is at that name first (a link, a junction or an older
// marker) is removed, never followed, and the file is opened without following a link and only if it does not exist.
func writeRenewPending(dir string) error {
	path := filepath.Join(dir, RenewPendingFile)
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	f, err := secfile.OpenNoFollow(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.WriteString("Coral made this folder private; the next start renews the secrets in it.\n"); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// DataDirMadePrivate reports whether this start made the data folder dir private, or an earlier start did and did not finish renewing
// what is in it (RenewPendingFile). Such a start renews the secrets Coral can renew (the API key, the agents' session tokens) and the
// notice lists the ones a person may want to renew. It is kept per folder: a process that opens another data folder (a test does, for
// each server) is not told about one it did not open.
func DataDirMadePrivate(dir string) bool {
	madePrivateMu.Lock()
	set := madePrivate[madePrivateKey(dir)]
	madePrivateMu.Unlock()
	if set {
		return true
	}
	fi, err := os.Lstat(filepath.Join(dir, RenewPendingFile))
	return err == nil && fi.Mode().IsRegular()
}

// ClearDataDirRenewal ends DataDirMadePrivate for dir: its flag and its RenewPendingFile. Called once everything in the folder that Coral
// can renew has been renewed.
func ClearDataDirRenewal(dir string) error {
	SetDataDirMadePrivate(dir, false)
	if err := os.Remove(filepath.Join(dir, RenewPendingFile)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func madePrivateKey(dir string) string {
	k := filepath.Clean(dir)
	if runtime.GOOS == "windows" {
		k = strings.ToLower(k)
	}
	return k
}

// SetDataDirMadePrivate sets what DataDirMadePrivate reports for dir. EnsureDataDir sets it; the tests of the start that follows (internal/server,
// internal/startup) set it too, for a folder of their own.
func SetDataDirMadePrivate(dir string, v bool) {
	madePrivateMu.Lock()
	defer madePrivateMu.Unlock()
	if v {
		madePrivate[madePrivateKey(dir)] = true
	} else {
		delete(madePrivate, madePrivateKey(dir))
	}
}

// DataDirNotice is what Coral said it did to the data folder at this start, or "".
func DataDirNotice() string { return getDataDirNotice() }

// SetDataDirNotice replaces that notice: the server adds what it renewed and what the person may want to do.
func SetDataDirNotice(s string) { setDataDirNotice(s) }

// ErrDataDirBehindJunction is the error of a data folder whose path goes through a junction that Windows refuses to traverse (Windows 11 build 26300 and later, for a junction a
// non-administrator made): the folder can be neither checked nor used. The text says what to do; the system's own error stays in the chain.
var ErrDataDirBehindJunction = errors.New("the data folder is behind a junction Windows will not open")

type dataDirJunctionRefusal struct {
	text  string
	cause error
}

func (e dataDirJunctionRefusal) Error() string        { return e.text }
func (e dataDirJunctionRefusal) Is(target error) bool { return target == ErrDataDirBehindJunction }
func (e dataDirJunctionRefusal) Unwrap() error        { return e.cause }

func behindJunction(dir string, cause error) error {
	return dataDirJunctionRefusal{fmt.Sprintf("Coral cannot use its data folder %s: its path goes through a junction that Windows will not open (untrusted mount point). "+
		"Set CORAL_DATA_DIR to a folder whose path has no junction in it, or use the real folder the junction points to.", dir), cause}
}

// ErrSharedDataDir is the error of an existing data folder that other accounts can read and that Coral could not make private.
var ErrSharedDataDir = errors.New("the data folder can be read by other accounts")

var (
	allowSharedDataDir atomic.Bool
	madePrivateMu      sync.Mutex
	madePrivate        = map[string]bool{}
	dataDirNoticeMu    sync.Mutex
	dataDirNotice      string
)

// SetAllowSharedDataDir is --allow-shared-data-dir: run on a data folder other accounts can read even when it can't be made private.
func SetAllowSharedDataDir(allow bool) { allowSharedDataDir.Store(allow) }

// AllowSharedDataDir reports --allow-shared-data-dir or CORAL_ALLOW_SHARED_DATA_DIR.
func AllowSharedDataDir() bool {
	return allowSharedDataDir.Load() || Truthy(os.Getenv("CORAL_ALLOW_SHARED_DATA_DIR"))
}

func setDataDirNotice(s string) {
	dataDirNoticeMu.Lock()
	dataDirNotice = s
	dataDirNoticeMu.Unlock()
}

func getDataDirNotice() string {
	dataDirNoticeMu.Lock()
	defer dataDirNoticeMu.Unlock()
	return dataDirNotice
}

// DataDirWarning is the warning for a data folder other people on this computer can read, or ""
// when there is none to give (Windows only: on Unix the server's permission pass tightens the
// mode instead).
func DataDirWarning(dir string) string {
	groups, err := DataDirBroadReaders(dir)
	if err != nil {
		return fmt.Sprintf("couldn't read the data folder's access list (%s): %v", dir, err)
	}
	if len(groups) == 0 {
		// Nothing to warn about now; say what Coral did about it at startup, if it did something.
		return getDataDirNotice()
	}
	return fmt.Sprintf("Coral's data folder %s can be read by %s. It holds the API key, the command-line token and the databases. Move the folder (CORAL_DATA_DIR) to one only you can read, or remove those groups from its permissions (Properties > Security).",
		dir, strings.Join(groups, ", "))
}

// coralDataNames are what Coral keeps in its data folder besides its databases (*.db): a folder with any of them is a Coral data folder.
var coralDataNames = map[string]bool{
	"api-key": true, "cli-token": true, "session_tokens": true, "artifacts": true, "uploads": true, "logs": true, "tmp": true,
	"agent_knowledge": true, "workflows": true, "themes": true, "pi-sessions": true, "updates": true,
	// What a folder holds before any database exists: the MSI makes it with only the EULA marker, and the first start writes the lock, the pid
	// and the logs before the first database is created (#5698 review: the folder the installer makes must count as Coral's).
	".eula-accepted": true, "coral-server.lock": true, "tray.pid": true, "coral.log": true, "tray.log": true, "app.log": true, "input-debug.log": true,
}

// looksLikeCoralDataDir says whether an existing folder is Coral's own: it is empty, or it holds a database (*.db) or one of
// coralDataNames. A folder that is none of those (a CORAL_DATA_DIR pointed at a project or a drive) is someone else's data, and Coral does
// not rewrite the permissions of every file in it (#5698 review of #96). other names one entry that is not Coral's, for the message.
func looksLikeCoralDataDir(dir string) (ok bool, other string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false, ""
	}
	if len(entries) == 0 {
		return true, ""
	}
	for _, e := range entries {
		n := strings.ToLower(e.Name())
		if coralDataNames[n] || strings.HasSuffix(n, ".db") || strings.HasSuffix(n, ".db-wal") || strings.HasSuffix(n, ".db-shm") {
			return true, ""
		}
		other = e.Name()
	}
	return false, other
}

// freshStartNames are what a data folder holds before Coral has stored anything in it: the installer's EULA marker, and what the first
// start writes before it creates the databases (the lock, the pid, the logs). None of them is a secret or a conversation.
var freshStartNames = map[string]bool{
	".eula-accepted": true, "coral-server.lock": true, "tray.pid": true, "coral.log": true, "tray.log": true, "app.log": true, "input-debug.log": true,
}

// heldNoData says whether the existing folder dir has never held Coral's data: it is empty, or holds only freshStartNames, each a regular file. There is then
// no API key, token, database or conversation in it for another account to have read, so making it private needs no notice and nothing
// to renew. Anything else, or a folder that cannot be read, is data (the answer that keeps the warning).
func heldNoData(dir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	for _, e := range entries {
		// Each allowed name must be a plain file: a folder (a coral.log with files inside), a link or a junction there is something else.
		if !freshStartNames[strings.ToLower(e.Name())] || !e.Type().IsRegular() {
			return false
		}
	}
	return true
}
