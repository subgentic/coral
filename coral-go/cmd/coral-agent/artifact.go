package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihttp"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/hooks"
	"github.com/subgentic/coral/internal/mediatype"
)

const artifactUsageText = `Usage: coral-agent artifact upload <file | - | --coral-guide> [--name NAME] [--media-type TYPE] [--new-version-of <file id>[@version]] [--rename] [--task N | --no-task] [--goal N] [--tag WORD]... [--question TEXT] [--kind done|release|decided] [--note TEXT] [--no-review]
       coral-agent artifact review <coral://artifacts/digest | file id> [--question TEXT]
       coral-agent artifact download <coral://artifacts/digest | file id | file id@version> [--output FILE] [--force]
       coral-agent artifact reply <coral://artifacts/digest | coral://goals/team/number | coral://diffs/team/session/hash> <comment-id> <text | ->
       coral-agent artifact comments <coral://artifacts/digest | coral://goals/team/number | coral://diffs/team/session/hash>
       coral-agent artifact info <coral://artifacts/digest | file id | file id@version>
       coral-agent artifact list [--team TEAM] [--limit N]
Run coral-agent artifact upload --help, artifact review --help, artifact download --help, artifact reply --help, artifact comments --help, artifact info --help or artifact list --help for one of them.`

const artifactUploadUsageText = `Usage: coral-agent artifact upload <file | - | --coral-guide> [--name NAME] [--media-type TYPE] [--new-version-of <file id>[@version]] [--rename] [--task N | --no-task] [--tag WORD]... [--question TEXT] [--kind done|release|decided] [--note TEXT] [--no-review]

An upload is linked to the task you have in progress (the reply says task_id, and this prints
"Attached to task #N <title>"); the task's page and the team's Artifacts tab then list it. --task N links it to
another task of yours instead; --no-task links it to none. A task that is not yours is refused and
nothing is stored.

Every file has a stable file id (32 hex) and every version a number (1, 2, 3...). The reply carries
file_id, version, versions and version_line ("version N of <name> (file <id>)", also printed on
stderr). --new-version-of <file id> adds the upload as a new version of that file; <file id>@<n>
names the version you EDITED, and a coral://artifacts/<digest> link of a version still works (its reply
says which file id to use). Same bytes as the newest version add nothing (exit 0); same bytes as an
older version are refused (non-zero), so nobody takes it for the newest.
Fetch the newest version first, edit it, and pass the file id (or <file id>@<n> of the version you
edited). A bare file id is accepted when the newest version is your own; if someone else (a person's save in the
editor, or another agent) saved a newer one, nothing is stored and Coral answers 409 with the newest link and the
download line to run: fetch it, redo your change on it, upload again.
A new version keeps its file's task and goal: with no --task, --no-task or --goal, --new-version-of links the
upload to the task the earlier version was on while that task is still yours, whatever its state (pending,
in progress, sent back, in review), even when you have another task in progress now. This prints
"Attached to task #N <title> (kept from version M)". If that task is no longer yours, the usual rule
applies (your task in progress, or none) and a Note says so. --task N, --no-task and --goal N always win.
A new version keeps its file's name: an upload under a different name is refused (400 name_differs, naming
both) unless you pass --rename (the file then has the new name), or upload it without --new-version-of
as a file of its own. A first upload that is a version of nothing needs neither.

--tag puts a word on the file in your team's Artifacts tab (repeat it, at most 5 in all; lowercase letters, digits, spaces and
hyphens, 24 characters at most): tag a file "for review" when a person must look at it, decide, or approve it, and logs and
scratch files "internal"; a file for other agents or for yourself (logs, patches, notes, screenshots for a reviewer) is not
"for review": that tag is for what the Operator must see, so Needs you does not fill up; do not invent other tags unless the task asks for one. A word that is not a tag is left out.

--question "<what the Operator is to decide>" is REQUIRED with --tag "for review": one line of at most 140 characters (for example
--question "Approve this phone layout for the Goals list?"). Needs you shows it above the file; without one the tag is refused and
nothing is stored. Test screenshots, logs and walk evidence are not for review: upload them without the tag and link them in your post.
The tag is also refused for a file Needs you cannot show inline (it shows Markdown, HTML, an image, a PDF, a CSV or TSV table and other text).

- in place of the file reads it from standard input, so no file is needed (coral-agent artifact upload - --name plan.md, with the
text piped in or in a heredoc). --name is required with -: it is the file's name and, like a file's own name, gives its media type
(--media-type overrides it). The same size limit, --tag/--question rules and everything else apply as to a file. Nothing piped
(a terminal) or nothing at all is refused and nothing is stored.

--coral-guide uploads Coral's own Getting started guide (getting-started.md, shipped inside Coral) in place of a file: a new team's
Orchestrator sends it to the person for review under its Getting started tutorial goal.

--goal N ties the file to that goal of your team (any upload). With no --goal and no task that has a goal, a file goes to the one active goal you drive; with none or several it is tied to no goal. Name the goal when you upload a goal's plan before any task.

--kind says what a file for review is, so the Operator can choose what reaches Needs you; no --kind is a plain file, which cannot be muted. Coral checks the fact for a kind, not your word:
done needs --task N of an OPERATOR task assigned to you (the file that says it is finished; the task may already be completed), or --goal N for a goal's finished result (the goal's driver or the Orchestrator; the goal may already be closed); release needs --task N of the task titled exactly Release vX.Y.Z assigned to you;
decided is accepted only from the team's Orchestrator; a digest is written only by Coral. Anything else is refused in words. The kind belongs to the file's series: a new version
carries the same kind (or none, and then has it), never another. A question you need answered is never a kind: ask it with coral-board post --ask or wait --operator.

A new version of a file the Operator reviewed (approved or sent back) is for review again, as a new version of the same row; --no-review uploads it as a version the Operator need not look at.
The reply says for_review and inbox (and this prints a line on stderr): whether the upload reached the Operator's Inbox.

Upload long reports, logs, diffs and evidence instead of pasting them into posts.
Link the returned coral://artifacts/<digest> in a short board post: a one-line
summary, then numbered points, one per line; answer numbered posts by number.
Use @Name; put SHAs, branches and paths in backticks. To post a longer text from
Windows use coral-board post --file <path> (coral-board help windows); in Bash,
coral-board post - <<'EOF' (body and closing EOF on separate lines).
Never put backticks or $( ) inside a double-quoted post argument.`

