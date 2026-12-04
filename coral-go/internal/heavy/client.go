package heavy

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/safego"
	"io"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// ClientLimits are what the sending side refuses to send: a refusal with the size is better than a silent copy of 2 GB. They sit under the wrapper's own caps.
type ClientLimits struct {
	Files int
	Bytes int64
}

// DefaultClientLimits are the caps of a send.
var DefaultClientLimits = ClientLimits{Files: 20000, Bytes: 256 << 20}

// UntrackedMaxBytes is the largest untracked file a send takes: a video or a build a person left in the folder (a 100 MB .mp4 in the shared checkout ended runs in a broken pipe, #22503) is not the work being tested. A tracked file is sent whatever its size,
// and `git add` makes an untracked one tracked.
const UntrackedMaxBytes = 5 << 20

// FileEntry is one thing to send.
type FileEntry struct {
	Name   string // slash path from the worktree root
	Size   int64
	Exec   bool
	Link   string // for a symlink: its target, as it is in the worktree
	IsLink bool
}

// Skip is one thing left out, and why (said in the output).
type Skip struct{ Name, Why string }

// FileSet is what FileList decided.
type FileSet struct {
	Send    []FileEntry
	Skipped []Skip
	Bytes   int64
}

// codeExt are the extensions of source and text whose names may say "token" or "credentials" without being secrets (internal/background/token_poller.go builds the product).
var codeExt = map[string]bool{".go": true, ".js": true, ".mjs": true, ".cjs": true, ".ts": true, ".tsx": true, ".jsx": true, ".css": true, ".html": true, ".md": true, ".sh": true, ".py": true, ".rs": true, ".c": true, ".h": true, ".sql": true}

// looksSecret is the belt and braces beyond git's own ignore: a name that looks like a key or a credential is not sent even when git does not ignore it. .env*, *.pem, *.key and id_* never; credentials* and *token* unless
// the file is TRACKED source or text by its extension (an untracked credentials.sh or token.md is skipped).
func looksSecret(base string, tracked bool) bool {
	l := strings.ToLower(base)
	switch {
	case strings.HasPrefix(l, ".env"), strings.HasSuffix(l, ".pem"), strings.HasSuffix(l, ".key"), strings.HasPrefix(l, "id_"):
		return true
	case strings.Contains(l, "credentials"), strings.Contains(l, "token"):
		return !(tracked && codeExt[strings.ToLower(filepath.Ext(l))]) // source or text that git TRACKS may say token or credentials; the same name untracked is the forgotten file the rule is for
	}
	return false
}

