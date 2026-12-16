// Command coral starts the Coral dashboard web server.
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"github.com/subgentic/coral/internal/backendchoice"
	"golang.org/x/term"
	"io"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"syscall"
	"time"

	"github.com/subgentic/coral/internal/auth"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/dbcrypt"
	"github.com/subgentic/coral/internal/executil"
	"github.com/subgentic/coral/internal/license"
	"github.com/subgentic/coral/internal/logexit"
	"github.com/subgentic/coral/internal/loginpath"
	"github.com/subgentic/coral/internal/logrotate"
	"github.com/subgentic/coral/internal/logsafe"
	"github.com/subgentic/coral/internal/mountedcoral"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/secrets"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/shellscript"
	"github.com/subgentic/coral/internal/startup"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/tracking"
	"github.com/subgentic/coral/internal/updatecheck"
	"github.com/subgentic/coral/pkg/tunnel"
)

// coral.log rotates by size (#3628 F5): at coralLogMaxSize it becomes coral.log.1, and
// coralLogKeep older copies are kept (about 120 MB at most). A log from before rotation over
// twice that size keeps only its last coralLogTrim on its first rotation (the operator's choice).
const (
	coralLogMaxSize = logrotate.DefaultMaxSize
	coralLogKeep    = logrotate.DefaultKeep
	coralLogTrim    = logrotate.DefaultTrim
)

// setupCrashLogging logs to <coralDir>/coral.log and copies each line to the
// terminal (stderr) when running interactively. The file comes first and the
// terminal copy never blocks: see logOutput (#3226). Exits go through logexit,
// which flushes the terminal copy first so the last lines are not lost.
func setupCrashLogging(coralDir string) {
	_ = config.EnsureDataDir(coralDir) // this user only (#3637); the log open below reports a failure
	logFile := filepath.Join(coralDir, "coral.log")
	f, err := logrotate.Open(logFile, coralLogMaxSize, coralLogKeep, coralLogTrim)
	if err != nil {
		return
	}
	out, terminal := logOutput(f, os.Stderr)
	log.SetOutput(logsafe.PathWriter(out)) // logOutput redacts secrets; the home folder, user and computer name never reach coral.log or the terminal copy (#6053)
	logexit.SetFlush(terminal.Flush)
	log.SetFlags(log.Ldate | log.Ltime | log.Lmicroseconds)
}

// serverFlags are the server's command-line flags, defined on the standard flag set (flag.Visit and flag.CommandLine see them) as main always did.
type serverFlags struct {
	homeDir            *string
	host               *string
	noAutoLoopback     *bool
	port               *int
	noBrowser          *bool
	noPrompt           *bool
	acceptTerms        *bool
	hubOnly            *bool
	backendFlag        *string
	remoteAccess       *bool
	hubMode            *bool
	cloudURL           *string
	agentPriority      *string
	debugInput         *bool
	cloudMaxMode       *string
	allowHubUpdate     *bool
	bootstrapFile      *string
	proofFile          *string
	cloudConnect       *string
	tlsCert            *string
	strictLocalAuth    *bool
	tlsKey             *string
	selfTest           *bool
	showVersion        *bool
	allowSharedDataDir *bool
	adoptDataDir       *bool
}

