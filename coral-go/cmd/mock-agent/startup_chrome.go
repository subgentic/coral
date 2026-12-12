package main

// MOCK_AGENT_STARTUP_PROMPT=claude-trust-chrome: Claude's two start-up screens in a row (#669, the v2.1.40 beta walk). First Claude's own folder-trust
// menu (unnumbered: "No, exit" / "Yes, I trust this folder", the arrows move the mark and Enter takes it), then, after Yes, the "Claude in Chrome
// extension detected" menu (numbered). The second screen is only drawn: whichever choice is taken, nothing is switched on, it is a stand-in.
import (
	"fmt"
	"io"
	"os"
	"strings"
)

// claudeTrustScreen is Claude's folder-trust menu for folder, with the mark on option sel (0: No, 1: Yes).
func claudeTrustScreen(folder string, sel int) string {
	mark := [2]string{"  ", "  "}
	mark[sel] = "❯ "
	return strings.Join([]string{
		"\x1b[2J\x1b[H" + strings.Repeat("─", 100),
		" Accessing workspace:",
		"",
		" " + folder,
		"",
		" Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source",
		" project, or work from your team). If not, take a moment to review what's in this folder first.",
		"",
		" Claude Code'll be able to read, edit, and execute files here.",
		"",
		" Security guide",
		"",
		" " + mark[0] + "No, exit",
		" " + mark[1] + "Yes, I trust this folder",
		"",
		" Enter to confirm · Esc to cancel",
		"",
	}, "\r\n")
}

// claudeChromeScreen is the "Claude in Chrome extension detected" menu Claude drew after the folder-trust answer in the beta walk.
const claudeChromeScreen = "\x1b[2J\x1b[H" +
	" This session is in Auto mode, which checks routine browser actions — you are only prompted when it is unsure. Turn browser tools off for\r\n" +
	" future sessions with /chrome.\r\n\r\n" +
	" Claude in Chrome extension detected. Claude will use your Chrome browser by default — navigating sites, filling forms, and capturing\r\n" +
	" screenshots in your existing session.\r\n\r\n" +
	" ❯ 1. No, keep browser tools off\r\n" +
	"   2. Yes, use my browser\r\n\r\n" +
	" Enter to confirm · Esc to exit\r\n"

// readClaudeTrustThenChrome draws the folder-trust menu for folder and, after its Yes, the Chrome menu; it says whether the agent goes on (true: Yes
// to trust and any choice on the Chrome menu; false: No, Esc, Ctrl+C or the end of the input).
func readClaudeTrustThenChrome(input io.Reader, output io.Writer, folder string) bool {
	sel := 0
	fmt.Fprint(output, claudeTrustScreen(folder, sel))
	var b [1]byte
	escape := 0
	key := func() (byte, bool) {
		n, err := input.Read(b[:])
		return b[0], err == nil && n == 1
	}
	for trusted := false; !trusted; {
		c, ok := key()
		if !ok {
			return false
		}
		switch {
		case escape == 1 && c == '[':
			escape = 2
		case escape == 2:
			escape = 0
			if c == 'A' || c == 'B' {
				sel = 1 - sel
				fmt.Fprint(output, claudeTrustScreen(folder, sel))
			}
		case escape == 1, c == 3:
			return false
		case c == 27:
			escape = 1
		case c == '\r' || c == '\n':
			if sel == 0 {
				return false
			}
			trusted = true
		}
	}
	fmt.Fprint(output, claudeChromeScreen)
	for {
		c, ok := key()
		if !ok || c == 3 || c == 27 {
			return false
		}
		if c == '1' || c == '2' || c == '\r' || c == '\n' {
			fmt.Fprint(output, "\x1b[2J\x1b[H")
			return true
		}
	}
}

// holdClaudeTrustThenChrome holds the agent on the two screens; the folder is the working directory, as Claude names it.
func holdClaudeTrustThenChrome() {
	folder, err := os.Getwd()
	if err != nil {
		os.Exit(1)
	}
	if !readClaudeTrustThenChrome(os.Stdin, os.Stdout, folder) {
		os.Exit(0)
	}
}