const artifactReplyUsageText = `Usage: coral-agent artifact reply <coral://artifacts/digest | coral://goals/team/number | coral://diffs/team/session/hash> <comment-id> <text | -> [--needs-you]

reply answers a comment the Operator sent you (the message names this exact command with the
link and the comment id filled in): it posts your text into that comment's thread, as you, and
only into a thread you were asked into. Give the text as one argument, or - to read it from
standard input (for several lines or quotes). At most 5 replies of 8 KiB each per thread; a
reply is checked for secrets before it is kept. A refusal (not asked, the thread ended, too many
replies, the board paused or asleep) prints Coral's reason and exits non-zero. The options may
stand before or after the link.

A file the Operator sent back (Request changes) stays in their "Waiting on an agent" after a plain reply:
Coral does not guess from your words. Add --needs-you when you need an answer from them (a question, a
choice); only then does the file move to their Needs you. A new version of the file moves it too.`

const artifactReviewUsageText = `Usage: coral-agent artifact review <coral://artifacts/digest | file id> [--question TEXT]

Sends the NEWEST version of one of your team's files to the Operator's Inbox for review, with no new bytes (an upload of the same bytes is refused). Any version's link or the file id names the
file. It is safe to run again: a file already waiting stays as it is, and a file the Operator decided starts a new round. --question is one line (140 characters at most): what the Operator is to
decide; without one, an earlier question stands, or the plain "Look at the new version of <name>?". Only an agent of the team that owns the file can send it.`