// defineServerFlags defines every server flag and returns their values.
func defineServerFlags() *serverFlags {
	sf := &serverFlags{}
	// Parse --home early so config.Load() can use it
	sf.homeDir = flag.String("home", "", "Data directory (default: ~/.coral)")
	sf.adoptDataDir = flag.Bool("adopt-data-dir", false, "Make this data folder's database its own (a new id in the database and the folder) and exit; for a restored or copied database that Coral treats as foreign. Wakes nothing; Coral must be stopped")
	sf.host = flag.String("host", "", "Address to listen on, or a comma list of them (e.g. 127.0.0.1,100.101.102.103). Default: this computer only. A network address (or 0.0.0.0) is used only when remote access is on (Settings > Coral Hub and remote access, or --remote); otherwise Coral listens on 127.0.0.1")
	sf.noAutoLoopback = flag.Bool("no-auto-loopback", config.Truthy(os.Getenv("CORAL_NO_AUTO_LOOPBACK")), "When --host names only network addresses, don't also listen on 127.0.0.1 (also CORAL_NO_AUTO_LOOPBACK=1)")
	sf.port = flag.Int("port", 0, "Port to bind to")
	sf.acceptTerms = flag.Bool("accept-terms", config.Truthy(os.Getenv("CORAL_ACCEPT_TERMS")), "The person installing Coral accepts the Terms of Service (read them with: coral terms); an agent must not set this for you. For a start with no terminal. Also CORAL_ACCEPT_TERMS=1")
	sf.hubOnly = flag.Bool("hub-only", config.Truthy(os.Getenv(auth.HubOnlyEnv)), "Listen on this computer only, ask for a credential here too, and refuse every proxied request: reach this Coral only through Coral Hub. Saved until: coral hub-only off. Also CORAL_HUB_ONLY=1")
	sf.noBrowser = flag.Bool("no-browser", false, "Don't open the browser on startup")
	sf.noPrompt = flag.Bool("no-prompt", false, "Never ask a question at the terminal on startup, even with a console attached: the safe defaults hold and the log says how to change them (for a scheduled task or service that has a console nobody types in)")
	// "" = not given: Settings > Defaults, else the built-in terminal, pty (#3634, #6064).
	sf.backendFlag = flag.String("backend", "", "Terminal backend: pty or tmux (default: Settings > Defaults, else pty: agents stop when you quit Coral)")
	sf.remoteAccess = flag.Bool("remote", false, "Allow remote (non-loopback) connections without requiring the saved setting")
	sf.hubMode = flag.Bool("hub", false, "Run as a multi-server hub: manage and view remote Coral servers (also CORAL_HUB=1)")
	sf.cloudURL = flag.String("cloud-url", "", "Coral Hub origin this server may connect to (also CORAL_CLOUD_URL). Release builds default to https://app.coralhub.dev; \"\" or off disables it. Nothing is sent until you connect")
	sf.agentPriority = flag.String("agent-priority", "", "Priority of agent processes: low (default, nice +10 / below normal so the server stays responsive) or normal. Also CORAL_AGENT_PRIORITY or the Settings choice")
	sf.debugInput = flag.Bool("debug-input", false, "Record every write Coral makes to agent terminals in <data dir>/input-debug.log (debug; may contain secrets). Also CORAL_DEBUG_INPUT=1 or the Settings toggle")
	sf.cloudMaxMode = flag.String("cloud-max-mode", "", "Most Coral Hub may do on this computer: view, interact or launch (also CORAL_CLOUD_MAX_MODE). Sets the same cap as Settings > Coral Hub and remote access, at startup, for a machine nobody sits at (a container); an invalid value stops Coral from starting. Unset leaves the saved setting (view by default). Only whoever starts Coral can set it: the hub and the API cannot")
	sf.allowHubUpdate = flag.Bool("allow-hub-update", false, "Turn on the switch that lets Coral Hub relaunch this Coral to install updates (also CORAL_ALLOW_HUB_UPDATE=1), for a computer nobody sits at. Applied at every start; it only turns the switch on. Settings shows it as on (set at launch)")
	sf.bootstrapFile = flag.String("bootstrap-file", "", "One-time Coral Hub credential file to enroll this server with at startup (owned by you, mode 0600, removed after reading). On Linux /run/coral/bootstrap.d/credential is read without the flag")
	sf.proofFile = flag.String("proof-file", "", "Optional proof file to send with the bootstrap credential (at most 16 KiB of JSON from a provider helper)")
	sf.cloudConnect = flag.String("cloud-connect", "", "Offer to connect to Coral Hub on a server not yet connected (also CORAL_CLOUD_CONNECT): prompt (the dashboard's first-launch screen, and a prompt in the terminal at startup; without a terminal, log the link and code), auto (the screen, and only log them) or off. Unset: prompt when --cloud-url/CORAL_CLOUD_URL is given, otherwise off (the build's default URL alone offers nothing; Coral Hub stays in Settings, on the home screen and in 'coral cloud connect')")
	sf.tlsCert = flag.String("tls-cert", os.Getenv("CORAL_TLS_CERT"), "PEM certificate file: serve HTTPS (and WSS) on the port, and accept only HTTPS from other computers. Needs --tls-key (also CORAL_TLS_CERT)")
	sf.strictLocalAuth = flag.Bool("strict-local-auth", true, "Require a credential for every request from this computer: an agent's session token, the dashboard's sign-in (run 'coral open' to sign in), a command-line signature or the API key ('coral api-key'); refuse an agent acting as someone else. On by default; --strict-local-auth=false turns it off (CORAL_STRICT_LOCAL_AUTH=0 does too, in a dev build only), which lets any program on this computer use Coral without a credential")
	sf.tlsKey = flag.String("tls-key", os.Getenv("CORAL_TLS_KEY"), "PEM private key file for --tls-cert (also CORAL_TLS_KEY)")
	sf.selfTest = flag.Bool("encryption-self-test", false, "Run an isolated encrypted database round-trip and exit")
	sf.showVersion = flag.Bool("version", false, "Print the version and exit (also -v, or coral version)")
	flag.BoolVar(sf.showVersion, "v", false, "Print the version and exit")
	sf.allowSharedDataDir = flag.Bool("allow-shared-data-dir", false, "Run even when the data folder can be read by other accounts and Coral can't make it private (Windows: it is owned by someone else, or is a link). By default Coral makes such a folder private to you, or refuses to start (also CORAL_ALLOW_SHARED_DATA_DIR=1)")
	return sf
}