// FileList is what to send from a worktree: git's own list (tracked files and untracked files that are not ignored, from the root), minus a link that leaves the worktree and minus the names that look like secrets, with the
// caps. It never lists what git ignores, and never .git.
func FileList(root string, lim ClientLimits) (FileSet, error) {
	var fs FileSet
	cmd := gitutil.Command(context.Background(), root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
	out, err := cmd.Output()
	if err != nil {
		return fs, fmt.Errorf("heavy: git ls-files: %w", err)
	}
	tracked := map[string]bool{}
	if tout, err := gitutil.Command(context.Background(), root, "ls-files", "-z", "--cached").Output(); err == nil {
		for _, n := range bytes.Split(tout, []byte{0}) {
			tracked[string(n)] = true
		}
	}
	seen := map[string]bool{}
	var files int
	var total int64
	for _, raw := range bytes.Split(out, []byte{0}) {
		name := string(raw)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		if _, err := cleanName(name); err != nil {
			fs.Skipped = append(fs.Skipped, Skip{name, "a name that cannot be sent"})
			continue
		}
		fi, err := os.Lstat(filepath.Join(root, filepath.FromSlash(name)))
		if err != nil {
			continue // listed but gone (a deleted tracked file)
		}
		switch {
		case fi.Mode()&os.ModeSymlink != 0:
			target, err := os.Readlink(filepath.Join(root, filepath.FromSlash(name)))
			if err != nil || linkTarget(name, target) != nil {
				fs.Skipped = append(fs.Skipped, Skip{name, "a link that leaves the worktree"})
				continue
			}
			fs.Send = append(fs.Send, FileEntry{Name: name, Link: target, IsLink: true})
		case fi.Mode().IsRegular():
			if looksSecret(path.Base(name), tracked[name]) {
				fs.Skipped = append(fs.Skipped, Skip{name, "a name that looks like a secret"})
				continue
			}
			if !tracked[name] && fi.Size() > UntrackedMaxBytes {
				fs.Skipped = append(fs.Skipped, Skip{name, fmt.Sprintf("an untracked file over %d MB (git add it to send it)", UntrackedMaxBytes>>20)})
				continue
			}
			fs.Send = append(fs.Send, FileEntry{Name: name, Size: fi.Size(), Exec: fi.Mode()&0o100 != 0})
			files++
			total += fi.Size()
		default:
			fs.Skipped = append(fs.Skipped, Skip{name, "not a plain file"})
		}
	}
	if files > lim.Files || total > lim.Bytes {
		return fs, fmt.Errorf("%w: %d files, %d bytes (the caps are %d files, %d bytes): run it on the Mac, or send less", ErrTooBig, files, total, lim.Files, lim.Bytes)
	}
	fs.Bytes = total
	sort.Slice(fs.Skipped, func(i, j int) bool { return fs.Skipped[i].Name < fs.Skipped[j].Name })
	return fs, nil
}

// WriteStream writes the header and then the plain tar of the files, as the wrapper reads them. It does not close w: the connection stays open for as long as the command runs (its end ending is how the wrapper learns of a drop).
func WriteStream(w io.Writer, h Header, root string, fs FileSet) error {
	raw, err := json.Marshal(h)
	if err != nil {
		return err
	}
	var n [4]byte
	binary.BigEndian.PutUint32(n[:], uint32(len(raw)))
	if _, err := io.WriteString(w, Magic); err != nil {
		return err
	}
	if _, err := w.Write(append(n[:], raw...)); err != nil {
		return err
	}
	tw := tar.NewWriter(w)
	for _, e := range fs.Send {
		if e.IsLink {
			if err := tw.WriteHeader(&tar.Header{Name: e.Name, Typeflag: tar.TypeSymlink, Linkname: e.Link, Mode: 0o777}); err != nil {
				return err
			}
			continue
		}
		mode := int64(0o644)
		if e.Exec {
			mode = 0o755
		}
		f, err := os.Open(filepath.Join(root, filepath.FromSlash(e.Name)))
		if err != nil {
			return err
		}
		if err := tw.WriteHeader(&tar.Header{Name: e.Name, Typeflag: tar.TypeReg, Mode: mode, Size: e.Size}); err != nil {
			f.Close()
			return err
		}
		_, cerr := io.CopyN(tw, f, e.Size)
		f.Close()
		if errors.Is(cerr, io.EOF) { // the file ended before the size it had when it was listed
			return fmt.Errorf("heavy: %s changed while it was read: %w", e.Name, cerr)
		}
		if cerr != nil { // the write failed: the other end went away, not the file
			return fmt.Errorf("heavy: sending %s: %w", e.Name, cerr)
		}
	}
	return tw.Close()
}

var aliasRe = regexp.MustCompile(`^[a-z][a-z0-9-]{0,39}$`)

// SSHArgs is the whole ssh command line after "ssh": fixed options and the Operator's alias after "--". The alias names a Host block the Operator wrote in their own ssh config (address, user, key, pinned host key); nothing
// about the destination comes from an agent, a resource or the command. No terminal, no agent or X11 forwarding, no port forwards, no environment sent.
func SSHArgs(alias string) ([]string, error) {
	if !aliasRe.MatchString(alias) {
		return nil, fmt.Errorf("heavy: %q is not an ssh alias name (lower case letters, digits and dashes, starting with a letter)", alias)
	}
	return []string{
		"-T", "-a", "-x",
		"-o", "BatchMode=yes",
		"-o", "ControlMaster=no",
		"-o", "ControlPath=none", // a ControlMaster in the Operator's config must not keep the connection alive after the client goes: the drop detection reads stdin ending
		"-o", "StrictHostKeyChecking=yes",
		"-o", "ClearAllForwardings=yes",
		"-o", "ForwardAgent=no",
		"-o", "ForwardX11=no",
		"-o", "PermitLocalCommand=no",
		"-o", "SendEnv=-*",
		"-o", "ServerAliveInterval=15",
		"-o", "ServerAliveCountMax=3",
		"-o", "ConnectTimeout=15",
		"--", alias,
	}, nil
}

var nonSlug = regexp.MustCompile(`[^a-z0-9]+`)

// AliasFor is the ssh Host alias of the remote machine a pool grant names (#14354): "coral-heavy-" and the machine's name as a slug. Nothing in the code names a machine, and nothing an agent or an
// environment variable says changes it: the pool is defined by the Operator or an Orchestrator, and the Host block of that name (its address, user, key and pinned host key) is in the Operator's own ssh
// config. A grant that names no machine has no alias, so no run is sent anywhere. SSHArgs checks the result.
func AliasFor(machine string) (string, error) {
	s := strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(machine), "-"), "-")
	if s == "" {
		return "", fmt.Errorf("heavy: the pool grant names no machine, so there is no ssh alias to send the run to")
	}
	return "coral-heavy-" + s, nil
}

