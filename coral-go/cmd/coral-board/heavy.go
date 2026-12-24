package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/subgentic/coral/internal/clihelp"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/heavy"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/shellscript"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

const heavyUsageText = `Usage: coral-board heavy run [--pool heavy] [--timeout 90m] [--min-mem MB] -- <command...>

Runs a heavy command on whichever machine the pool gives you (this one or a remote machine of the pool); you never name the machine.
It claims the pool (waiting in line if it is busy), runs the command there, streams its output, returns its exit
code and gives the slot back. On this machine the command runs here. On a remote machine your worktree (git's file list, minus
secret-looking names and links that leave it) is sent and the command runs in a fresh private folder there with a
small allowlisted environment; the folder is deleted afterwards. One argument is a shell line; several are quoted.
A command that holds one of the resource's refuse pieces (set with coral-board resource define <name> --refuse <text>) is for the machine it was typed on: it is refused on a remote machine; claim a resource of this machine and run it yourself.
A resource that does not say where it runs (here or remote) is refused: the Operator or an Orchestrator defines it with coral-board resource define <name> ... --here or --remote.`

var heavyWord = regexp.MustCompile(`^[A-Za-z0-9_./:=@%+,-]+$`)

// heavyCommand is the shell line to run: one argument is a shell line as it is; several are joined, each quoted when it needs it.
func heavyCommand(args []string) string {
	if len(args) == 1 {
		return args[0]
	}
	parts := make([]string, len(args))
	for i, a := range args {
		if heavyWord.MatchString(a) {
			parts[i] = a
		} else {
			parts[i] = "'" + strings.ReplaceAll(a, "'", `'\''`) + "'"
		}
	}
	return strings.Join(parts, " ")
}

// heavyRunCommand is heavyCommand for a queued run: a go test in it without its own -timeout gets goTestTimeout, and one line says so.
func heavyRunCommand(args []string) string {
	command, added := resources.WithGoTestTimeout(heavyCommand(args))
	if added {
		fmt.Fprintln(os.Stderr, "coral-board: your go test had no -timeout: added -timeout "+resources.GoTestTimeout+" (the Makefile's; go test stops a package at 10 minutes otherwise). Give your own -timeout to change it.")
	}
	return command
}