// parseServerFlags parses the command line (exiting for --help-all, --help and a bad flag, as main always did) and tells config whether a shared data
// folder is allowed.
func parseServerFlags(sf *serverFlags) {
	// A bad flag gets one line and where to look, not every server flag (#235); --help-all prints them all.
	flag.Usage = func() {
		for _, a := range os.Args[1:] {
			if strings.TrimLeft(a, "-") == "stop" {
				fmt.Fprintln(os.Stderr, unknownCommandHints["stop"])
			}
		}
		fmt.Fprintln(os.Stderr, "Run 'coral --help' for the commands and main flags, or 'coral --help-all' for every server flag.")
	}
	if len(os.Args) > 1 && (os.Args[1] == "--help-all" || os.Args[1] == "-help-all") {
		printHelp(os.Stdout)
		fmt.Fprintln(os.Stdout)
		fmt.Fprintln(os.Stdout, "Every server flag:")
		flag.CommandLine.SetOutput(os.Stdout)
		flag.PrintDefaults()
		os.Exit(0)
	}
	// A flag the binary does not have gets coral's own line (and the hint for the word people type, such as --stop), never Go's "flag provided but not defined" with
	// the usage under it; exit 2.
	usage := flag.Usage
	flag.CommandLine.Init(os.Args[0], flag.ContinueOnError)
	flag.CommandLine.SetOutput(io.Discard)
	flag.CommandLine.Usage = func() {}
	if err := flag.CommandLine.Parse(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			usage()
			os.Exit(0)
		}
		os.Exit(flagParseFailure(os.Stderr, err))
	}
	flag.CommandLine.Usage = usage
	config.SetAllowSharedDataDir(*sf.allowSharedDataDir) // before config.Load, which makes the data folder
}

// answeredBeforeStart answers what needs no server: --version, a stray word, a refused backend and the encryption self-test. It exits for the first
// three and returns true after the self-test (main then returns normally, so its deferred flush runs).
func answeredBeforeStart(sf *serverFlags) bool {
	if *sf.showVersion {
		printVersion(os.Stdout)
		os.Exit(0)
	}
	if flag.NArg() > 0 {
		// A stray word is never a server option: "coral --port 1 version" used to start
		// a server and ignore it (#3506).
		fmt.Fprintf(os.Stderr, "coral: unexpected argument %q\n", flag.Arg(0))
		flag.Usage()
		os.Exit(2)
	}
	if msg := backendchoice.FlagProblem(runtime.GOOS, *sf.backendFlag); msg != "" {
		fmt.Fprintf(os.Stderr, "coral: %s\n", msg)
		os.Exit(2)
	}
	if *sf.selfTest {
		if err := runEncryptionSelfTest(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Println("encrypted database self-test passed")
		return true
	}
	return false
}

// loadServerConfig loads the configuration (the data folder is made here, after the instance lock main took) and applies what the command line says over
// it: hub mode, the Coral Hub URL, bootstrap files, the connect-to-Hub mode and its maximum. It builds the secret detector, which must exist before
// anything is logged or served, and starts crash logging. It exits for a refused value, as main always did.
func loadServerConfig(sf *serverFlags) (*config.Config, string) {
	cfg := config.Load(*sf.homeDir)
	// --hub or CORAL_HUB=1 (read by config.Load) force hub mode on; otherwise the saved
	// Settings > Coral Hub and remote access > Run as a hub decides, at startup (#3460).
	cfg.HubMode = *sf.hubMode || cfg.HubMode
	cfg.HubModeForced = cfg.HubMode
	// --cloud-url wins over CORAL_CLOUD_URL and the tier default, and --cloud-url "" turns it off.
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "cloud-url" {
			cfg.CloudURL = config.CloudURLSetting(*sf.cloudURL, true)
			cfg.CloudURLExplicit = cfg.CloudURL != ""
		}
	})
	cfg.BootstrapFile, cfg.ProofFile = *sf.bootstrapFile, *sf.proofFile
	// The secret detector, built once before anything is logged or served (#3808): every coral.log
	// line and every Coral Hub reply goes through it. Without it Coral does not start.
	if err := secrets.Init(); err != nil {
		fmt.Fprintf(os.Stderr, "coral: the secret detector could not be built: %v\n", err)
		os.Exit(1)
	}
	setupCrashLogging(cfg.CoralDir())
	log.Printf("[startup] secret redaction: %s", secrets.RulesVersion)
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "cloud-connect" {
			cfg.CloudConnect = strings.ToLower(strings.TrimSpace(*sf.cloudConnect))
		}
	})
	maxModeGiven := false
	flag.Visit(func(f *flag.Flag) { maxModeGiven = maxModeGiven || f.Name == "cloud-max-mode" })
	maxMode, maxModeErr := resolveCloudMaxMode(maxModeGiven, *sf.cloudMaxMode, cfg.CloudMaxMode)
	if maxModeErr != nil {
		fmt.Fprintln(os.Stderr, maxModeErr)
		os.Exit(2)
	}
	cfg.CloudMaxMode = maxMode
	if *sf.allowHubUpdate {
		cfg.AllowHubUpdate = true // the flag adds to the environment: neither turns the switch off
	}
	cloudMode, err := cloudStartupMode(cfg.EffectiveCloudConnect(), cfg.CloudURL != "", isTerminal(os.Stdin) && isTerminal(os.Stdout) && !*sf.noPrompt)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	return cfg, cloudMode
}