const artifactDownloadUsageText = `Usage: coral-agent artifact download <coral://artifacts/digest> [--output FILE] [--force]

Downloads the artifact, checks its SHA-256 and prints the local path. The options
may stand before or after the link; --force replaces an existing --output file.`

// artifactUsage is the usage of one artifact operation, or of all of them when rest names none.
func artifactUsage(rest []string) string {
	if len(rest) > 0 {
		switch rest[0] {
		case "upload":
			return artifactUploadUsageText
		case "download":
			return artifactDownloadUsageText
		case "review":
			return artifactReviewUsageText
		case "reply":
			return artifactReplyUsageText
		case "comments":
			return artifactCommentsUsageText
		case "info":
			return artifactInfoUsageText
		case "list":
			return artifactListUsageText
		}
	}
	return artifactUsageText
}

func cmdArtifact(args []string) {
	if len(args) >= 1 && args[0] == "reply" {
		cmdArtifactReply(args[1:])
		return
	}
	if len(args) >= 1 && args[0] == "comments" {
		cmdArtifactComments(args[1:])
		return
	}
	if len(args) >= 1 && args[0] == "review" {
		cmdArtifactReview(args[1:])
		return
	}
	if len(args) >= 1 && args[0] == "info" {
		cmdArtifactInfo(args[1:])
		return
	}
	if len(args) >= 1 && args[0] == "list" {
		cmdArtifactList(args[1:])
		return
	}
	if len(args) >= 1 && args[0] == "download" {
		opts, err := splitOptions(args[1:], []string{"output"}, []string{"force"})
		if err != nil || len(opts.Positional) != 1 {
			if err == nil {
				err = fmt.Errorf("download needs exactly one artifact link")
			}
			fmt.Fprintf(os.Stderr, "Error: %v\n%s\n", err, artifactDownloadUsageText)
			os.Exit(2)
		}
		path, err := downloadArtifactOpts(serverURL, opts.Positional[0], opts.Values["output"], opts.Bools["force"])
		var ue usageError
		if errors.As(err, &ue) {
			failUsage(ue.msg, "artifact", args)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			clierr.Exit1()
		}
		fmt.Println(path)
		return
	}
	if len(args) < 2 || args[0] != "upload" {
		fmt.Fprintln(os.Stderr, artifactUsageText)
		clierr.Exit1()
	}
	opts, err := splitOptions(args[1:], []string{"name", "media-type", "new-version-of", "task", "goal", "tag", "question", "kind", "note"}, []string{"no-task", "rename", "no-review", "coral-guide"})
	guide := opts.Bools["coral-guide"]
	if err == nil && guide && len(opts.Positional) != 0 {
		err = fmt.Errorf("give a file or --coral-guide, not both")
	}
	if err != nil || (!guide && len(opts.Positional) != 1) {
		if err == nil {
			err = fmt.Errorf("upload needs exactly one file")
		}
		fmt.Fprintf(os.Stderr, "Error: %v\n%s\n", err, artifactUploadUsageText)
		os.Exit(2)
	}
	file := coralGuideName // the guide is fetched just before the upload, once every option has been checked
	if !guide {
		file = opts.Positional[0]
	}
	task := opts.Values["task"]
	if opts.Bools["no-task"] {
		if task != "" {
			fmt.Fprintf(os.Stderr, "Error: give --task N or --no-task, not both\n%s\n", artifactUploadUsageText)
			os.Exit(2)
		}
		task = "none"
	}
	if task != "" && task != "none" {
		if n, perr := strconv.ParseInt(task, 10, 64); perr != nil || n <= 0 {
			fmt.Fprintf(os.Stderr, "Error: --task needs a task number\n%s\n", artifactUploadUsageText)
			os.Exit(2)
		}
	}
	name, ok := opts.Values["name"]
	fromStdin := !guide && file == "-"
	if fromStdin && strings.TrimSpace(name) == "" { // the name is all there is to name the file and give its media type (#25026)
		fmt.Fprintf(os.Stderr, "Error: reading the file from standard input (-) needs --name NAME, for example --name plan.md: the name also gives its media type\n%s\n", artifactUploadUsageText)
		os.Exit(2)
	}
	if !ok {
		name = filepath.Base(file)
	}
	var mediaType string
	if fromStdin {
		mediaType = mediatype.Resolve(opts.Values["media-type"], name)
	} else {
		name = mediatype.EnsureExtension(name, file)
		mediaType = mediatype.Resolve(opts.Values["media-type"], file, name)
	}
	uploadNoReview = opts.Bools["no-review"]
	if g := strings.TrimPrefix(strings.TrimSpace(opts.Values["goal"]), "#"); g != "" {
		if n, perr := strconv.ParseInt(g, 10, 64); perr != nil || n <= 0 {
			fmt.Fprintf(os.Stderr, "Error: --goal needs a goal number\n%s\n", artifactUploadUsageText)
			os.Exit(2)
		}
		uploadGoal = g
	}
	cleanup := func() {}
	if guide {
		path, done, gerr := fetchCoralGuide(serverURL)
		if gerr != nil {
			fmt.Fprintln(os.Stderr, gerr)
			clierr.Exit1()
		}
		file, cleanup = path, done
	}
	if fromStdin {
		err = uploadArtifactStdin(serverURL, os.Stdin, name, mediaType, resolveSessionID(), opts.Values["new-version-of"], task, opts.All["tag"], opts.Values["question"], opts.Values["kind"], opts.Values["note"], opts.Bools["rename"], os.Stdout, os.Stderr)
	} else {
		err = uploadArtifactFull(serverURL, file, name, mediaType, resolveSessionID(), opts.Values["new-version-of"], task, opts.All["tag"], opts.Values["question"], opts.Values["kind"], opts.Values["note"], opts.Bools["rename"], os.Stdout, os.Stderr)
	}
	cleanup() // before any exit: os.Exit runs no deferred call
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
}

