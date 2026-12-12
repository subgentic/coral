package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/cliauth"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/executil"
	"github.com/subgentic/coral/internal/hooks"
	"github.com/subgentic/coral/internal/loginlink"
	"github.com/subgentic/coral/internal/tracking"
)

// canOpenBrowser reports whether this machine can show a browser: false on a Linux
// box with no display (SSH, a container, a service).
func canOpenBrowser() bool {
	if runtime.GOOS == "linux" {
		return os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != ""
	}
	return true
}

// openLogin opens a sign-in link in the browser and says whether the opener started (a test seam).
var openLogin = executil.TryOpenLogin

// openDashboard opens the dashboard sign-in link in a browser, or prints it when there
// is none to open (#3387). A display is no proof of a browser: WSLg sets DISPLAY on a
// distro with no xdg-open, so when the opener did not start the link is printed too.
// It reports whether a browser was opened (false: the link was printed).
func openDashboard(out io.Writer, link string, browse bool) (opened bool) {
	if browse && canOpenBrowser() && openLogin(link) {
		return true
	}
	fmt.Fprintf(out, "  Open the dashboard (sign-in link, single use, 10 minutes):\n  %s\n\n", link)
	if inAgentTerminal() {
		fmt.Fprintln(out, "  Warning: this looks like an agent's terminal (or a tmux pane an agent can read). Anything shown here can read this link and sign in as you: run 'coral open' in your own terminal instead.")
		fmt.Fprintln(out)
	}
	return false
}

// startupIsTerminal says whether the server's startup output (stderr) is a terminal: a seam for tests. Under systemd, a container or the tray it is a journal or a log file that outlives the
// start and is attached to bug reports, so a credential must not be printed there (#21549).
var startupIsTerminal = func() bool { return isTerminal(os.Stderr) }

// printStartupLink is the startup's "open the dashboard" line. The sign-in link carries a one-time login token, so it is printed only to a terminal; anywhere else the line says how to get one.
func printStartupLink(out io.Writer, link string) {
	if startupIsTerminal() {
		fmt.Fprintf(out, "  Open the dashboard (sign-in link, single use, 10 minutes):\n  %s\n\n", link)
		if inAgentTerminal() {
			fmt.Fprintln(out, "  Warning: this looks like an agent's terminal (or a tmux pane an agent can read). Anything shown here can read this link and sign in as you: run 'coral open' in your own terminal instead.")
			fmt.Fprintln(out)
		}
		return
	}
	fmt.Fprintln(out, "  To sign in to the dashboard, run 'coral open' on this computer (it makes a fresh sign-in link), or use the dashboard password if one is set. The startup sign-in link is not printed here: this output is not a terminal, and a log would keep it.")
	fmt.Fprintln(out)
}

// openStartupDashboard is openDashboard for the server's own startup: the same, except that the link is printed only to a terminal (printStartupLink).
func openStartupDashboard(out io.Writer, link string, browse bool) (opened bool) {
	if browse && canOpenBrowser() && openLogin(link) {
		return true
	}
	printStartupLink(out, link)
	return false
}

// holdFunnelStep records a first-start funnel step (a test seam).
var holdFunnelStep = tracking.HoldFunnelStep

// openDashboardAtStart opens the sign-in link at startup and records what happened: "opened" only when a browser was asked to open it,
// "printed_no_display" when the link was printed instead (no opener started, as under WSLg with no xdg-open).
func openDashboardAtStart(out io.Writer, link string) {
	if openStartupDashboard(out, link, true) {
		holdFunnelStep(tracking.EventFunnelDashboardOpen, tracking.OpenBrowser)
	} else {
		holdFunnelStep(tracking.EventFunnelDashboardOpen, tracking.OpenPrintedNoDisplay)
	}
}

// inAgentTerminal: a Coral agent session's variables, or tmux (where an agent's pane can be read
// back), are set (#3970, Security's #3967 finding 4).
func inAgentTerminal() bool {
	return cliauth.InsideAgentSession() || os.Getenv("TMUX") != ""
}