// configureServer is the rest of the startup that needs no running server: the PATH warning, tracking pointed at this data folder, the listen address
// and port from the flags, the relaunch-fixture build, and the Terms check (which exits when they are not accepted).
func configureServer(cfg *config.Config, sf *serverFlags) {
	// Warn if typing "coral" would run a different program. An abandoned PyPI
	// package ships the same six binary names, uses the same ~/.coral directory
	// and the same port, and pip --user installs ahead of us on a default PATH.
	// Silently running the wrong product looks exactly like running this one.
	if w := startup.CheckPATHShadowing(); w != nil {
		log.Printf("[WARNING] 'coral' on your PATH is NOT this program.")
		log.Printf("[WARNING]   typing 'coral' runs: %s", logsafe.Path(w.OnPath))
		log.Printf("[WARNING]   you are running:     %s", logsafe.Path(w.Running))
		log.Printf("[WARNING] Another program of the same name comes earlier on your PATH.")
		log.Printf("[WARNING] Check with: command -v coral")
	}
	// Point tracking at this instance's data directory before anything can read
	// it. The package default is ~/.coral, so a late call here would let the
	// production install's state be read by an instance run with --home.
	tracking.SetEntrypoint("coral")
	tracking.SetCoralDir(cfg.CoralDir())
	tracking.HoldFunnelStep(tracking.EventFunnelAppStarted, tracking.AppStartCLI) // the funnel (#7455): held on disk, sent only after the Terms and with analytics on

	log.Printf("[STARTUP] build tier=%s eula=%v", config.TierName, config.EULARequired())

	if *sf.host != "" {
		cfg.Host = *sf.host
		cfg.HostExplicit = true
	}
	cfg.NoAutoLoopback = *sf.noAutoLoopback
	// A build made with the relaunchfixture tag (#5452) listens on this computer only and connects to no hub unless the test names one; in every other build this does nothing.
	cloudURLGiven := false
	flag.Visit(func(f *flag.Flag) { cloudURLGiven = cloudURLGiven || f.Name == "cloud-url" })
	if err := applyRelaunchFixtureBuild(cfg, *sf.host, sf.remoteAccess, cloudURLGiven); err != nil {
		fmt.Fprintf(os.Stderr, "coral: %v\n", err)
		os.Exit(1)
	}
	portGiven := false
	flag.Visit(func(f *flag.Flag) { portGiven = portGiven || f.Name == "port" })
	if err := config.ApplyPortFlag(cfg, *sf.port, portGiven); err != nil {
		fmt.Fprintf(os.Stderr, "coral: %v\n", err)
		os.Exit(2)
	}

	if err := applyHubOnly(cfg, sf); err != nil {
		fmt.Fprintf(os.Stderr, "coral: %v\n", err)
		os.Exit(2)
	}

	// Check EULA acceptance (terminal prompt on first launch). A machine started with a Coral Hub credential (--bootstrap-file, or the well-known file) has nobody at a
	// terminal: its terms are the Hub's confirmation of this version when the credential is redeemed, and it exits non-zero if that does not happen (#9936).
	if config.EULARequired() && !license.EULAAcceptedLocally() {
		if *sf.acceptTerms {
			if err := license.RecordFlagAcceptance(); err != nil {
				fmt.Fprintf(os.Stderr, "coral: could not record the acceptance of the Terms: %v\n", err)
				os.Exit(1)
			}
			fmt.Printf("Terms of Service version %s accepted with --accept-terms. Read them with: coral terms\n", license.EULAVersion)
		} else if bootstrapOffered(cfg) {
			cfg.TermsViaHub = true
			log.Println("[EULA] not accepted here; a Coral Hub credential is offered: the Hub's confirmation of this terms version when it enrolls this server is the acceptance, and Coral exits if it does not come")
		} else if !license.CheckAndPromptEULA(tracking.ObserveEULADialog(tracking.EULASurfaceConsole, license.TerminalEULADialog)) {
			fmt.Fprintln(os.Stderr, "Terms of Service must be accepted to use Coral.")
			os.Exit(termsDeclinedExit(runtime.GOOS, license.DeclinedForNoTerminal(), showTermsNeeded))
		}
	}
}