// Slug is an agent's name as a run folder name: lower case letters, digits and dashes.
func Slug(name string) string {
	s := strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if len(s) > 40 {
		s = strings.Trim(s[:40], "-")
	}
	if s == "" {
		return "agent"
	}
	return s
}

// TrailerReader passes a stream through and takes out the wrapper's last line. The line only counts as the wrapper's when nothing follows it: a program that prints one in the middle of its output does not set the exit code.
type TrailerReader struct {
	W       io.Writer
	OnMark  func(mark string) // told each mark the wrapper writes on the way (MarkAccepted, MarkStarted, #23727); the marks are not passed on
	buf     []byte
	pending string // the last trailer-looking line, valid while nothing has come after it
	has     bool
}

// Write implements io.Writer.
func (t *TrailerReader) Write(p []byte) (int, error) {
	t.buf = append(t.buf, p...)
	for {
		i := bytes.IndexByte(t.buf, '\n')
		if i < 0 {
			break
		}
		line := string(t.buf[:i])
		t.buf = t.buf[i+1:]
		if strings.HasPrefix(line, Trailer) {
			if m := strings.TrimPrefix(line, Trailer); m == MarkAccepted || m == MarkStarted {
				if t.OnMark != nil {
					t.OnMark(m)
				}
				continue // not the last line, and not the command's: it changes neither
			}
			t.pending, t.has = strings.TrimPrefix(line, Trailer), true
			continue
		}
		t.has = false // something came after it
		if _, err := io.WriteString(t.W, line+"\n"); err != nil {
			return 0, err
		}
	}
	if len(t.buf) > 0 && !strings.HasPrefix(Trailer, string(t.buf)) && !strings.HasPrefix(string(t.buf), Trailer) {
		t.has = false
	}
	return len(p), nil
}

// Flush passes on what is left without a newline.
func (t *TrailerReader) Flush() {
	if len(t.buf) > 0 && !strings.HasPrefix(string(t.buf), Trailer) {
		t.has = false
		_, _ = t.W.Write(t.buf)
	}
	t.buf = nil
}

// Trailer is the wrapper's last line ("exit 3", "killed: time cap", "refused: ..."), or "" when the stream did not end with one: ssh itself failed or the connection dropped.
func (t *TrailerReader) Trailer() string {
	if t.has {
		return t.pending
	}
	return ""
}

// Conn is a way to the wrapper: ssh, or in tests a pipe into the wrapper itself.
type Conn struct {
	Stdin          io.WriteCloser
	Stdout, Stderr io.Reader
	Wait           func() error
}

// Transport starts a Conn.
type Transport func(ctx context.Context) (Conn, error)

// SSHTransport runs ssh with the fixed arguments to the Operator's alias.
func SSHTransport(alias string) (Transport, error) {
	args, err := SSHArgs(alias)
	if err != nil {
		return nil, err
	}
	return func(ctx context.Context) (Conn, error) {
		cmd := exec.CommandContext(ctx, "ssh", args...)
		in, err := cmd.StdinPipe()
		if err != nil {
			return Conn{}, err
		}
		out, err := cmd.StdoutPipe()
		if err != nil {
			return Conn{}, err
		}
		er, err := cmd.StderrPipe()
		if err != nil {
			return Conn{}, err
		}
		if err := cmd.Start(); err != nil {
			return Conn{}, err
		}
		return Conn{Stdin: in, Stdout: out, Stderr: er, Wait: cmd.Wait}, nil
	}, nil
}

