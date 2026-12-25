package routes

import (
	"strings"

	"github.com/subgentic/coral/internal/board"
	setreg "github.com/subgentic/coral/internal/settings"
)

// A server collaborator's read of a team's lifecycle log ("server_collab_governance/1", task #29428). The log says what agents did to the team's agents: who woke, slept, stopped or started whom.
// A collaborator reads it with two things left out:
//
//  1. The Operator's own Chief team (the setting chief_team, by the board's id or its label): its log is refused, and a row of another team that names it is dropped. Chief is the owner's private
//     assistant and is not a collaborator's anywhere else either (/api/chief is never stamped for them). When the settings or the board cannot be read, Coral cannot tell which team that is, and a
//     collaborator gets nothing.
//  2. Every row's note: free text (an error's words, which may hold a path or a command). The kind, the actor, the target's name, the status and the time stay; none of them is prompt text.

// collabLifecycleScope decides a collaborator's read of project's log: refused is true for the Chief team's own log and whenever the settings or the board cannot be read; chief is the recorded
// Chief team ("" when none), for collabLifecycleRows. labelOf is the board's label by its id.
func collabLifecycleScope(settings map[string]string, settingsErr error, project string, labelOf func(id string) (string, error)) (chief string, refused bool) {
	if settingsErr != nil || settings == nil {
		return "", true
	}
	chief = strings.TrimSpace(setreg.Text(settings, "chief_team"))
	if chief == "" {
		return "", false
	}
	if sameTeamName(project, chief) {
		return chief, true
	}
	label, err := labelOf(project)
	if err != nil || sameTeamName(label, chief) {
		return chief, true
	}
	return chief, false
}

// collabLifecycleRows is rows as a collaborator reads them: no row that names the Chief team, and no notes.
func collabLifecycleRows(rows []board.LifecycleEntry, chief string) []board.LifecycleEntry {
	out := make([]board.LifecycleEntry, 0, len(rows))
	for _, row := range rows {
		if chief != "" && (sameTeamName(row.Target, chief) || sameTeamName(row.Project, chief)) {
			continue
		}
		row.Note = ""
		out = append(out, row)
	}
	return out
}

func sameTeamName(a, b string) bool {
	a, b = strings.TrimSpace(a), strings.TrimSpace(b)
	return a != "" && strings.EqualFold(a, b)
}
