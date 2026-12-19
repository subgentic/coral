package routes

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/foldertrust"
	"github.com/subgentic/coral/internal/safefs"
)

// The named exceptions to "a Needs you row never grants more than this one time" (#10400): Claude's folder-trust menu (#14110) and Antigravity CLI's (agy) folder-trust menu (#28085, Security's 7 conditions).
// A row may answer "Yes, I trust this folder" only when ALL of this holds, read by the server from the terminal right now, never from the agent's words or
// a client's:
//   - the parsed menu is an exact structure for that session's stored agent type (Claude's two options No then Yes under Claude's question, or agy's two options Yes then No under agy's exact question);
//   - the screen names the folder on the line after its one heading (Claude: "Accessing workspace:" or 2.1.353's "Trust this folder?"; agy: ONLY "Accessing workspace:") and foldertrust.Check accepts it (not home, a parent of home, a root, a hidden
//     folder under home, not an existing folder);
//   - the caller is the person's own dashboard (trustFolderCaller), never the Hub, a viewer, a guide or an agent.
//
// Any other menu, even one with the word "trust" in it, keeps the one-time rule. The answer is the chat's own route (answer-prompt); a row sends the folder it
// drew and the server refuses the Yes when the screen now names another folder.
const (
	trustQuestionStart = "Quick safety check: Is this a project you created or one you trust?"
	trustNoLabel       = "No, exit"
	trustYesLabel      = "Yes, I trust this folder"
	trustFolderHeading = "Accessing workspace:"
	// trustQuestion2153 is Claude Code 2.1.353's whole question and the heading its folder line follows: no "Accessing workspace:" line (Beta Tester 1's capture, task #27949).
	// Codex's own "Trust this folder?" menu offers "Trust and continue", so the label checks keep it out.
	trustQuestion2153 = "Trust this folder?"
	// trustAgyQuestion is Antigravity CLI's exact folder-trust question (task #28085, Security condition 1): Yes first, No second, unnumbered, agy-only.
	trustAgyQuestion = "Do you trust the contents of this project?"
)

// trustPathMaxLines is the most lines a wrapped folder path is joined from: a longer one reads as a prefix, which is never the session's own folder, so no Yes is offered (fail closed).
const trustPathMaxLines = 8

// isFolderTrustMenu says whether s is Claude's folder-trust menu, by structure and not by the word trust.
func isFolderTrustMenu(s promptScreen) bool {
	return s.Unnumbered && !s.Multi && len(s.Options) == 2 &&
		normalizeLabel(s.Options[0].Label) == normalizeLabel(trustNoLabel) &&
		normalizeLabel(s.Options[1].Label) == normalizeLabel(trustYesLabel) &&
		(strings.HasPrefix(strings.TrimSpace(s.Question), trustQuestionStart) || strings.TrimSpace(s.Question) == trustQuestion2153)
}

// isAgyFolderTrustMenu says whether s is Antigravity CLI's (agy) folder-trust menu by exact structure:
// unnumbered, single-select, exactly 2 options in agy's order (Yes first, No second), exact question (task #28085).
func isAgyFolderTrustMenu(s promptScreen) bool {
	return s.Unnumbered && !s.Multi && len(s.Options) == 2 &&
		normalizeLabel(s.Options[0].Label) == normalizeLabel(trustYesLabel) &&
		normalizeLabel(s.Options[1].Label) == normalizeLabel(trustNoLabel) &&
		strings.TrimSpace(s.Question) == trustAgyQuestion
}

// isFolderTrustMenuFor gates each folder-trust menu structure strictly to its own agent type (Security condition 1).
func isFolderTrustMenuFor(agentType string, s promptScreen) bool {
	switch agentType {
	case at.Claude:
		return isFolderTrustMenu(s)
	case at.Agy:
		return isAgyFolderTrustMenu(s)
	default:
		return false
	}
}

