package routes

import (
	"context"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/jsonl"
)

// The chat's "User messages only" view (task #30208, goal #521 approach B, benchmark #29945): GET /api/sessions/live/{name}/chat?user_only=1 answers with the
// messages a person typed, newest page first, read on the server, so a sparse transcript (one person's message in forty turns) is one small answer and not thirty
// pages the page walks. Each message carries its number in the transcript ("index") and its key, so the page can jump to it in the full chat, and "skipped_after",
// the messages between it and the next one shown (or the end of the page), which the page says as "N messages hidden". The reply says "user_only": true: a Coral
// that does not know the parameter answers the ordinary page without it, which is how a page talking to an older computer through the Hub knows to read the pages itself.

const (
	userOnlyDefaultLimit = 25
	userOnlyMaxLimit     = 100
	userOnlyChunk        = 400 // messages looked at in one read of the part of the transcript before the window
)

var (
	pastedTagRe  = regexp.MustCompile(`</?pasted_content(?:\s+id="[^"<>]*")?\s*>`)
	slashLeadRe  = regexp.MustCompile(`^(?:/[a-zA-Z0-9_-]+\s*)+`)
	healthNudge  = regexp.MustCompile(`(?i)^\[Coral health check\]`)
	nudgeAtLead  = regexp.MustCompile(`(?i)^@[^@\n\r]+?\s+((?:You have|\[Task #|\[New Task #|\[Wait resolved\]|\[Coral\b).*)$`)
	nudgePats    = []*regexp.Regexp{ // pending_messages.js CORAL_NUDGE_RES: the words Coral types into an agent, for a turn with no recorded origin
		regexp.MustCompile(`(?i)^You have (?:\d+ )?unread messages? on the message board`),
		regexp.MustCompile(`(?i)^You have tasks available`),
		regexp.MustCompile(`(?i)^You have a new task in Coral \(#\d+:`),
		regexp.MustCompile(`(?i)^\[Task #\d+[^\]]*\]`),
		regexp.MustCompile(`(?i)^\[New Task #\d+[^\]]*\]`),
		regexp.MustCompile(`(?i)^\[Wait resolved\]`),
		regexp.MustCompile(`(?i)^\[Coral\b[^\]]*\]`),
		regexp.MustCompile(`(?i)^Stop hook feedback:`),
	}
)

// isCoralNudgeText reads a user turn's words the way the page's isCoralNudge does.
func isCoralNudgeText(content string) bool {
	raw := strings.TrimSpace(slashLeadRe.ReplaceAllString(strings.TrimSpace(pastedTagRe.ReplaceAllString(content, "")), ""))
	if healthNudge.MatchString(raw) {
		return true
	}
	text := strings.TrimSpace(healthNudge.ReplaceAllString(raw, ""))
	if m := nudgeAtLead.FindStringSubmatch(text); m != nil { // "@QA Engineer [Task #4 ..." : the page's lookahead strip, as a capture
		text = strings.TrimSpace(m[1])
	}
	for _, re := range nudgePats {
		if re.MatchString(text) {
			return true
		}
	}
	return false
}

// isHumanChatMessage says a transcript message is one a person typed: a user turn that Coral did not deliver. The server's own record of where a turn came from
// (coral_notice, #4306, #5482) decides when there is one; a turn without it, older history or anything typed in the terminal, is read by its words.
func isHumanChatMessage(m map[string]any) bool {
	if m["type"] != "user" {
		return false
	}
	switch v := m["coral_notice"].(type) {
	case bool:
		return !v
	}
	content, _ := m["content"].(string)
	if strings.TrimSpace(content) == "" {
		_, has := m["attachments"]
		return has
	}
	return !isCoralNudgeText(content)
}

// userOnlyScan walks the transcript backwards from end (exclusive) and returns up to limit+1 of a person's messages, newest first, as copies with "index" and "skipped_after";
// marked is the window as markCoralDeliveries returned it. The part before the window is read in chunks, so a sparse transcript costs the reads it needs and stops at the limit.
func userOnlyScan(ctx context.Context, tv *jsonl.Transcript, marked []map[string]any, end, limit int) []map[string]any {
	var found []map[string]any
	next := end // the number of the message found last: the ones between it and the next one found are the ones skipped
	for hi := end; hi > 0 && len(found) < limit+1; {
		if ctx.Err() != nil {
			break
		}
		lo := max(hi-userOnlyChunk, 0)
		if hi > tv.Base && lo < tv.Base {
			lo = tv.Base // a chunk is all in the window or all before it: the window's messages are shared and never read from the file
		}
		chunk := chatSlice(ctx, tv, marked, lo, hi)
		for i := len(chunk) - 1; i >= 0 && len(found) < limit+1; i-- {
			if !isHumanChatMessage(chunk[i]) {
				continue
			}
			idx := lo + i
			c := make(map[string]any, len(chunk[i])+2)
			for k, v := range chunk[i] {
				c[k] = v
			}
			c["index"] = idx
			c["skipped_after"] = next - idx - 1
			next = idx
			found = append(found, c)
		}
		hi = lo
	}
	return found
}

// writeUserOnly answers ?user_only=1: the page of a person's messages before ?before= (an absolute message number, as the ordinary page's; default the end of the transcript).
// start and next_before are the number of the oldest message in the page: the next page is ?user_only=1&before=<next_before>.
func (h *SessionsHandler) writeUserOnly(w http.ResponseWriter, r *http.Request, tv *jsonl.Transcript, marked []map[string]any, extra map[string]any) {
	limit := clampLimit(queryInt(r, "limit", userOnlyDefaultLimit), userOnlyDefaultLimit, userOnlyMaxLimit)
	end := tv.Total
	if raw := r.URL.Query().Get("before"); raw != "" {
		before, err := strconv.Atoi(raw)
		if err != nil || before < 0 {
			errBadRequest(w, errChatBefore.Error())
			return
		}
		end = min(before, end)
	}
	found := userOnlyScan(r.Context(), tv, marked, end, limit)
	more := len(found) > limit
	if more {
		found = found[:limit]
	}
	// oldest first, like the ordinary page; the key is made from the message as the transcript has it
	page := make([]map[string]any, len(found))
	for i, m := range found {
		page[len(found)-1-i] = m
	}
	page = withKeys(messageKeySecretFor(h.cfg), page)
	if trim, _ := strconv.Atoi(r.URL.Query().Get("trim")); trim > 0 {
		page = trimChatPage(page, trim, requestRedactor(r))
	}
	start := 0
	if len(page) > 0 {
		start, _ = page[0]["index"].(int)
	}
	reply := map[string]any{"messages": emptyIfNil(page), "user_only": true, "total": tv.Total, "start": start, "next_before": start, "has_more": more}
	for k, v := range extra {
		reply[k] = v
	}
	httputil.WriteJSONCompressed(w, r, http.StatusOK, reply)
}