// coralGuideName is the guide's file name, and coralGuidePath where Coral serves it (welcome_items.js GUIDE_URL).
const coralGuideName, coralGuidePath = "getting-started.md", "/static/guide/getting-started.md"

// fetchCoralGuide copies the Getting started guide Coral ships inside its binary into a new temporary folder, so it uploads as an
// ordinary file (task #24471: a new team's Orchestrator sends it for review; the agent needs no copy of its own and no curl).
func fetchCoralGuide(serverURL string) (string, func(), error) {
	wait := clierr.Timeout(time.Minute)
	resp, err := (&http.Client{Timeout: wait}).Get(serverURL + coralGuidePath)
	if err != nil {
		return "", nil, clierr.CannotReach(hooks.RedactedURL(serverURL), err, wait)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return "", nil, errors.New("this Coral build carries no Getting started guide")
	}
	if resp.StatusCode != http.StatusOK {
		return "", nil, fmt.Errorf("Coral answered %s for its Getting started guide", resp.Status)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20)) // the bytes as shipped: not cleaned as a JSON reply is
	if err != nil {
		return "", nil, err
	}
	dir, err := os.MkdirTemp("", "coral-guide-")
	if err != nil {
		return "", nil, err
	}
	done := func() { os.RemoveAll(dir) }
	path := filepath.Join(dir, coralGuideName)
	if err := os.WriteFile(path, b, 0o600); err != nil {
		done()
		return "", nil, err
	}
	return path, done, nil
}

// uploadArtifact streams file to Coral's artifact store and, on success, prints the coral:// reply
// to stdout. A refused or failed upload (any non-2xx; the Retry-After is surfaced on a 429) returns
// an error and prints NO link, so a caller that misses the exit code can't take a refusal for a
// success (#4004: the CLI used to exit 0 on a refused upload, so dead links were posted).
func uploadArtifact(serverURL, file, name, mediaType, sid, newVersionOf, task string, stdout, stderr io.Writer) error {
	return uploadArtifactTags(serverURL, file, name, mediaType, sid, newVersionOf, task, nil, "", stdout, stderr)
}