// folderTrustPath is the folder the screen names under its heading, "Accessing workspace:" or 2.1.353's "Trust this folder?" (the next non-blank line, one line), "" when there is no such
// single line, or when the captured screen holds MORE than one heading of either kind (task #27949: a screen with both is no one menu): text printed before the menu (a startup hook, a program, a spoofed copy of the heading) must not choose the folder that is shown
// and checked (Security's MUST on #14110). The caller then also pins the path to the session's own recorded folder (trustOffered).
func folderTrustPath(screen string) string {
	p, _ := folderTrustPathCut(screen)
	return p
}

// folderTrustPathCut is folderTrustPath that also says whether the join stopped at the trustPathMaxLines cap with more path lines below it (#14586): such a path is a prefix, never the session's own
// folder, and the row says the name is too long to read instead of 'not the folder this agent was started in'. cut is only ever true with a non-empty path.
func folderTrustPathCut(screen string) (string, bool) {
	return folderTrustPathCutFor(screen, true)
}

// folderTrustPathCutFor reads the folder under a single heading. When allow2153 is false (agy, Security condition 2),
// ONLY the single "Accessing workspace:" heading is accepted; Claude 2.1.353's "Trust this folder?" heading is ignored.
func folderTrustPathCutFor(screen string, allow2153 bool) (string, bool) {
	lines := strings.Split(screen, "\n")
	atIdx := -1
	for i, l := range lines {
		t := strings.TrimSpace(l)
		if t == trustFolderHeading || (allow2153 && t == trustQuestion2153) {
			if atIdx >= 0 {
				return "", false
			}
			atIdx = i
		}
	}
	if atIdx < 0 {
		return "", false
	}
	for j := atIdx + 1; j < len(lines) && j <= atIdx+3; j++ {
		p := strings.TrimSpace(lines[j])
		if p == "" {
			continue
		}
		if notTrustPath(p) {
			return "", false
		}
		// A long folder wraps at the terminal's width (an agent whose terminal is narrow: one nobody has opened yet is at the launch width): the path goes on over the next lines up to the blank line
		// that ends it, at most trustPathMaxLines lines (a deep worktree under a narrow terminal wraps many times). The joined text is only ever COMPARED with the session's own recorded folder (trustOffered): a path that is not exactly that folder is never offered a Yes (#14560).
		cut := false
		for k := j + 1; k < len(lines); k++ {
			more := strings.TrimSpace(lines[k])
			if more == "" {
				break
			}
			if notTrustPath(more) {
				return "", false
			}
			if k >= j+trustPathMaxLines {
				cut = true // another path line below the cap: what is joined is only the start
				break
			}
			p += more
		}
		return p, cut
	}
	return "", false
}

