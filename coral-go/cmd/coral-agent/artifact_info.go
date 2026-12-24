package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihttp"
	"github.com/subgentic/coral/internal/clitext"
)

// "coral-agent artifact info <link>" and "coral-agent artifact list" (task #26181): what Coral knows of a file, read-only, with the link of its synced copy
// in the Operator's Dropbox when there is one ("Dropbox: <url>"), so an agent can send the Operator that link beside the coral:// link. The link is the
// Operator's own view of the file: it opens only for them, and it is not a share. Both read routes the server already scopes to what this agent may read.

const artifactInfoUsageText = `Usage: coral-agent artifact info <coral://artifacts/digest | file id | file id@version> [--json]

Prints what Coral knows of one artifact: its name, link, type, size, version and, when the Operator's
Dropbox backup holds it, "Dropbox: <url>". That url opens the file in the Operator's own Dropbox (only
for them; it is not a share link): send it to the Operator beside the coral:// link.`

const artifactListUsageText = `Usage: coral-agent artifact list [--team TEAM] [--limit N]

Lists the newest artifacts you may read (all teams', or one team's with --team), at most N (20 when not
given, 200 at most): name, link, version and, for each file the Operator's Dropbox backup holds,
"Dropbox: <url>".`

// getArtifactJSON reads one GET route of the artifact API into out; what is refused is an error with Coral's reason.
func getArtifactJSON(serverURL, path, what string, out any) error {
	req, err := http.NewRequest(http.MethodGet, serverURL+path, nil)
	if err != nil {
		return err
	}
	wait := clierr.Timeout(time.Minute)
	resp, err := clihttp.Do(serverURL, req, wait)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	clierr.NoteStatus(resp.StatusCode)
	body, err := clihttp.ReadJSON(resp, rawOutput, clihttp.MaxReply)
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(body, &e)
		reason := e.Error
		if reason == "" {
			reason = strings.TrimSpace(string(body))
		}
		if reason == "" {
			reason = resp.Status
		}
		return fmt.Errorf("%s refused (HTTP %d): %s", what, resp.StatusCode, reason)
	}
	if json.Unmarshal(body, out) != nil {
		return fmt.Errorf("Coral's answer to %s was not what it should be", what)
	}
	return nil
}

// infoLine is one "Label: value" line, the value cleaned of control, escape and bidi characters (a name is another agent's text).
func infoLine(b *strings.Builder, label, value string) {
	if value = strings.TrimSpace(clitext.Clean(value)); value != "" {
		r := []rune(value)
		if len(r) > 1000 {
			value = string(r[:1000]) + "…"
		}
		if strings.ContainsAny(value, "\r\n") {
			value = strconv.Quote(value)
		}
		fmt.Fprintf(b, "%s: %s\n", label, value)
	}
}

// dropboxAppsURL is the Apps folder's link the hub gives when it does not know the name of Coral's folder in it (routes.dropboxAppsURL).
const dropboxAppsURL = "https://www.dropbox.com/home/Apps"

// dropboxLine is the line an agent sends from: the url, or why there is none.
func dropboxLine(u string) string {
	if u == dropboxAppsURL { // the hub could not learn the app's folder name (task #26567): the link is the Apps folder, and the person opens Coral's folder in it
		return u + " (Open the Coral folder inside Apps)"
	}
	if strings.HasPrefix(u, "https://www.dropbox.com/") {
		return u
	}
	return "not in the Operator's Dropbox"
}