// Exit codes the client returns besides the command's own.
const ExitConnection = 255 // ssh, not the command: the connection failed or ended before the command said how it ended

// RunOptions is one remote run.
type RunOptions struct {
	Worktree   string // the repository's top folder
	Subdir     string // where under it the command runs ("" or a clean relative path)
	Command    string // a shell command line
	Agent      string // the agent's name, slugged for the run folder
	MaxSeconds int
	Env        map[string]string
	Limits     ClientLimits
	Out, Err   io.Writer
	Transport  Transport
	// StartWithin stops a run that makes no progress for this long before its command starts (#23727): no file bytes taken, no word from the wrapper, no output. 0 never stops one. A wrapper that says
	// MarkAccepted is held to MarkStarted too; an older one, which says neither, is watched only while the files are sent, so a command that runs quietly is never taken for a stall.
	StartWithin time.Duration
	// Outcome, when not nil, says how the run ended in the terms of #24198: whether the command started, and whether the box failed before it could (SetupFault, a one-line reason). A command that started
	// never has a SetupFault: it is not tried again anywhere (Security's MUST 8).
	Outcome *Outcome
	// Prelude is the box's setup line from its resource (the Operator's text, #24199); "" for none.
	Prelude string
	OnStage func(stage string) // told as the run moves on: StageSending, StageStarting, StageRunning (from the run's own goroutines)
	// noNodeDir leaves node_dir out of the header: set by Run for its second try when an older wrapper (strict about the header's fields) refused the first (#24350).
	noNodeDir bool
}

// Outcome is what Run says of how a run ended besides its exit code.
type Outcome struct {
	Started    bool   // the command was running on the box
	SetupFault string // the box failed before the command started: the reason; "" when it did not
	Refusal    string // the wrapper's own reason when it refused the run ("refused: ..."); "" otherwise
	// MayHaveRun: the wrapper said accepted or started, or the connection carried output besides the refusal line, so the command may have run and its last stderr line may be its own words (a forged
	// "refused:" line): such a refusal is never trusted to retry on (Security's MUST on #24350).
	MayHaveRun bool
}

// The stages a run goes through before its command's output (OnStage, #23727).
const (
	StageSending  = "sending the files"
	StageStarting = "waiting for the command to start"
	StageRunning  = "running"
)

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// Run sends the worktree, runs the command on the other machine, streams its output and returns its exit code (ExitConnection when ssh failed; ExitRefused or ExitKilled with the wrapper's reason said).
func Run(ctx context.Context, o RunOptions) (int, error) {
	// The wrapper reads its header strictly (an unknown field is refused: a deliberate guard), so a client newer than the wrapper on the box would be refused for a field the box does not know. The fields
	// that only speed a run up (node_dir, the node_modules cache key) are then left out and the run is sent once more; a refusal before the command could start is safe to send again (#24350).
	out := o.Outcome
	if out == nil {
		o.Outcome = &Outcome{}
	}
	code, err := runOnce(ctx, o)
	if err == nil && code == ExitRefused && !o.Outcome.MayHaveRun && o.Prelude == "" && unknownHeaderField(o.Outcome.Refusal, "node_dir") {
		fmt.Fprintf(o.Err, "[heavy] the wrapper on that machine is older than this client and does not know node_dir: running without its node_modules cache (update its coral-heavy-run to use the cache)\n")
		o.noNodeDir = true
		o.Outcome.Refusal, o.Outcome.Started, o.Outcome.MayHaveRun = "", false, false
		code, err = runOnce(ctx, o)
	}
	if out == nil {
		o.Outcome = nil
	}
	return code, err
}