// notTrustPath says a line under the heading is the menu's own words, not a folder: the question (older Claude or agy menu) or the warning (2.1.353's or agy's, when no folder line is drawn), or a control character.
func notTrustPath(l string) bool {
	if strings.HasPrefix(l, "Quick safety check") || strings.HasPrefix(l, "Files here can run code") ||
		strings.HasPrefix(l, trustAgyQuestion) || strings.HasPrefix(l, "Antigravity CLI ") {
		return true
	}
	for _, r := range l {
		if r < 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}

// markFolderTrust sets s.TrustFolder from the captured screen when s is Claude's folder-trust menu; the offer itself is decided per caller (trustOffered).
func markFolderTrust(screen string, s *promptScreen) {
	markFolderTrustFor(at.Claude, screen, s)
}

// markFolderTrustFor sets s.TrustFolder and s.trustAgent from the captured screen when s matches agentType's exact folder-trust menu.
func markFolderTrustFor(agentType, screen string, s *promptScreen) {
	switch agentType {
	case at.Claude:
		if isFolderTrustMenu(*s) {
			s.trustAgent = at.Claude
			s.TrustFolder, s.TrustCut = folderTrustPathCutFor(screen, true)
		}
	case at.Agy:
		if isAgyFolderTrustMenu(*s) {
			s.trustAgent = at.Agy
			s.TrustFolder, s.TrustCut = folderTrustPathCutFor(screen, false)
		}
	}
}

// sameFolder says whether two folders are the same after cleaning and link resolution; an empty or unresolvable one is never the same.
func sameFolder(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	ra, err := safefs.Resolve(filepath.Clean(a))
	if err != nil {
		return false
	}
	rb, err := safefs.Resolve(filepath.Clean(b))
	if err != nil {
		return false
	}
	return ra == rb
}

// trustOffered says whether the row may offer Yes for s to this caller: the menu is the folder-trust menu, its folder was read and is one Coral may trust, the folder is the live session's
// OWN recorded working directory or its worktree folder (what Coral knows, not what the terminal printed: Security's MUST on #14110), and the caller is the person's own dashboard.
func (h *SessionsHandler) trustOffered(r *http.Request, sessionID string, s promptScreen) bool {
	ok, _ := h.trustVerdict(r, sessionID, s)
	return ok
}

// trustVerdict is trustOffered with the reason there is no Yes, in plain words for the row (#14572): the one check that refused it, said once. The rule is the same; only what is said about a refusal is new.
// why is "" when the offer is made, and when s is not the folder-trust menu (nothing to say).
func (h *SessionsHandler) trustVerdict(r *http.Request, sessionID string, s promptScreen) (bool, string) {
	ok, why, _ := h.trustVerdictResolved(r, sessionID, s)
	return ok, why
}

// trustVerdictResolved is trustVerdict that also returns the canonical resolved folder path from foldertrust.Check when offered,
// so the Inbox can group agents by resolved folder AND agent type (Security condition 6, task #28085).
func (h *SessionsHandler) trustVerdictResolved(r *http.Request, sessionID string, s promptScreen) (bool, string, string) {
	if s.trustAgent != "" {
		if !isFolderTrustMenuFor(s.trustAgent, s) {
			return false, "", ""
		}
	} else if !isFolderTrustMenu(s) {
		return false, "", ""
	}
	switch {
	case !trustFolderCaller(r):
		return false, "Only the person at this computer's own dashboard can say Yes to this.", ""
	case s.TrustFolder == "":
		return false, "Coral could not read which folder this is from the screen.", ""
	case s.TrustCut:
		return false, "The folder name is too long to read from the screen.", ""
	case sessionID == "" || h.ss == nil:
		return false, "Coral cannot tell which agent this is.", ""
	}
	ls, err := h.ss.GetLiveSession(r.Context(), sessionID)
	if err != nil || ls == nil {
		return false, "Coral cannot find this agent's own folder to compare it with.", ""
	}
	if !isFolderTrustMenuFor(ls.AgentType, s) {
		return false, "", ""
	}
	own := sameFolder(s.TrustFolder, ls.WorkingDir) || (ls.WorktreePath != nil && sameFolder(s.TrustFolder, *ls.WorktreePath))
	if !own {
		return false, "The folder on the screen is not the one this agent was started in.", ""
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return false, "Coral could not check this folder.", ""
	}
	resolved, err := foldertrust.Check(s.TrustFolder, home, foldertrust.Ticked)
	if err != nil {
		if why := foldertrust.PlainReason(err); why != "" {
			return false, why, ""
		}
		return false, "Coral could not confirm this folder is safe to trust from here.", ""
	}
	return true, "", resolved
}

// isTrustYes is whether option opt of s is Claude's folder-trust menu's Yes.
func isTrustYes(s promptScreen, opt promptOption) bool {
	return isFolderTrustMenu(s) && normalizeLabel(opt.Label) == normalizeLabel(trustYesLabel)
}

// isTrustYesFor is whether option opt of s is agentType's folder-trust menu's Yes.
func isTrustYesFor(agentType string, s promptScreen, opt promptOption) bool {
	return isFolderTrustMenuFor(agentType, s) && normalizeLabel(opt.Label) == normalizeLabel(trustYesLabel)
}