func cmdHeavy() {
	args := os.Args[2:]
	if len(args) == 0 || args[0] != "run" {
		fmt.Fprintln(os.Stderr, heavyUsageText)
		exitFn(1)
		return
	}
	if why := heavyUnsupportedHere(); why != "" {
		fmt.Fprintln(os.Stderr, "[heavy] "+why)
		exitFn(1)
		return
	}
	fs := flag.NewFlagSet("heavy-run", flag.ContinueOnError)
	pool := fs.String("pool", "heavy", "the pool to claim")
	timeout := fs.Duration("timeout", 90*time.Minute, "stop the command after this long (at most 2h)")
	minMem := fs.Int("min-mem", 0, "take only a box with at least this much free memory, in MB (on top of the pool's own floor)")
	clihelp.ParseFlags(fs, args[1:], func() string { return heavyUsageText })
	rest := fs.Args()
	if len(rest) == 0 {
		fmt.Fprintln(os.Stderr, heavyUsageText)
		exitFn(1)
		return
	}
	command := heavyRunCommand(rest)
	go func() { // step scripts a stopped run left in the temp folder (Windows; #645): beside the run, never before it
		defer safego.Recover("coral-board/heavy:step-scripts")
		shellscript.Sweep(os.TempDir(), time.Hour)
	}()
	me := resolveSubscriberID()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()

	pattern := matchedRunPattern(*pool, command)
	runID := newRunID()               // this heavy run's own (#25008): another run of the same agent can share the entry, and this run's end gives back only its own share
	logPath, stopLog := "", func() {} // the run's log (task #26109), started once the pool has granted a box
	release := func() {
		_, _, _ = resourceCall("POST", "/"+*pool+"/release", map[string]any{"subscriber_id": me, "run_id": runID, "log": logPath})
	}
	var res struct {
		Granted bool   `json:"granted"`
		Place   int    `json:"place"`
		Steer   string `json:"steer"` // a wait while another box is free (task #28362)
		Entry   struct {
			Member     string                       `json:"member"`
			Machine    string                       `json:"machine"`
			Host       string                       `json:"host"`
			Label      string                       `json:"label"`
			Refuse     []string                     `json:"refuse"`
			Where      string                       `json:"where"`
			LeaseUntil string                       `json:"lease_until"`
			Handouts   []resourcequeue.HandoutValue `json:"handouts"`
		} `json:"entry"`
	}
	last := -1
	steered := "" // the steer last printed: told again only when it changes
	attempt := 0
retry:
	for {
		data, status, err := resourceCall("POST", "/"+*pool+"/claim", map[string]any{"subscriber_id": me, "note": "heavy run", "pattern": pattern, "parent_pid": os.Getppid(), "run_id": runID, "run_pid": os.Getpid(), "wait_pid": os.Getpid(), "min_mem_mb": *minMem}) // wait_pid: a wait that is killed is skipped at once (task #29235)
		if err != nil || (status != http.StatusOK && status != http.StatusAccepted) {
			resourceFail("Could not claim "+*pool, err, status, data)
			return
		}
		res.Granted, res.Place, res.Steer = false, 0, ""
		_ = json.Unmarshal(data, &res)
		if res.Granted {
			break
		}
		if res.Steer != "" && res.Steer != steered { // another box is free while this one has a line: the agent is told, once (task #28362)
			fmt.Println("[heavy] " + plainText(res.Steer))
			steered = res.Steer
		}
		if res.Place != last {
			fmt.Printf("[heavy] %s is busy: you are number %d in line.\n", *pool, res.Place)
			last = res.Place
		}
		select {
		case <-ctx.Done():
			release() // leave the line
			exitFn(130)
			return
		case <-time.After(resourcePoll):
		}
	}
	// Where the slot is, from the claim's own answer; a plain slot resource (not a pool member) says no machine there on an older server, so the resource is asked what machine it is (#14262)
	machine := res.Entry.Machine
	if machine == "" && res.Entry.Member == "" {
		var rv struct {
			Machine string   `json:"machine"`
			Host    string   `json:"host"`
			Label   string   `json:"label"`
			Refuse  []string `json:"refuse"`
			Where   string   `json:"where"` // here or remote, from the same definition (#14354)
		}
		if data, status, err := resourceCall("GET", "/"+*pool, nil); err == nil && status == http.StatusOK && json.Unmarshal(data, &rv) == nil {
			machine = rv.Machine
			res.Entry.Host, res.Entry.Label, res.Entry.Refuse = rv.Host, rv.Label, rv.Refuse
			if res.Entry.Where == "" {
				res.Entry.Where = rv.Where // the claim's answer said nothing of where: the resource's own definition does
			}
		}
	}
	where := machine
	if where == "" {
		where = res.Entry.Member
	}
	dest := where // the host a remote run is reached by: the resource's host, else its machine (or member)
	if res.Entry.Host != "" {
		dest = res.Entry.Host
	}
	shown := where // what people read for it: the label, else the machine
	if res.Entry.Label != "" {
		shown = res.Entry.Label
	}
	// Where the run happens is what the granted resource's definition says (#14354), never a name in this code: remote goes through the Operator's ssh alias for the machine, here runs in this folder, and a resource
	// that says neither is refused, so a run is never silently done on the wrong machine (epoch-go once ran on the Mac). #14262 kept: a run is never done on this Mac under a claim for another machine either
	// (a run for the mini printed "running on " with no destination and ran here), so a destination that is not known runs nothing, with its own message.
	if res.Entry.Where != resourcequeue.WhereHere && res.Entry.Where != resourcequeue.WhereRemote {
		release()
		if strings.TrimSpace(where) == "" {
			fmt.Printf("[heavy] %s: could not tell which machine this slot is on, so nothing was run (a heavy run never falls back to this Mac). Define the resource with a machine and where it runs (coral-board resource define %s ... --machine <name> --here or --remote) or ask the Orchestrator.\n", plainText(*pool), plainText(*pool))
			exitFn(1)
		} else {
			fmt.Printf("[heavy] the pool gave you %s, but its resource does not say where it runs, so nothing was run. Ask the Operator or an Orchestrator to define it: coral-board resource define <name> ... --here (runs on this machine) or --remote (runs on another one).\n", plainText(where))
			exitFn(2)
		}
		return
	}
	remote := res.Entry.Where == resourcequeue.WhereRemote
	if piece, refused := refusedBy(res.Entry.Refuse, command); remote && refused {
		release()
		fmt.Printf("[heavy] the pool gave you %s, and this command is for the machine it was typed on (it holds %q, which this resource refuses to send away): claim a resource of this machine and run it yourself.\n", plainText(shown), plainText(piece))
		exitFn(2)
		return
	}
	how := "on this Mac"
	if remote {
		how = "over ssh"
	}
	box := res.Entry.Member
	if box == "" {
		box = *pool
	}
	if logPath == "" {
		logPath, stopLog = startRunLog(runID)
		defer func() { stopLog() }()
	}
	printRanOn(box, me)
	if logPath != "" {
		fmt.Println("[coral] the full output of this run is kept in " + logPath)
	}
	fmt.Printf("[heavy] %s: running on %s (%s)\n", *pool, plainText(shown), how)
	// the slot is a lease: a run longer than it renews it while it runs (or the next agent is given the machine under it), and a run that has lost the slot is stopped
	runCtx, cancelRun := context.WithCancel(ctx)
	defer cancelRun()
	lost := make(chan struct{})
	var lease time.Duration
	if t, err := time.Parse(time.RFC3339Nano, res.Entry.LeaseUntil); err == nil {
		lease = time.Until(t)
	}
	go func() {
		defer safego.Recover("heavy/renew")
		tick := time.NewTicker(heavyRenewEvery(lease))
		defer tick.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-tick.C:
				if _, status, err := resourceCall("POST", "/"+*pool+"/renew", map[string]any{"subscriber_id": me}); err == nil && renewMeansLost(status) {
					close(lost) // not ours any more: kicked, or the lease ran out
					cancelRun()
					return
				}
			}
		}
	}()
	var code int
	var outcome heavy.Outcome
	if remote {
		code = heavyRunRemoteOutcome(runCtx, handoutExports(resourcequeue.HandoutEnv(res.Entry.Handouts))+command, runLimit(command, *timeout), dest, 0, nil, &outcome, boxOf(res.Entry.Member, *pool))
		if outcome.SetupFault != "" && res.Entry.Member != "" && attempt == 0 && ctx.Err() == nil {
			// The box failed before the command could start (Security's MUST 8: a command that started is never tried again). Close the box for 15 minutes, give the slot back, and ask the pool once more;
			// the pool never gives the closed box, and if no other box can take it the claim waits in the pool's line, never on a heavier queue or this Mac.
			cancelRun()
			fmt.Printf("[coral] CORAL-SETUP-FAILED on %s: %s. That box is closed to new runs for %d minutes; trying the pool once more.\n", plainText(res.Entry.Member), plainText(outcome.SetupFault), int(resourcequeue.MaxUnhealthy/time.Minute))
			_, _, _ = resourceCall("POST", "/"+*pool+"/unhealthy", map[string]any{"subscriber_id": me})
			release()
			attempt++
			last = -1
			goto retry
		}
		if outcome.SetupFault != "" && res.Entry.Member != "" { // the second box failed too: close it as well, and say so; no third try
			fmt.Printf("[coral] CORAL-SETUP-FAILED on %s: %s. Not tried again: the command did not start on two boxes.\n", plainText(res.Entry.Member), plainText(outcome.SetupFault))
			_, _, _ = resourceCall("POST", "/"+*pool+"/unhealthy", map[string]any{"subscriber_id": me})
		}
	} else {
		code = heavyRunLocalWithPrelude(runCtx, preludeOf(boxOf(res.Entry.Member, *pool)), command, resourcequeue.HandoutEnv(res.Entry.Handouts), runLimit(command, *timeout))
	}
	wasLost := false
	select {
	case <-lost:
		wasLost = true
		fmt.Printf("[heavy] this run lost its slot of %s (kicked, or its lease ran out): it was stopped so it does not run beside the next agent's\n", *pool)
	default:
	}
	code = heavyFinalCode(code, wasLost)
	release()
	fmt.Printf("[heavy] %s given back (exit %d)\n", *pool, code)
	stopLog()
	if code != 0 {
		exitFn(code)
	}
}