// bootstrapOffered reports whether a one-time Coral Hub credential is offered to this start: named with --bootstrap-file, or waiting at the well-known path.
func bootstrapOffered(cfg *config.Config) bool {
	return cfg.BootstrapFile != "" || cloud.WellKnownBootstrapOffered()
}

// announceDashboard prints the dashboard address in the terminal and opens the browser with a sign-in link (or prints the link when there is no
// display), unless --no-browser. The link goes to the terminal only, never to coral.log (#3387).
func announceDashboard(cfg *config.Config, rs *startup.RunningServer, sf *serverFlags) {
	// Print dashboard URL to stdout so it's visible in the terminal
	fmt.Printf("\n  Coral dashboard: http://localhost:%d\n", cfg.Port)
	if cfg.TLS {
		// Other devices use https; this computer keeps plain http (#3355).
		fmt.Printf("  Other devices: https://<this computer>:%d (TLS)\n", cfg.Port)
	}
	fmt.Printf("  Press Ctrl+C to stop\n\n")
	if auth.HubOnly() && !rs.Server.HubLinked() { // nothing can reach a hub-only Coral until it is linked: one next step, and Coral keeps running (#21558)
		fmt.Printf("  Hub-only: not linked to a Hub yet. Next step, run: coral cloud connect\n\n")
	}

	// Open the browser with a sign-in link unless --no-browser, or print the link when
	// there's no display (#3387). Always http://localhost: it works on this computer with
	// TLS on too, without a warning for a self-signed certificate.
	if rs.LoginToken != "" {
		link := fmt.Sprintf("http://localhost:%d/?login_token=%s", cfg.Port, rs.LoginToken)
		// To the terminal only (stderr), never coral.log: the link is a credential and
		// coral.log persists and is shared in bug reports (#3387).
		if *sf.noBrowser || !canOpenBrowser() {
			openStartupDashboard(os.Stderr, link, false)
			if *sf.noBrowser {
				tracking.HoldFunnelStep(tracking.EventFunnelDashboardOpen, tracking.OpenSkippedNoBrowser)
			} else {
				tracking.HoldFunnelStep(tracking.EventFunnelDashboardOpen, tracking.OpenPrintedNoDisplay)
			}
		} else {
			go func() {
				defer safego.Recover("coral/main:272")
				time.Sleep(500 * time.Millisecond)
				openDashboardAtStart(os.Stderr, link) // the funnel step says what happened, opened or printed
			}()
		}
	} else if !*sf.noBrowser {
		tracking.HoldFunnelStep(tracking.EventFunnelDashboardOpen, tracking.OpenBrowser)
		go func() {
			defer safego.Recover("coral/main:278")
			time.Sleep(500 * time.Millisecond)
			executil.OpenBrowser(fmt.Sprintf("http://localhost:%d", cfg.Port))
		}()
	}
}