// unknownHeaderField is whether (the header is read before anything runs, so this refusal never means a command started; Outcome.Started cannot say so, it is true once all files are sent) a wrapper's refusal says it does not know the header field name (the strict decoder's own words: json: unknown field "name").
func unknownHeaderField(refusal, name string) bool {
	return strings.Contains(refusal, "unknown field \""+name+"\"")
}

func runOnce(ctx context.Context, o RunOptions) (int, error) {
	if o.Limits.Files == 0 {
		o.Limits = DefaultClientLimits
	}
	fs, err := FileList(o.Worktree, o.Limits)
	if err != nil {
		return 0, err
	}
	for _, s := range fs.Skipped {
		fmt.Fprintf(o.Err, "[heavy] left out %s: %s\n", s.Name, s.Why)
	}
	var rb [16]byte
	if _, err := rand.Read(rb[:]); err != nil {
		return 0, err
	}
	command := o.Command
	if o.Subdir != "" && o.Subdir != "." {
		clean := path.Clean(filepath.ToSlash(o.Subdir))
		if strings.HasPrefix(clean, "/") || clean == ".." || strings.HasPrefix(clean, "../") {
			return 0, fmt.Errorf("heavy: the folder %q is not inside the worktree", o.Subdir)
		}
		command = "cd " + shellQuote(clean) + " && " + command
	}
	nodeDir := ""
	for _, c := range nodeCandidates(o.Subdir, o.Command) {
		if o.noNodeDir {
			break
		} // the folder whose lockfile keys the box's node_modules cache: the one the command runs in, or the dashboard's tests
		if c == "." || c == "" || strings.HasPrefix(c, "..") || strings.HasPrefix(c, "/") {
			continue
		}
		if _, err := os.Stat(filepath.Join(o.Worktree, filepath.FromSlash(c), "package-lock.json")); err == nil {
			nodeDir = c
			break
		}
	}
	h := Header{Prelude: o.Prelude, NodeDir: nodeDir, Agent: Slug(o.Agent), Run: hex.EncodeToString(rb[:]), Command: command, MaxSeconds: o.MaxSeconds, Files: len(fs.Send) + 16, Bytes: fs.Bytes + 1<<20, Env: o.Env}
	runCtx, cancel := context.WithCancel(ctx) // a stall ends the connection (ssh is killed with it) and so the run
	defer cancel()
	w := newStartWatch(o.StartWithin, o.OnStage, fs.Bytes)
	conn, err := o.Transport(runCtx)
	if err != nil {
		if o.Outcome != nil {
			o.Outcome.SetupFault = "the connection could not be started: " + oneLine(err.Error())
		}
		return ExitConnection, fmt.Errorf("heavy: starting the connection: %w", err)
	}
	var wg sync.WaitGroup
	var sendErr error
	wg.Add(3)
	go func() { // the archive; the connection then stays open for as long as the command runs
		defer safego.Recover("heavy/send")
		defer wg.Done()
		sendErr = WriteStream(progressWriter{conn.Stdin, w.sent}, h, o.Worktree, fs)
		if sendErr == nil { // a send cut short (the watch or the context ended the connection) is not "files sent"
			w.sendDone()
		}
	}()
	go func() {
		defer safego.Recover("heavy/stdout")
		defer wg.Done()
		_, _ = io.Copy(progressWriter{o.Out, w.output}, conn.Stdout)
	}()
	tr := &TrailerReader{W: progressWriter{o.Err, w.progress}, OnMark: w.mark} // stderr is progress, not a start: before the command it can be ssh's own words (a banner, a warning)
	go func() {
		defer safego.Recover("heavy/stderr")
		defer wg.Done()
		_, _ = io.Copy(tr, conn.Stderr)
		tr.Flush()
	}()
	// the output ends when the wrapper (and so ssh) ends
	outDone := make(chan struct{})
	go func() { defer safego.Recover("heavy/outdone"); wg.Wait(); close(outDone) }()
	var waitErr error
	waitDone := make(chan struct{})
	go func() { defer safego.Recover("heavy/wait"); waitErr = conn.Wait(); close(waitDone) }()
	go func() { defer safego.Recover("heavy/startwatch"); w.watch(runCtx, waitDone, cancel) }()
	<-waitDone
	_ = conn.Stdin.Close()
	<-outDone
	// A failure is the BOX's (a run that may be tried once on another box) only when the command cannot be running (Security's MUST 8, task #24198): the wrapper itself said setup-failed, or the connection
	// failed before the wrapper accepted the header (it never read one) with the files not all sent. After the wrapper accepted and before it said started the command MAY already run, so that is never a fault.
	notStarted := !w.running.Load() && !w.accept.Load() && !w.sentAll.Load()
	if o.Outcome != nil {
		o.Outcome.Started = !notStarted
		o.Outcome.MayHaveRun = w.accept.Load() || w.running.Load() || w.errN.Load() > 0
	}
	fault := func(reason string) {
		if o.Outcome != nil && notStarted {
			o.Outcome.SetupFault = oneLine(reason)
		}
	}
	if why := w.stalled(); why != "" {
		fmt.Fprintf(o.Err, "[heavy] the command never started on the other machine, so the run was stopped: %s\n", why)
		fault("the run stalled before its command started: " + why) // only while the files were still being sent: after the wrapper accepted, the command may run
		return ExitStalled, nil
	}
	tail := tr.Trailer()
	switch {
	case strings.HasPrefix(tail, "exit "):
		var code int
		if _, err := fmt.Sscanf(tail, "exit %d", &code); err == nil {
			return code, nil
		}
	case strings.HasPrefix(tail, "killed: "):
		fmt.Fprintf(o.Err, "[heavy] the other machine stopped the command: %s\n", strings.TrimPrefix(tail, "killed: "))
		return ExitKilled, nil
	case strings.HasPrefix(tail, "setup-failed: "):
		reason := strings.TrimPrefix(tail, "setup-failed: ")
		if o.Outcome != nil {
			o.Outcome.SetupFault = oneLine(reason) // a box fault the wrapper itself marked, before the command started
			o.Outcome.Started = false
		}
		return ExitSetupFailed, nil
	case strings.HasPrefix(tail, "refused: "):
		fmt.Fprintf(o.Err, "[heavy] the other machine refused to run it: %s\n", strings.TrimPrefix(tail, "refused: "))
		if o.Outcome != nil {
			o.Outcome.Refusal = strings.TrimPrefix(tail, "refused: ")
		}
		return ExitRefused, nil
	}
	why := "the connection ended before the command said how it ended"
	if waitErr != nil {
		why += " (ssh: " + waitErr.Error() + ")"
	}
	if sendErr != nil && !errors.Is(sendErr, io.ErrClosedPipe) {
		why += " (sending: " + sendErr.Error() + ")"
		if errors.Is(sendErr, syscall.EPIPE) || strings.Contains(sendErr.Error(), "broken pipe") {
			why += "; the other machine hung up while the files were sent: its login may not be running Coral's wrapper (check the Host block's command), not a file that changed"
		}
	}
	fmt.Fprintf(o.Err, "[heavy] connection problem, not the command's exit code: %s\n", why)
	fault(why)
	return ExitConnection, nil
}