// uploadArtifactTags is uploadArtifact with the tags asked for the file (#8583), each sent as a tag parameter.
func uploadArtifactTags(serverURL, file, name, mediaType, sid, newVersionOf, task string, tags []string, question string, stdout, stderr io.Writer) error {
	return uploadArtifactKind(serverURL, file, name, mediaType, sid, newVersionOf, task, tags, question, "", stdout, stderr)
}

// uploadArtifactKind is uploadArtifactTags with the kind of a file for review (#12144), sent as the kind parameter; the server checks the fact for it.
func uploadArtifactKind(serverURL, file, name, mediaType, sid, newVersionOf, task string, tags []string, question, kind string, stdout, stderr io.Writer) error {
	return uploadArtifactFull(serverURL, file, name, mediaType, sid, newVersionOf, task, tags, question, kind, "", false, stdout, stderr)
}

// uploadArtifactFull is uploadArtifactKind with rename (#14145): the upload may give a new version of a file another name.
func uploadArtifactFull(serverURL, file, name, mediaType, sid, newVersionOf, task string, tags []string, question, kind, note string, rename bool, stdout, stderr io.Writer) error {
	if err := refuseSignInLinkIn("an artifact name, tag or question", append([]string{name, question, note}, tags...)...); err != nil {
		return err
	}
	// Its contents: a warning only, and the upload goes ahead.
	warnSignInLinkInFile(file, stderr)
	f, err := os.Open(file) // streamed to Coral, not read into memory (#3553)
	if err != nil {
		return err
	}
	defer f.Close()
	return uploadArtifactBody(serverURL, f, name, mediaType, sid, newVersionOf, task, tags, question, kind, note, rename, stdout, stderr)
}

// uploadArtifactStdin is uploadArtifactFull for artifact upload - (#25026): the file is what is piped in, streamed to Coral as a file
// is (Coral's own size limit and refusal apply), and name, required, names it. Its first scanLimit bytes are read first, for the
// sign-in link warning and to refuse an empty input; a terminal (nothing piped) is refused before anything is read.
func uploadArtifactStdin(serverURL string, stdin *os.File, name, mediaType, sid, newVersionOf, task string, tags []string, question, kind, note string, rename bool, stdout, stderr io.Writer) error {
	if err := refuseSignInLinkIn("an artifact name, tag or question", append([]string{name, question, note}, tags...)...); err != nil {
		return err
	}
	if fi, err := stdin.Stat(); err == nil && fi.Mode()&os.ModeCharDevice != 0 {
		return errors.New("artifact upload - reads the file from standard input, and nothing is piped in: pipe the text in (... | coral-agent artifact upload - --name " + name + ") or use a heredoc; nothing was stored")
	}
	head, err := io.ReadAll(io.LimitReader(stdin, scanLimit+1))
	if err != nil {
		return fmt.Errorf("reading standard input: %w", err)
	}
	if len(head) == 0 {
		return errors.New("artifact upload - read nothing from standard input: nothing was stored")
	}
	warnSignInLinkIn(head, name, stderr)
	return uploadArtifactBody(serverURL, io.MultiReader(bytes.NewReader(head), stdin), name, mediaType, sid, newVersionOf, task, tags, question, kind, note, rename, stdout, stderr)
}