// startupOptions builds what startup.Start needs from the command line: the instance lock, the backend, the prompts (the remote-access question
// only when someone is at a terminal) and the flags that were really given.
func startupOptions(sf *serverFlags, instance *startup.Instance) startup.Options {
	// Without someone at a terminal (a service, a CI runner, the tray, a shell that started
	// Coral in the background) a prompt would block startup before the server listens. Skip
	// the remote access question then: remote access stays off, nothing is saved, the log
	// says how to turn it on, and the next interactive start still asks (#3271, #4052).
	var remotePrompt func() bool
	if !*sf.noPrompt && canAskAtTerminal(os.Stdin, os.Stdout) {
		tlsOn := strings.TrimSpace(*sf.tlsCert) != "" && strings.TrimSpace(*sf.tlsKey) != ""
		remotePrompt = func() bool { return promptRemoteAccess(os.Stdin, os.Stdout, tlsOn) }
	}
	// Only a --strict-local-auth given on the command line overrides the default (#3936).
	var strictFlag *bool
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "strict-local-auth" {
			strictFlag = sf.strictLocalAuth
		}
	})
	return startup.Options{
		Instance:           instance,
		BackendType:        *sf.backendFlag,
		PasswordPrompt:     promptDatabasePassword,
		UnlockSurface:      "tty",
		RemoteAccess:       *sf.remoteAccess,
		RemoteAccessPrompt: remotePrompt,
		DebugInput:         *sf.debugInput,
		AgentPriority:      *sf.agentPriority,
		TLSCert:            *sf.tlsCert,
		TLSKey:             *sf.tlsKey,
		StrictLocalAuth:    strictFlag,
	}
}

