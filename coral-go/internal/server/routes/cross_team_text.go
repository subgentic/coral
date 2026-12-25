package routes

import (
	"fmt"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// The words of cross-team messaging (#5572, operator feedback: "these settings are all over the place"). ONE table, used by the API, the command line (which prints the API's
// message) and the dashboard, so the same refusal reads the same everywhere and always names the screen and the switch.
//
// Two audiences, kept apart on purpose (coral-hub's requirement 5, Security's condition 9):
//   - the person on THIS computer (the owner who can fix it) gets the precise reason and the screen: the texts below that name a team and the Messaging tab;
//   - a sender on ANOTHER Coral gets one answer for every refusal at the receiving door (relayedRefused*), because a precise one would tell it which teams exist
//     and what is switched off there.

// teamSettingsMessaging is where every cross-team switch is: Team settings, the Messaging tab.
const teamSettingsMessaging = "Team settings > Messaging"

// settingsCoralHub is where a Coral is connected to Coral Hub.
const settingsCoralHub = "Settings > Coral Hub and remote access"

// settingsNetworkHub is where the local lock "Let Coral Hub change cross-team settings" is (#5572, Security's condition 8).
const settingsNetworkHub = "Settings > Coral Hub and remote access"

// What a sender on another Coral is told, whatever the cause: no such team, unlinked, switched off, stale or nobody to tell. The status and the bytes are the same for all.
const (
	relayedRefusedStatus = 404
	relayedRefusedCode   = "not_found"
	relayedRefusedText   = "no such team"
)

// teamList joins quoted team names for a sentence: "a", "a and b".
func teamList(teams []string) string { return strings.Join(teams, " and ") }

// textCrossTeamOff is the refusal of a send from or to a team whose cross-team switch is off. teams are already quoted.
func textCrossTeamOff(teams []string) string {
	return fmt.Sprintf("Cross-team messaging is off on %s. Turn it on in %s.", teamList(teams), teamSettingsMessaging)
}

// textCrossTeamNotSet is the refusal of a send between two teams of this computer when a team's cross-team switch is on only by default (#11708): the default counts for a team on another computer through a team link, and
// between teams on this computer only the owner's own "on" does. teams are already quoted.
func textCrossTeamNotSet(teams []string) string {
	return fmt.Sprintf("Cross-team messaging is on only by default on %s, and between teams on this computer that does not count: ask the Operator to turn it on in %s.", teamList(teams), teamSettingsMessaging)
}

// textFilesNotSet is textCrossTeamNotSet for the files switch.
func textFilesNotSet(teams []string) string {
	return fmt.Sprintf("Sharing files with other teams is on only by default on %s, and between teams on this computer that does not count: ask the Operator to turn on Share files with teams on other computers in %s.", teamList(teams), teamSettingsMessaging)
}

// textFilesOff is the refusal of a send with files from or to a team that does not share files.
func textFilesOff(teams []string) string {
	return fmt.Sprintf("Sharing files with other teams is off on %s. Turn on Share files with teams on other computers in %s.", teamList(teams), teamSettingsMessaging)
}

// textFilesTurnedOffMidSend is the refusal when the switch went off while files were on their way.
func textFilesTurnedOffMidSend(team, which string) string {
	return fmt.Sprintf("Sharing files with other teams was turned off on %s while the files were being sent; %s was not sent and the message was not sent. Turn it on again in %s.", team, which, teamSettingsMessaging)
}

// textNotLinked is the refusal of a send from a Coral that is not connected to Coral Hub.
const textNotLinked = "This Coral is not connected to Coral Hub. Connect it in " + settingsCoralHub + "."

// textRelayUnsupported is the refusal when the hub has no relay.
const textRelayUnsupported = "Coral Hub does not relay messages (its relay is switched off, or the hub is too old)."

// textHubUnreachable is the refusal when Coral Hub cannot be reached.
const textHubUnreachable = "Could not reach Coral Hub. Retry with the same message_id."

// textNotFoundExplained is what the SENDING person reads when Coral Hub answers not_found (or the old target_refused): every cause looks the same, so the text names where to look
// at both ends and says nothing about which it was.
func textNotFoundExplained(address string) string {
	return fmt.Sprintf("%s was not found: there is no such team, or it is not linked to your team, or it is not taking messages. Check Team links in Coral Hub, and on the receiving team %s.", address, teamSettingsMessaging)
}

// textTargetOffline is the refusal when the other Coral is not connected to the hub.
const textTargetOffline = "The other Coral is offline. Try again later with the same message_id."

// textHubRefused is any other refusal from Coral Hub, by its plain code.
const textHubRefused = "Coral Hub refused the message; retry with the same message_id if it is temporary"

// textForHubRefusal is the sender-facing text for a plain code Coral Hub answered.
func textForHubRefusal(code, address string) string {
	switch {
	case code == "not_found" || strings.HasPrefix(code, "target_refused"):
		return textNotFoundExplained(address)
	case code == "target_offline":
		return textTargetOffline
	}
	return textHubRefused
}

// The owner's status line on the Messaging tab (#5572): the state decides the dot and the button, the text is said as it is. Order of precedence: old, off, stale, waiting, ready.
const (
	statusReady   = "ready"
	statusOff     = "off"
	statusWaiting = "waiting"
	statusStale   = "stale"
	statusOld     = "old"
)

// crossTeamStatus is the state and the words for the owner of a team.
type crossTeamStatus struct {
	State string `json:"state"`
	Text  string `json:"text"`
}

// statusFor names where a team stands. linkable is false for a team made before Coral Hub links existed; linked is how many teams on other Corals can message it; stale says the links
// are paused because Coral Hub has not been heard from (never true before links are kept fresh, #5572 patch 2); heard is when it last was, already in words ("today 15:04", "21 Oct 15:04").
func statusFor(linkable, on bool, linked int, stale bool, heard string) crossTeamStatus {
	switch {
	case !linkable:
		return crossTeamStatus{statusOld, "This team was made before Coral Hub links existed, so it cannot use the relay."}
	case !on:
		return crossTeamStatus{statusOff, "Cross-team messaging is off for this team. Turn it on in " + teamSettingsMessaging + "."}
	case stale:
		text := "Waiting for Coral Hub: messages from other teams are refused until this computer reconnects."
		if heard != "" {
			text += " Last heard from Coral Hub " + heard + "."
		}
		return crossTeamStatus{statusStale, text + " Check the connection in " + settingsCoralHub + "."}
	case linked == 0:
		return crossTeamStatus{statusWaiting, "No team on another Coral is linked to this team yet."}
	case linked == 1:
		return crossTeamStatus{statusReady, "1 team on another Coral can message this team."}
	}
	return crossTeamStatus{statusReady, fmt.Sprintf("%d teams on other Corals can message this team.", linked)}
}

// heardWords says when Coral Hub was last heard from, in the owner's time: "today 15:04" on the same day as now, "21 Oct 15:04" otherwise; "" when never.
func heardWords(t, now time.Time) string {
	if t.IsZero() {
		return ""
	}
	t, now = t.Local(), now.Local()
	if t.YearDay() == now.YearDay() && t.Year() == now.Year() {
		return "today " + t.Format("15:04")
	}
	if t.Year() != now.Year() {
		return t.Format("2 Jan 2006 15:04")
	}
	return t.Format("2 Jan 15:04")
}

// The Coral Hub owner's switch routes (#5572): refusals toward the hub, and the notice a team reads when its switch was changed. The notice is a fixed template; the only variable parts are the
// validated hub user (hub-user-<8 hex>) and the two switch names, never a label or a word from the hub.
const (
	textHubSwitchOwnerOnly   = routekit.TextHubSwitchOwnerOnly // in the owner refusals table (routekit/hub_owner.go)
	textHubSwitchRateLimited = "Too many changes of this team's cross-team switches from Coral Hub; try again in a minute."
	textHubSwitchNoBody      = "These routes take no body and no query."
	textHubChangesOff        = "Coral Hub may not change cross-team settings on this computer: it is turned off in " + settingsNetworkHub + "."
	textHubSwitchNotRecorded = "The change could not be recorded, so nothing was changed."
)

// textHubSwitchNotice is the board notice for one request of Coral Hub's owner: what was asked, and whether it changed anything.
func textHubSwitchNotice(hubUser string, files, on, changed bool) string {
	what := "cross-team messaging"
	if files {
		what = "file sharing with other teams"
	}
	state := "off"
	if on {
		state = "on"
	}
	if !changed {
		return "Coral Hub's owner (" + hubUser + ") asked to turn " + what + " " + state + " for this team; it already was " + state + ". See " + teamSettingsMessaging + "."
	}
	return "Coral Hub's owner (" + hubUser + ") turned " + what + " " + state + " for this team. See " + teamSettingsMessaging + "."
}

// textHubSettingsNotice is the board's notice of a change Coral Hub's owner made through the settings route to something that is not a switch (the list of who may message the team, the servers it accepts): fixed words,
// the validated hub user and never any value (#7329).
func textHubSettingsNotice(hubUser string, what string) string {
	return "Coral Hub's owner (" + hubUser + ") changed " + what + " for this team. See " + teamSettingsMessaging + "."
}

// textCollabSettingsNotice is the board's notice of a goal rule a server collaborator changed (task #29428): it names them by their own id and says they are not the Operator.
func textCollabSettingsNotice(collabID string, what string) string {
	return "A server collaborator, a person the owner invited and not the Operator (collab:" + collabID + "), changed " + what + " for this team. See " + teamSettingsMessaging + "."
}

// joinRefusals is one refusal sentence for a send some teams of which are on only by default (unset) and some off.
func joinRefusals(notSet func([]string) string, unset []string, off func([]string) string, offTeams []string) string {
	var parts []string
	if len(unset) > 0 {
		parts = append(parts, notSet(unset))
	}
	if len(offTeams) > 0 {
		parts = append(parts, off(offTeams))
	}
	return strings.Join(parts, " ")
}