// runOpen is `coral open`: a fresh dashboard sign-in link from the running Coral on
// this computer (#3387), opened in the browser, or printed with --print or without a
// display. It asks Coral through the same handshake as `coral cloud`.
func runOpen(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("open", flag.ContinueOnError)
	fs.SetOutput(stderr)
	printOnly := fs.Bool("print", false, "print the link instead of opening a browser")
	base := fs.String("url", hooks.CoralBase(), "the running Coral server, on this computer")
	home := fs.String("home", "", "Coral's data folder, if the server was started with --home")
	port := fs.Int("port", 0, "the port of the running Coral on this computer (default: the one the data folder's server recorded)")
	page := fs.String("path", "/", "the dashboard page to open, e.g. /chats or /team/<board>")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 {
		fmt.Fprintln(stderr, "usage: coral open [--print] [--path /page] [--url "+defaultCoralURL()+"] [--port N] [--home DIR]")
		return 2
	}
	if fs.Lookup("port").Value.String() != "0" && (*port < 1 || *port > 65535) {
		fmt.Fprintln(stderr, "coral open: --port must be 1 to 65535")
		return 2
	}
	if !loginlink.ValidPage(*page) {
		fmt.Fprintln(stderr, "coral open: --path must be a page of the dashboard, like /chats or /team/<board>")
		return 2
	}
	dir, code := "", 0
	if *base, dir, code = openServer(fs, *base, *home, *port, stderr); code != 0 {
		return code
	}
	c, code := newCloudClient(*base, *home, "open", stderr)
	if c == nil {
		return code
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	var reply struct {
		Path string `json:"path"`
	}
	if code := c.call(ctx, http.MethodPost, "/api/system/login-token", map[string]any{}, nil, 10*time.Second, &reply); code >= 0 {
		return code
	}
	fmt.Fprintf(stdout, "  Coral at %s (data folder %s)\n", c.server, dir)
	openDashboard(stdout, loginlink.OnPage(c.server+reply.Path, *page), !*printOnly)
	return 0
}

// explicitDataDir says whether this run was told which data folder to use (--home, CORAL_DATA_DIR or CORAL_DIR) and it is not the default one: a person
// or an agent running a second Coral. Its link must come from that Coral, never from the one on the default port.
func explicitDataDir(home string) bool {
	if home == "" && os.Getenv("CORAL_DATA_DIR") == "" && os.Getenv("CORAL_DIR") == "" {
		return false
	}
	def, err := os.UserHomeDir()
	return err != nil || config.ResolveCoralDir(home) != filepath.Join(def, ".coral")
}

// openServer finds the Coral `coral open` signs in to, and the data folder it runs with (task #25965). --port, then --url, then CORAL_URL, CORAL_HOST and
// CORAL_PORT name a server; otherwise it is the one the data folder recorded. When the run names a data folder other than the default, it never falls back to the
// default port: with no server running for that folder it refuses, and a named server that is not the folder's own is refused. code is 0 on success, else the exit code (already reported).
func openServer(fs *flag.FlagSet, base, home string, port int, stderr io.Writer) (server, dir string, code int) {
	dir = config.ResolveCoralDir(home)
	explicit := explicitDataDir(home)
	given := false
	fs.Visit(func(f *flag.Flag) { given = given || f.Name == "url" || f.Name == "port" })
	_, fromEnv := config.EnvServer()
	named := given || fromEnv
	if port > 0 {
		base = "http://localhost:" + strconv.Itoa(port)
	}
	pid, addr, _ := config.RecordedInstance(dir)
	live := addr != "" && pid > 0 && config.ProcessAlive(pid)
	switch {
	case named && explicit && live && !sameServer(addr, base):
		fmt.Fprintf(stderr, "coral open: the Coral for the data folder %s is on %s, not %s. Run it without --url, --port and CORAL_URL, or with --port %s.\n", dir, addr, base, portOf(addr))
		return "", dir, 2
	case named && explicit && !live && fromEnv && !given:
		fmt.Fprintf(stderr, "coral open: no Coral is running for the data folder %s, and CORAL_URL, CORAL_HOST or CORAL_PORT names %s (which may be another Coral). Start the one for this folder, or pass --port or --url to say so.\n", dir, base)
		return "", dir, exitCannotReach
	case named:
		return base, dir, 0
	}
	addr, err := config.ResolveRecorded(dir)
	if err != nil {
		fmt.Fprintf(stderr, "coral open: %v\n", err)
		return "", dir, 1
	}
	if addr == "" {
		if explicit {
			fmt.Fprintf(stderr, "coral open: no Coral is running for the data folder %s (nothing recorded there). Start Coral with that folder, or pass --port or --url to name the one you mean. The Coral on the default port is not used.\n", dir)
			return "", dir, exitCannotReach
		}
		addr = base
	}
	return addr, dir, 0
}

// sameServer: two loopback addresses name the same server (localhost and 127.0.0.1 alike, same port).
func sameServer(a, b string) bool { return portOf(a) != "" && portOf(a) == portOf(b) }

// portOf is the port of a server URL, or "".
func portOf(u string) string {
	p, err := url.Parse(strings.TrimSpace(u))
	if err != nil {
		return ""
	}
	return p.Port()
}