// uploadArtifactBody sends content to Coral as one artifact upload and reports the reply (uploadArtifactFull's request and answer).
func uploadArtifactBody(serverURL string, content io.Reader, name, mediaType, sid, newVersionOf, task string, tags []string, question, kind, note string, rename bool, stdout, stderr io.Writer) error {
	req, err := http.NewRequest(http.MethodPost, serverURL+"/api/agent/artifacts?session_id="+url.QueryEscape(sid)+tagQuery(tags)+questionQuery(question)+kindQuery(kind)+noteQuery(note)+noReviewQuery()+goalQuery(), content)
	if err != nil {
		return err
	}
	req.Header.Set("X-Artifact-Name", name)
	if newVersionOf != "" { // exactly a 64-hex artifact link or a 32-hex series link: the server refuses anything else before any lookup (#6357)
		req.Header.Set("X-Artifact-New-Version-Of", newVersionOf)
	}
	if rename {
		req.Header.Set("X-Artifact-Rename", "1")
	}
	if mediaType != "" {
		req.Header.Set("X-Artifact-Media-Type", mediaType)
	}
	if task != "" { // a task number, or "none": the server checks it is the agent's own (#7739)
		req.Header.Set("X-Artifact-Task", task)
	}
	wait := clierr.Timeout(5 * time.Minute) // http.DefaultClient has no timeout: an upload to a server that stopped answering waited for ever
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
	var reply struct {
		URI      string `json:"uri"`
		Line     string `json:"version_line"`
		TaskID   int64  `json:"task_id"`
		Title    string `json:"task_title"`
		Kept     int    `json:"task_kept_from"`
		Note     string `json:"task_note"`
		Error    string `json:"error"`
		Code     string `json:"code"`
		Stripped bool   `json:"stripped"`
		Inbox    string `json:"inbox"`
	}
	_ = json.Unmarshal(body, &reply)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		reason := reply.Error // Coral's own words (#3553): too large, an hourly or store limit, image metadata.
		if reason == "" {
			reason = strings.TrimSpace(string(body))
		}
		if reason == "" {
			reason = resp.Status
		}
		if resp.StatusCode == http.StatusTooManyRequests {
			if ra := strings.TrimSpace(resp.Header.Get("Retry-After")); ra != "" {
				return fmt.Errorf("artifact upload refused (rate limited): %s (Retry-After: %s)", reason, ra)
			}
			return fmt.Errorf("artifact upload refused (rate limited): %s", reason)
		}
		return fmt.Errorf("artifact upload failed. Coral says: %s (HTTP %d)", reason, resp.StatusCode)
	}
	// A 2xx with no coral:// id is not a stored artifact: never print it as a link (#4004 (b):
	// defends against a success-shaped refusal, so the exit code is the only thing that can be wrong).
	if reply.URI == "" {
		reason := strings.TrimSpace(string(body))
		if reason == "" {
			reason = resp.Status
		}
		return fmt.Errorf("artifact upload returned no artifact id. Coral says: %s (HTTP %d)", reason, resp.StatusCode)
	}
	if reply.Stripped {
		fmt.Fprintln(stderr, "Note: Coral removed this image's metadata (camera, location) before storing it, so its id is the SHA-256 of the stored bytes, not of your file.")
	}
	fmt.Fprintln(stdout, string(body))
	if reply.Line != "" { // the same words the dashboard uses for a file and its version (#14145)
		fmt.Fprintln(stderr, reply.Line)
	}
	if line := clitext.Clean(reply.Inbox); line != "" { // whether it reached the Operator's Inbox (#20401)
		fmt.Fprintln(stderr, line)
	}
	if reply.TaskID > 0 { // the reply (stdout) is the JSON a script reads; the line for a person is on stderr (#7739)
		why := ""
		if reply.Kept > 0 { // a new version stays with its file's task (#24932)
			why = fmt.Sprintf(" (kept from version %d)", reply.Kept)
		}
		if title := clitext.Clean(reply.Title); title != "" { // which task it went to, by name: a wrong target is seen at once (#16139)
			fmt.Fprintf(stderr, "Attached to task #%d %s%s\n", reply.TaskID, title, why)
		} else {
			fmt.Fprintf(stderr, "Attached to task #%d%s\n", reply.TaskID, why)
		}
	}
	if note := clitext.Clean(reply.Note); note != "" && newVersionOf != "" {
		fmt.Fprintln(stderr, "Note: "+note)
	}
	return nil
}