// heavyFinalCode is the exit code of a run: the command's own, except that a run which lost its slot never reports success (it ran, or ended, without the machine being its own).
func heavyFinalCode(code int, lostSlot bool) int {
	if lostSlot && code == 0 {
		return 1
	}
	return code
}

// heavyTestTransport lets a test put a stub where ssh would be (a package variable no agent can set); nil in use.
var heavyTestTransport heavy.Transport

// heavyRenewFloor is the shortest renew interval; a test shortens it.
var heavyRenewFloor = 5 * time.Second

// heavyRenewEvery is how often a run renews its slot: a third of the lease it was given, within 5 seconds and 5 minutes (60 seconds when the lease is not known).
func heavyRenewEvery(lease time.Duration) time.Duration {
	if lease <= 0 {
		return 60 * time.Second
	}
	d := lease / 3
	if d < heavyRenewFloor {
		d = heavyRenewFloor
	}
	if d > 5*time.Minute {
		d = 5 * time.Minute
	}
	return d
}

// heavyRunLocal runs the command here, in this folder, with this environment: the pool gave this machine.
// At limit its whole process group is killed (never another process) and it returns runLimitExit (#25459).
// heavyRunLocalWithPrelude is heavyRunLocal behind the box's prelude: a run on this computer starts with the same setup line a remote run does (#27918, #27937; the script is heavy.PreludeScript). Without a prelude it is
// heavyRunLocal. A run that ends without the command having started (the prelude set its own EXIT trap and left) is a failed prelude, never a pass.
func heavyRunLocalWithPrelude(ctx context.Context, prelude, command string, env map[string]string, limit time.Duration) int {
	if prelude == "" {
		return heavyRunLocal(ctx, command, env, limit)
	}
	mark := ""
	if runtime.GOOS != "windows" { // the marker file is a POSIX path in the shell's hands; Windows keeps the trap alone
		if dir, err := os.MkdirTemp("", "coral-prelude-"); err == nil {
			defer os.RemoveAll(dir)
			mark = filepath.Join(dir, "started")
			withMark := map[string]string{heavy.MarkEnv: mark}
			for k, v := range env {
				withMark[k] = v
			}
			env = withMark
		}
	}
	code := heavyRunLocal(ctx, heavy.PreludeScript(prelude, command), env, limit)
	if mark != "" && code != heavy.ExitSetupFailed {
		if _, err := os.Stat(mark); err != nil && ctx.Err() == nil {
			fmt.Fprintln(os.Stderr, "[heavy] the box's prelude failed: it left before the command could start (it set its own EXIT trap?): the command was not started and the slot is given back")
			return heavy.ExitSetupFailed
		}
	}
	return code
}