func main() {
	if code, ok := subcommand(os.Args[1:]); ok {
		os.Exit(code)
	}
	// Runs last on a normal return: the terminal gets "[SHUTDOWN] done".
	defer logexit.Flush()

	// Global panic recovery — log the full stack trace before exiting
	defer func() {
		if r := recover(); r != nil {
			log.Printf("[FATAL] panic in main: %v\n%s", r, debug.Stack())
			logexit.Exit(1)
		}
	}()

	// Parse --home early so config.Load() can use it
	sf := defineServerFlags()
	parseServerFlags(sf)
	if answeredBeforeStart(sf) {
		return
	}

	// Only now, with the flags valid and the server really starting: --help, a bad flag
	// and the self-test print nothing of a server's (#3506).
	// A Coral not started from a shell (Finder, a launcher, a login item) has the system's bare PATH: it gets the folders its user's login shell has, behind its own, before the PATH is logged (#15072).
	loginpath.Widen()
	mountedcoral.StripProcessPath() // no agent inherits a Coral that was opened from a disk image (#27089)
	// The PATH is logged here once, with the home folder as "~" (logsafe); no other line carries it.
	log.Printf("[STARTUP] coral server starting%s pid=%d go=%s os=%s arch=%s exe=%q %s",
		config.FlavorNote(), os.Getpid(), runtime.Version(), runtime.GOOS, runtime.GOARCH, logsafe.Path(mustExecutable()), logsafe.PathSummary())

	// The instance lock before anything touches the data folder (#6388): config.Load makes the folder and tightens its modes, the log and the Terms marker are written in it, so a second coral
	// started against a folder another one holds must lose here, with a line on stderr and a non-zero exit, and leave the folder (modes, files, coral.log) exactly as it was.
	instance, lockErr := startup.LockInstance(config.ResolveCoralDir(*sf.homeDir))
	if lockErr != nil {
		fmt.Fprintf(os.Stderr, "coral: %v\n", lockErr)
		os.Exit(1)
	}
	cfg, cloudMode := loadServerConfig(sf)

	configureServer(cfg, sf)
	if *sf.adoptDataDir {
		if err := startup.AdoptDataDirCommand(context.Background(), cfg, startupOptions(sf, instance)); err != nil {
			fmt.Fprintf(os.Stderr, "coral: could not adopt the data folder: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("coral: this data folder now owns its database; the next start wakes and recovers its agents as usual.")
		instance.Release()
		return
	}

	// Ignore SIGHUP — macOS sends it during sleep/wake transitions and when
	// the controlling terminal closes. Without this, the default Go behavior
	// kills the process.
	signal.Ignore(syscall.SIGHUP)

	// Graceful shutdown on SIGINT/SIGTERM. While the Connect to Coral Hub step
	// waits at the terminal, Ctrl-C ends only that step (interruptRouter).
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	interrupts := newInterruptRouter(stop)

	rs, err := startup.Start(ctx, cfg, startupOptions(sf, instance))
	if err != nil {
		tracking.HoldFunnelStep(tracking.EventFunnelStartupFailed, tracking.StartupFailureClass(err)) // its class only, sent at a later good start
		logexit.Fatalf("Failed to start: %v", err)
	}
	defer rs.Close()
	recordRun(cfg.CoralDir(), os.Args)

	// Step scripts a stopped Coral left in the temp folder (Windows; #645): beside startup, never before it, and only a count is logged.
	go func() {
		defer safego.Recover("coral/main:step-scripts")
		if n := shellscript.Sweep(os.TempDir(), time.Hour); n > 0 {
			log.Printf("[shellscript] removed %d leftover step script(s) from the temp folder", n)
		}
	}()

	// Anonymous install/upgrade tracking (non-blocking)
	tracking.TrackInstallAsync()

	// Check for updates on startup (non-blocking; release tiers only)
	if config.Version != "" && config.TierChecksForUpdates {
		go func() {
			defer safego.Recover("coral/main:245")
			time.Sleep(5 * time.Second)
			latest := routes.FetchLatestVersion()
			if updatecheck.Newer(latest, config.Version) {
				log.Printf("[UPDATE] New version available: v%s (you have v%s) — %s", latest, config.Version, updatecheck.ReleasesURL)
			}
		}()
	}

	announceDashboard(cfg, rs, sf)

	// Connect to Coral Hub, when asked for and not connected yet (#3285).
	runCloudStartupStep(ctx, cfg, cloudMode, interrupts, os.Stdin, os.Stdout)

	<-ctx.Done()
	fmt.Println() // newline after ^C
	log.Println("[SHUTDOWN] shutting down...")
	rs.Shutdown(10 * time.Second)
	log.Println("[SHUTDOWN] done")
}

func runEncryptionSelfTest() error {
	if !dbcrypt.FeatureAvailable() {
		return fmt.Errorf("database encryption is not included in this standard build; experimental encryption requires a build with CGO_ENABLED=1 and -tags sqlcipher,fts5")
	}
	dir, err := os.MkdirTemp("", "coral-encryption-self-test-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	key := "self-test-key-material-2026"
	path := filepath.Join(dir, "sessions.db")
	db, err := store.OpenWithKey(context.Background(), path, key)
	if err != nil {
		return fmt.Errorf("open encrypted test database: %w", err)
	}
	if _, err := db.Exec("INSERT INTO user_settings(key,value) VALUES('self_test','ok')"); err != nil {
		db.Close()
		return err
	}
	if err := db.Close(); err != nil {
		return err
	}
	if encrypted, err := dbcrypt.EncryptedFile(path); err != nil || !encrypted {
		return fmt.Errorf("encrypted test database check failed: %v", err)
	}
	reopened, err := store.OpenWithKey(context.Background(), path, key)
	if err != nil {
		return fmt.Errorf("reopen encrypted test database: %w", err)
	}
	var value string
	if err := reopened.Get(&value, "SELECT value FROM user_settings WHERE key='self_test'"); err != nil {
		reopened.Close()
		return err
	}
	reopened.Close()
	if value != "ok" {
		return fmt.Errorf("encrypted test sentinel = %q", value)
	}
	if wrong, err := store.OpenWithKey(context.Background(), path, "wrong-self-test-key"); err == nil {
		wrong.Close()
		return fmt.Errorf("wrong key unexpectedly opened encrypted database")
	}
	boardPath := filepath.Join(dir, "messageboard.db")
	boardStore, err := board.NewStoreWithKey(boardPath, key)
	if err != nil {
		return fmt.Errorf("open encrypted board test database: %w", err)
	}
	if err := boardStore.EncryptionSelfTest(context.Background()); err != nil {
		boardStore.Close()
		return err
	}
	if err := boardStore.Close(); err != nil {
		return err
	}
	if reopenedBoard, err := board.NewStoreWithKey(boardPath, key); err != nil {
		return fmt.Errorf("reopen encrypted board test database: %w", err)
	} else if err := reopenedBoard.Close(); err != nil {
		return err
	}
	if wrongBoard, err := board.NewStoreWithKey(boardPath, "wrong-self-test-key"); err == nil {
		wrongBoard.Close()
		return fmt.Errorf("wrong key unexpectedly opened encrypted board database")
	}
	if encrypted, err := dbcrypt.EncryptedFile(boardPath); err != nil || !encrypted {
		return fmt.Errorf("encrypted board test check failed: %v", err)
	}
	return nil
}

// promptRemoteAccess asks once, on first launch, whether other devices may connect. It
// says plainly that without TLS the connection is unencrypted (#3355).
func promptRemoteAccess(in io.Reader, out io.Writer, tlsOn bool) bool {
	fmt.Fprintln(out)
	fmt.Fprintln(out, "  Remote Access")
	fmt.Fprintln(out, "  ─────────────")
	fmt.Fprintln(out, "  Allow connections from other devices on your network (phones, tablets, etc.)?")
	fmt.Fprintln(out)
	if tlsOn {
		fmt.Fprintln(out, "  They connect over HTTPS (--tls-cert/--tls-key).")
	} else {
		fmt.Fprintln(out, "  Warning: remote access is plain HTTP, NOT encrypted. Your API key, login cookie")
		fmt.Fprintln(out, "  and everything typed into agent terminals cross the network readable by anyone")
		fmt.Fprintln(out, "  on it. For use beyond a network you trust, use Coral Hub (encrypted), a TLS")
		fmt.Fprintln(out, "  reverse proxy, or start Coral with --tls-cert and --tls-key.")
	}
	fmt.Fprintln(out)
	// WSL2 forwards localhost to Windows, and Coral handles that relay: a WSL2 user needs no remote access to use Coral from a
	// Windows browser on the same computer (the WSL2 install walk, task #485).
	fmt.Fprintln(out, "  Note: inside WSL2, a browser on this Windows computer reaches the dashboard at")
	fmt.Fprintln(out, "  http://localhost without this. Turn it on only for other devices.")
	fmt.Fprintln(out)
	fmt.Fprint(out, "  Enable remote access? [y/N]: ")
	scanner := bufio.NewScanner(in)
	if scanner.Scan() {
		answer := strings.TrimSpace(strings.ToLower(scanner.Text()))
		if answer == "y" || answer == "yes" {
			fmt.Fprintln(out, "  Remote access enabled. You can change this later in Settings > Coral Hub and remote access.")
			fmt.Fprintln(out)
			return true
		}
	}
	fmt.Fprintln(out, "  Remote access disabled. You can change this later in Settings > Coral Hub and remote access.")
	fmt.Fprintln(out)
	return false
}

func promptDatabasePassword() (string, error) {
	if !term.IsTerminal(int(syscall.Stdin)) {
		return "", errors.New("the database is password-protected and stdin is not a terminal: start Coral from a terminal to unlock it")
	}
	fmt.Fprint(os.Stderr, "Coral database password: ")
	password, err := term.ReadPassword(int(syscall.Stdin))
	fmt.Fprintln(os.Stderr)
	return string(password), err
}

func mustExecutable() string {
	exe, err := os.Executable()
	if err != nil {
		return "unknown: " + err.Error()
	}
	return exe
}

// isVersionArg reports a request for the version: coral --version, -version, -v or
// version. It is answered before anything else runs: no startup line, no data dir,
// no port (#3506).
func isVersionArg(a string) bool {
	switch a {
	case "--version", "-version", "-v", "version":
		return true
	}
	return false
}

// printVersion prints "coral <version>", or "coral (development build) <stamp>" for a build
// without one.
func printVersion(w io.Writer) {
	v := config.Version
	if v == "" {
		// The stamp /api/health reports ("<next patch>-dev+<commit>[.dirty]"), so a dev build says which commit it is (walk 53, #17169); the leading words stay for what reads them.
		fmt.Fprintln(w, "coral (development build) "+config.ReportedVersion())
		return
	}
	fmt.Fprintln(w, "coral "+v+config.BuildFlavor)
}

// resolveCloudMaxMode is the hub access cap asked for at launch (#3717): the flag when it was
// given (even empty: it then clears an inherited CORAL_CLOUD_MAX_MODE), else the environment's
// (config.Load read it). "" means no change. Anything but view, interact or launch is an error,
// and Coral doesn't start: a cap that was asked for is never silently left lower or made higher.
func resolveCloudMaxMode(flagGiven bool, flagValue, envValue string) (string, error) {
	v := envValue
	if flagGiven {
		v = flagValue
	}
	v = strings.ToLower(strings.TrimSpace(v))
	if v == "" {
		return "", nil
	}
	if _, ok := tunnel.ParseMode(v); !ok {
		return "", fmt.Errorf("--cloud-max-mode / CORAL_CLOUD_MAX_MODE must be view, interact or launch, got %q", v)
	}
	return v, nil
}