// cmdArtifactReply is "coral-agent artifact reply <link> <comment-id> <text | ->" (#6523): the reply to a comment the Operator sent this agent (the Send-to-agent message names this
// command with the ids filled in). The text is one argument, or - for standard input.
func cmdArtifactReply(args []string) {
	needsYou := false
	var rest []string
	for _, a := range args { // --needs-you may stand anywhere among the arguments
		if a == "--needs-you" {
			needsYou = true
			continue
		}
		rest = append(rest, a)
	}
	args = rest
	if len(args) != 3 {
		fmt.Fprintf(os.Stderr, "Error: reply needs the artifact link, the comment id and the text (or - for standard input)\n%s\n", artifactUsageText)
		os.Exit(2)
	}
	text := args[2]
	if text == "-" {
		b, err := io.ReadAll(io.LimitReader(os.Stdin, 64<<10))
		if err != nil {
			fmt.Fprintln(os.Stderr, "Error: could not read the reply from standard input:", err)
			clierr.Exit1()
		}
		text = string(b)
	}
	if err := replyToCommentFlagged(serverURL, args[0], args[1], text, needsYou, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
}

// replyToComment posts text into the thread of comment commentID of the artifact ref, through the reply route (the agent's own token says who it is; the server decides whether it was
// asked). It prints one line on success; a refusal is an error carrying Coral's own reason.
func replyToComment(serverURL, ref, commentID, text string, stdout io.Writer) error {
	return replyToCommentFlagged(serverURL, ref, commentID, text, false, stdout)
}

// replyToCommentFlagged is replyToComment with needsYou: the reply asks for the Operator, which on a file they sent back moves it from Waiting on an agent to Needs you (task #22827).
func replyToCommentFlagged(serverURL, ref, commentID, text string, needsYou bool, stdout io.Writer) error {
	id, err := commentSubject(serverURL, ref)
	if err != nil {
		return err
	}
	n, err := strconv.ParseInt(commentID, 10, 64)
	if err != nil || n <= 0 {
		return fmt.Errorf("the comment id is the number in the message you were sent, not %q", commentID)
	}
	commentID = strconv.FormatInt(n, 10) // the path is exactly the digits: "+5" and "0005" are 5
	if strings.TrimSpace(text) == "" {
		return fmt.Errorf("a reply needs some text")
	}
	if err := refuseSignInLinkIn("a reply", text); err != nil {
		return err
	}
	fields := map[string]any{"body": text}
	if needsYou {
		fields["needs_you"] = true
	}
	// clihttp.NewRequest sets the "Content-Type" header to "application/json" when there is a body, as this function did by hand.
	req, err := clihttp.NewRequest(http.MethodPost, serverURL+"/api/artifacts/"+id+"/comments/"+commentID+"/reply", fields)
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
	var reply struct {
		ID    int64  `json:"id"`
		Error string `json:"error"`
		Code  string `json:"code"`
	}
	_ = json.Unmarshal(body, &reply)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		reason := reply.Error
		if reason == "" {
			reason = strings.TrimSpace(string(body))
		}
		if reason == "" {
			reason = resp.Status
		}
		if reply.Code != "" {
			reason += " (" + reply.Code + ")"
		}
		return fmt.Errorf("reply refused (HTTP %d): %s", resp.StatusCode, reason)
	}
	if reply.ID == 0 { // a 2xx that is not a stored comment is not a reply
		return fmt.Errorf("the reply was not kept (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	fmt.Fprintf(stdout, "Reply posted (comment %d).\n", reply.ID)
	return nil
}

// questionQuery is the question parameter of an upload for review (#11555): "&question=<text>", or nothing.
func questionQuery(q string) string {
	if strings.TrimSpace(q) == "" {
		return ""
	}
	return "&question=" + url.QueryEscape(q)
}

// kindQuery is the kind parameter of an upload for review (#12144): "&kind=<word>", or nothing.
// noteQuery is the --note text for the upload's query: what this version changed, one line the server cleans and cuts at 140 characters (#17119).
func noteQuery(n string) string {
	if strings.TrimSpace(n) == "" {
		return ""
	}
	return "&note=" + url.QueryEscape(strings.TrimSpace(n))
}

func kindQuery(k string) string {
	if strings.TrimSpace(k) == "" {
		return ""
	}
	return "&kind=" + url.QueryEscape(strings.TrimSpace(k))
}

// tagQuery is the tag parameters of an upload: "&tag=<word>" for each.
func tagQuery(tags []string) string {
	var b strings.Builder
	for _, t := range tags {
		b.WriteString("&tag=" + url.QueryEscape(t))
	}
	return b.String()
}

// uploadNoReview is --no-review on this upload (#20401): a version the Operator need not look at, though an earlier version of the file was reviewed.
var uploadNoReview bool

// noReviewQuery is the no_review parameter of an upload: "&no_review=1", or nothing.
func goalQuery() string {
	if uploadGoal == "" {
		return ""
	}
	return "&goal=" + url.QueryEscape(uploadGoal)
}

// uploadGoal is --goal N on this upload (#21811, task #22824): the goal a file is tied to (for --kind done, the goal it is the result of).
var uploadGoal string

func noReviewQuery() string {
	if uploadNoReview {
		return "&no_review=1"
	}
	return ""
}

// cmdArtifactReview is "coral-agent artifact review <link | file id> [--question TEXT]" (#20401): the newest version of the file goes to the Operator's Inbox for review with no new bytes.
func cmdArtifactReview(args []string) {
	opts, err := splitOptions(args, []string{"question"}, nil)
	if err != nil || len(opts.Positional) != 1 {
		if err == nil {
			err = fmt.Errorf("review needs exactly one artifact link or file id")
		}
		fmt.Fprintf(os.Stderr, "Error: %v\n%s\n", err, artifactReviewUsageText)
		os.Exit(2)
	}
	if err := sendForReview(serverURL, opts.Positional[0], opts.Values["question"], resolveSessionID(), os.Stdout); err != nil {
		var ue usageError
		if errors.As(err, &ue) {
			failUsage(ue.msg, "artifact", append([]string{"review"}, args...))
		}
		fmt.Fprintln(os.Stderr, err)
		clierr.Exit1()
	}
}

// sendForReview asks the server to put the newest version of the file ref names in the Operator's Inbox; the reply's JSON is printed, and the line that says where it went.
func sendForReview(serverURL, ref, question, sid string, stdout io.Writer) error {
	if err := refuseSignInLinkIn("a question", question); err != nil {
		return err
	}
	id, err := artifactDigest(serverURL, ref)
	if err != nil {
		return err
	}
	// clihttp.NewRequest sets the "Content-Type" header to "application/json" when there is a body, as this function did by hand.
	req, err := clihttp.NewRequest(http.MethodPost, serverURL+"/api/agent/artifacts/"+id+"/review?session_id="+url.QueryEscape(sid), map[string]string{"question": question})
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
	var reply struct {
		URI    string `json:"uri"`
		Inbox  string `json:"inbox"`
		Error  string `json:"error"`
		Code   string `json:"code"`
		Review bool   `json:"for_review"`
	}
	_ = json.Unmarshal(body, &reply)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || !reply.Review {
		reason := reply.Error
		if reason == "" {
			reason = strings.TrimSpace(string(body))
		}
		if reason == "" {
			reason = resp.Status
		}
		return fmt.Errorf("send for review refused (HTTP %d): %s", resp.StatusCode, reason)
	}
	fmt.Fprintln(stdout, string(body))
	fmt.Fprintln(os.Stderr, clitext.Clean(reply.Inbox))
	return nil
}