func heavyRunLocal(ctx context.Context, command string, env map[string]string, limit time.Duration) int {
	runCtx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	c, done, _, err := shellscript.Command(runCtx, heavyShell(), command) // Windows: as a script file, so Git's sh runs the command as given (#640)
	if err != nil {
		fmt.Fprintln(os.Stderr, "[heavy] could not run the command: "+err.Error())
		return 1
	}
	defer done()
	if len(env) > 0 {
		c.Env = handoutEnviron(env) // the handouts of the slot (task #24837), over this environment
	}
	afterStart, closeJob := heavyOwnGroup(c)
	defer closeJob() // its own process group, killed whole when the run is stopped: the shell dying alone would leave the command running
	c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
	c.WaitDelay = 10 * time.Second // after the kill, Wait returns even if something outside the group holds the output open
	err = c.Start()
	if err == nil {
		if aerr := afterStart(); aerr != nil { // not in its job: it must not run loose
			_ = c.Process.Kill()
			_ = c.Wait()
			fmt.Fprintln(os.Stderr, "[heavy] could not contain the command: "+aerr.Error())
			return 1
		}
		err = c.Wait()
	}
	if runCtx.Err() == context.DeadlineExceeded && ctx.Err() == nil {
		fmt.Printf("[coral] the run passed its limit of %s: its process group was killed and its slot is given back (exit %d)\n", limit, runLimitExit)
		return runLimitExit
	}
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			return ee.ExitCode()
		}
		fmt.Fprintln(os.Stderr, "[heavy] could not run the command: "+err.Error())
		return 1
	}
	return 0
}