// progressWriter passes writes on and tells how many bytes went (the start watch's progress).
type progressWriter struct {
	w    io.Writer
	tell func(n int)
}

func (p progressWriter) Write(b []byte) (int, error) {
	n, err := p.w.Write(b)
	if n > 0 {
		p.tell(n)
	}
	return n, err
}

// startWatch is how far a run got before its command started, and the stall it ends (#23727).
type startWatch struct {
	within  time.Duration
	onStage func(string)
	total   int64
	last    atomic.Int64 // unix nanos of the last progress
	sentN   atomic.Int64
	sentAll atomic.Bool
	accept  atomic.Bool  // the wrapper said MarkAccepted: it will say MarkStarted
	errN    atomic.Int64 // stderr bytes that are not the wrapper's own marks and trailer
	running atomic.Bool  // MarkStarted, or output from the command
	why     atomic.Value
	stage   atomic.Value
	now     func() time.Time
}

func newStartWatch(within time.Duration, onStage func(string), total int64) *startWatch {
	w := &startWatch{within: within, onStage: onStage, total: total, now: time.Now}
	w.touch()
	w.setStage(StageSending)
	return w
}

func (w *startWatch) touch() { w.last.Store(w.now().UnixNano()) }

func (w *startWatch) setStage(s string) {
	if prev, _ := w.stage.Swap(s).(string); prev != s && w.onStage != nil {
		w.onStage(s)
	}
}

