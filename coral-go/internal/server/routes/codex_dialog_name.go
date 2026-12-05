package routes

import "strings"

// A Codex dialog at launch is drawn as a paragraph that wraps over several lines. Read off the screen, its question can come out as the paragraph's last
// wrapped words ("this folder.") with the rest above it, which is what the agent's chat card and its row showed (task #24510, beta walk #24473). For the
// dialog a new user meets first, folder trust, the card is headed with the dialog's name in plain words and shows the whole text under it; the options, the answer
// check (AskID is the screen's own) and every other dialog are as they were.

// codexDialogName is the plain name of the Codex dialog on the screen, or "" for any other.
func codexDialogName(s promptScreen) string {
	text := strings.ToLower(strings.Join(strings.Fields(s.Title+" "+s.Target+" "+s.context+" "+s.Question), " "))
	if !strings.Contains(text, "trust this folder") && !strings.Contains(text, "trust the contents of this directory") {
		return ""
	}
	// The dialog's own first option, so a request that only quotes the words (a command an agent wants to run) keeps its own heading.
	if len(s.Options) == 0 {
		return ""
	}
	switch strings.ToLower(strings.TrimSpace(s.Options[0].Label)) {
	case "trust and continue", "yes, continue":
		return "Codex asks: trust this folder?"
	}
	return ""
}

// namedCodexDialog heads a Codex dialog codexDialogName knows with its name, and puts its whole text (the lines above the question and the question)
// where the card shows what is asked.
func namedCodexDialog(s promptScreen) promptScreen {
	name := codexDialogName(s)
	if name == "" {
		return s
	}
	var parts []string
	for _, p := range []string{s.Target, s.Question} {
		if p = strings.TrimSpace(p); p != "" {
			parts = append(parts, p)
		}
	}
	s.Target, s.Title, s.Question = strings.Join(parts, " "), "", name
	return s
}