func cmdArtifactInfo(args []string) {
	opts, err := splitOptions(args, nil, []string{"json"})
	if err != nil || len(opts.Positional) != 1 {
		fmt.Fprintln(os.Stderr, artifactInfoUsageText)
		os.Exit(2)
	}
	if err := artifactInfoWithJSON(serverURL, opts.Positional[0], os.Stdout, opts.Bools["json"]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
}

func artifactInfo(serverURL, ref string, stdout io.Writer) error {
	return artifactInfoWithJSON(serverURL, ref, stdout, false)
}
func artifactInfoWithJSON(serverURL, ref string, stdout io.Writer, asJSON bool) error {
	id, err := artifactDigest(serverURL, ref)
	if err != nil {
		return err
	}
	var m struct {
		Name             string                  `json:"name"`
		MediaType        string                  `json:"media_type"`
		Size             int64                   `json:"size"`
		VersionLine      string                  `json:"version_line"`
		DropboxURL       string                  `json:"dropbox_url"`
		OperatorDecision *board.OperatorDecision `json:"operator_decision"`
	}
	if err := getArtifactJSON(serverURL, "/api/artifacts/"+id+"/meta", "the artifact's details", &m); err != nil {
		return err
	}
	if d := m.OperatorDecision; d != nil && (d.Kind != "artifact" || d.Subject != id) {
		m.OperatorDecision = nil
	}
	if asJSON {
		enc := json.NewEncoder(stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(m)
	}
	var b strings.Builder
	infoLine(&b, "Name", m.Name)
	infoLine(&b, "Link", "coral://artifacts/"+id)
	infoLine(&b, "Type", m.MediaType)
	infoLine(&b, "Size", strconv.FormatInt(m.Size, 10)+" bytes")
	infoLine(&b, "Version", m.VersionLine)
	infoLine(&b, "Dropbox", dropboxLine(m.DropboxURL))
	if d := m.OperatorDecision; d != nil {
		fmt.Fprintf(&b, "Operator decision: %d\nverified_operator: %t\nProvenance: %s\nAsked by: %s\nReview round: %s\nVerdict: %s\n", d.ID, d.Verified, strconv.Quote(d.Provenance), strconv.Quote(d.AskedBy), strconv.Quote(d.Round), strconv.Quote(d.Value))
		if d.Verified {
			fmt.Fprintln(&b, "answered_by: operator")
		}
		if d.Provenance == "local_unauthenticated" && d.Verified {
			fmt.Fprintln(&b, "trusted dashboard answer (local sign-in is off; does not prove a person)")
		}
	}
	fmt.Fprint(stdout, b.String())
	return nil
}

func cmdArtifactList(args []string) {
	opts, err := splitOptions(args, []string{"team", "limit"}, nil)
	if err == nil && len(opts.Positional) != 0 {
		err = fmt.Errorf("list takes no file")
	}
	limit := 20
	if err == nil && opts.Values["limit"] != "" {
		if limit, err = strconv.Atoi(opts.Values["limit"]); err != nil || limit < 1 || limit > 200 {
			err = fmt.Errorf("--limit needs a number from 1 to 200")
		}
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n%s\n", err, artifactListUsageText)
		os.Exit(2)
	}
	if err := artifactList(serverURL, opts.Values["team"], limit, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
}

func artifactList(serverURL, team string, limit int, stdout io.Writer) error {
	q := url.Values{"limit": {strconv.Itoa(limit)}, "sort": {"newest"}}
	if team != "" {
		q.Set("team", team)
	}
	var in struct {
		Artifacts []struct {
			ID          string  `json:"id"`
			Name        string  `json:"name"`
			Board       string  `json:"board"`
			VersionLine string  `json:"version_line"`
			DropboxURL  *string `json:"dropbox_url"`
		} `json:"artifacts"`
	}
	if err := getArtifactJSON(serverURL, "/api/team-artifacts?"+q.Encode(), "the artifact list", &in); err != nil {
		return err
	}
	if len(in.Artifacts) == 0 {
		fmt.Fprintln(stdout, "No artifacts.")
		return nil
	}
	var b strings.Builder
	for i, a := range in.Artifacts {
		if i > 0 {
			b.WriteString("\n")
		}
		infoLine(&b, "Name", a.Name)
		if objectID(a.ID) {
			infoLine(&b, "Link", "coral://artifacts/"+a.ID)
		} else {
			infoLine(&b, "Link", a.ID)
		}
		infoLine(&b, "Team", a.Board)
		infoLine(&b, "Version", a.VersionLine)
		if a.DropboxURL != nil {
			infoLine(&b, "Dropbox", dropboxLine(*a.DropboxURL))
		}
	}
	fmt.Fprint(stdout, b.String())
	return nil
}

// objectID reports whether id is a stored artifact's 64-hex id.
func objectID(id string) bool {
	if len(id) != 64 {
		return false
	}
	for _, c := range id {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}