// heavyRunRemote sends this worktree to the machine the pool grant names (where) and runs the command there (internal/heavy), streaming its output and returning its exit code. The ssh alias is heavy.AliasFor(where).
func heavyRunRemote(ctx context.Context, command string, timeout time.Duration, where string) int {
	return heavyRunRemoteWatched(ctx, command, timeout, where, 0, nil)
}

// heavyRunRemoteWatched is heavyRunRemote that stops a run making no progress for startWithin before its command starts, and tells onStage how far it got (#23727; 0 and nil: as heavyRunRemote).
func heavyRunRemoteWatched(ctx context.Context, command string, timeout time.Duration, where string, startWithin time.Duration, onStage func(string)) int {
	return heavyRunRemoteOutcome(ctx, command, timeout, where, startWithin, onStage, nil, "")
}

// heavyRunRemoteOutcome is heavyRunRemoteWatched that also says how the run ended (task #24198): whether its command started, and the box's fault when it failed before that.
func heavyRunRemoteOutcome(ctx context.Context, command string, timeout time.Duration, where string, startWithin time.Duration, onStage func(string), outcome *heavy.Outcome, member string) int {
	cwd, err := os.Getwd()
	if err != nil {
		fmt.Fprintln(os.Stderr, "[heavy] "+err.Error())
		return 1
	}
	topOut, err := gitutil.Command(ctx, "", "rev-parse", "--show-toplevel").Output()
	if err != nil {
		fmt.Fprintln(os.Stderr, "[heavy] a remote machine runs a copy of a git worktree: run this from inside one (or claim a resource of this machine)")
		return 1
	}
	top := strings.TrimSpace(string(topOut))
	if real, err := filepath.EvalSymlinks(cwd); err == nil {
		cwd = real
	}
	if real, err := filepath.EvalSymlinks(top); err == nil {
		top = real
	}
	sub, err := filepath.Rel(top, cwd)
	if err != nil || strings.HasPrefix(sub, "..") {
		sub = ""
	}
	env := map[string]string{}
	for _, n := range heavy.EnvAllowed {
		if v := os.Getenv(n); v != "" {
			env[n] = v
		}
	}
	tr, ok := heavyTransportOverride()
	if heavyTestTransport != nil {
		tr, ok = heavyTestTransport, true
	}
	if !ok {
		var alias string
		if alias, err = heavy.AliasFor(where); err == nil {
			tr, err = heavy.SSHTransport(alias)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "[heavy] "+err.Error())
			return 1
		}
	}
	secs := int(timeout.Seconds())
	if secs < 1 || secs > heavy.DefaultSeconds {
		secs = heavy.DefaultSeconds
	}
	code, err := heavy.Run(ctx, heavy.RunOptions{Worktree: top, Subdir: filepath.ToSlash(sub), Command: command, Agent: resolveSubscriberID(), MaxSeconds: secs, Env: env,
		Out: os.Stdout, Err: os.Stderr, Transport: tr, StartWithin: startWithin, OnStage: onStage, Outcome: outcome, Prelude: preludeOf(member)})
	if err != nil {
		fmt.Fprintln(os.Stderr, "[heavy] "+err.Error())
		return 1
	}
	return code
}

// boxOf is the machine a hold is on, for its prelude: the pool's member, or (a direct claim of a named remote resource, which has no member) the resource itself.
func boxOf(member, resource string) string {
	if member != "" {
		return member
	}
	return resource
}

// preludeOf is the setup line the Operator wrote for a pool's box (task #24199), read from its resource: "" when the run is on no named box or the line cannot be read (the run goes without it).
func preludeOf(member string) string {
	if member == "" {
		return ""
	}
	data, status, err := resourceCall("POST", "/"+url.PathEscape(member)+"/prelude", map[string]string{"subscriber_id": resolveSubscriberID()})
	if err != nil || status != http.StatusOK {
		return ""
	}
	var v struct {
		Prelude string `json:"prelude"`
	}
	if json.Unmarshal(data, &v) != nil {
		return ""
	}
	return v.Prelude
}

// refusedBy is the first of a resource's refuse pieces that command holds, or "", false (design-14170 area 6: what a command may not be sent away with is the resource's own configuration).
func refusedBy(refuse []string, command string) (string, bool) {
	return resourcequeue.Resource{Refuse: refuse}.RefusedBy(command)
}