func (w *startWatch) sent(n int) { w.sentN.Add(int64(n)); w.touch() }

func (w *startWatch) progress(n int) { w.errN.Add(int64(n)); w.touch() }

func (w *startWatch) sendDone() {
	w.sentAll.Store(true)
	w.touch()
	if !w.running.Load() && w.stalled() == "" {
		w.setStage(StageStarting)
	}
}

func (w *startWatch) output(int) {
	w.touch()
	if !w.running.Swap(true) {
		w.setStage(StageRunning)
	}
}

func (w *startWatch) mark(m string) {
	w.touch()
	switch m {
	case MarkAccepted:
		w.accept.Store(true)
	case MarkStarted:
		if !w.running.Swap(true) {
			w.setStage(StageRunning)
		}
	}
}

func (w *startWatch) stalled() string { s, _ := w.why.Load().(string); return s }

// check says why the run is stalled at t, or "" while it moves (or is past the watch: running, or an older wrapper's files all sent).
func (w *startWatch) check(t time.Time) string {
	if w.within <= 0 || w.running.Load() {
		return ""
	}
	sentAll, accepted := w.sentAll.Load(), w.accept.Load()
	if sentAll && !accepted {
		return "" // an older wrapper says nothing until the end: a quiet command is not a stall
	}
	if idle := t.Sub(time.Unix(0, w.last.Load())); idle < w.within {
		return ""
	}
	mb := func(n int64) string { return fmt.Sprintf("%.1f MB", float64(n)/(1<<20)) }
	sent := w.sentN.Load()
	head := fmt.Sprintf("no progress for %s", w.within.Round(time.Second))
	switch {
	case !accepted && sent == 0:
		return head + " while connecting: nothing was taken, so ssh or the login on the other machine hung before Coral's wrapper read the run"
	case !accepted:
		return head + fmt.Sprintf(" while sending the files (%s of about %s taken) and the other machine never said it read the run: its login may not be Coral's wrapper, or the link stalled", mb(sent), mb(w.total))
	case !sentAll:
		return head + fmt.Sprintf(" while sending the files: the other machine read the run but stopped taking the files after %s of about %s (unpacking stalled: a full disk or a slow file system)", mb(sent), mb(w.total))
	default:
		return head + " after the files were sent: the other machine read them but did not start the command (it may be clearing old runs, or out of disk)"
	}
}

// watch ends the connection when check says the run stalled, until the connection ends.
func (w *startWatch) watch(ctx context.Context, done <-chan struct{}, cancel func()) {
	if w.within <= 0 {
		return
	}
	every := w.within / 12
	if every > 5*time.Second {
		every = 5 * time.Second
	}
	if every < 10*time.Millisecond {
		every = 10 * time.Millisecond
	}
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-done:
			return
		case <-ctx.Done():
			return
		case <-tick.C:
			if why := w.check(w.now()); why != "" {
				w.why.Store(why)
				cancel()
				return
			}
			if w.running.Load() {
				return
			}
		}
	}
}

// oneLine is a reason as one short plain line: no line breaks or control characters, at most 200 bytes.
func oneLine(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	if len(s) > 200 {
		s = strings.ToValidUTF8(s[:200], "")
	}
	return s
}

// nodeCandidates are the folders whose lockfile could key the box's node_modules cache: none unless the command itself uses node (a Go-only run must not wait on, or fail because of, an npm install it never reads);
// then the folder the command runs in, or the dashboard's tests.
func nodeCandidates(subdir, command string) []string {
	if !usesNode(command) {
		return nil
	}
	return []string{path.Clean(filepath.ToSlash(subdir)), "tests/frontend"}
}

var nodeWords = regexp.MustCompile(`(^|[\s;&|('"])(node|npm|npx|yarn|pnpm|mocha|vitest|jest)([\s;&|)]|$)|run_cdp_suites|test:cloud|\.mjs\b`)

// usesNode says whether a command line runs node or an npm script.
func usesNode(command string) bool { return nodeWords.MatchString(command) }
