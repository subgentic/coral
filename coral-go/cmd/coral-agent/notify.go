package main

import (
	"errors"
	"flag"
	"fmt"
	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihttp"
	"github.com/subgentic/coral/internal/clitext"
	"io"
	"net/http"
	"strings"
	"time"
)

const notifyUsageText = `Usage: coral-agent notify --title "Title" [--message "text"] [--level info|success|warning|error] [--alert]

Shows a notification on every open Coral dashboard: a toast, or with --alert a
centered message the user must acknowledge. It carries the agent's identity, so it
also works with strict local auth (use it in hooks instead of curl).`

// cmdNotify posts a dashboard notification (POST /api/notifications, #3418).
func cmdNotify(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("notify", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	title := fs.String("title", "", "notification title (required)")
	message := fs.String("message", "", "notification text")
	level := fs.String("level", "info", "info, success, warning or error")
	alert := fs.Bool("alert", false, "a centered message the user must acknowledge")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 {
		return errors.New(notifyUsageText)
	}
	if strings.TrimSpace(*title) == "" {
		return errors.New("--title is required\n" + notifyUsageText)
	}
	switch *level {
	case "info", "success", "warning", "error":
	default:
		return errors.New("--level must be info, success, warning or error")
	}
	if err := refuseSignInLinkIn("a notification", *title, *message); err != nil {
		return err
	}
	body := map[string]string{"title": *title, "message": *message, "level": *level}
	if *alert {
		body["type"] = "alert"
	}
	// clihttp.NewRequest sets the "Content-Type" header to "application/json" when there is a body, as this function did by hand.
	req, err := clihttp.NewRequest(http.MethodPost, serverURL+"/api/notifications", body)
	if err != nil {
		return err
	}
	wait := clierr.Timeout(10 * time.Second)
	resp, err := clihttp.Do(serverURL, req, wait)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		b, _ := clitext.ReadReply(io.LimitReader(resp.Body, 4096), rawOutput)
		return fmt.Errorf("Coral answered %s: %s", resp.Status, strings.TrimSpace(string(b)))
	}
	fmt.Fprintln(out, "Notification sent")
	return nil
}
