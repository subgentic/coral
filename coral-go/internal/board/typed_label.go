package board

import (
	"fmt"
	"strings"
	"unicode"
)

// typedLabelMax is the longest a label in a typed notice may be, in runes: a notice names a thing, and the reader looks it up for the rest.
const typedLabelMax = 80

// TypedLabel is a short piece of text someone else wrote (a task title, a subscriber's name, a board name) made fit to be TYPED into an
// agent's terminal as part of a notice (goal #7, #378). That terminal may not be the agent's CLI: an exited agent leaves a shell there,
// and a person can start another one (cmd, bash, PowerShell). So a label keeps only letters, digits, spaces and . , : _ - /; every
// other character, each one that a shell reads (quotes, $ ( ) ; & | < > ^ % ` { } [ ] @ # ! * ~ \ and the Unicode quotes and dashes
// PowerShell takes as ASCII ones), becomes a space. Spaces are collapsed, the ends trimmed, and a long label is cut at typedLabelMax
// runes with "...". "" stays "". The text itself is never lost: notices name the id, and coral-board shows the whole text.
func TypedLabel(s string) string {
	return typedOnly(s, ".,:_-/", typedLabelMax)
}

// TypedText is TypedLabel for a long line Coral composed around other people's words (the team health check, which quotes what agents
// said): the same characters, plus '#' so "#12" keeps naming a task, cut at typedTextMax runes. A typed line built with it must still
// start with one of the fixed openers (TypedOpeners), so the '#' never begins it.
func TypedText(s string) string {
	return typedOnly(s, ".,:_-/#", typedTextMax)
}

// typedTextMax is the longest a composed typed line's text may be, in runes (Security on goal #7): the health check's full text is for
// the board, the typed line only has to say what to look at.
const typedTextMax = 600

// TypedOpeners are the first words a typed notice may start with. None is a program, a cmdlet or an alias here (checked by the
// typed-notice census), and none is a label: in cmd.exe a line's first word is what runs, and in PowerShell a bare first word is a command.
var TypedOpeners = []string{"You", "[Task", "[Wait", "[Coral"}

// typedLetter is a letter a label keeps: upper, lower, title case and other letters (Lu, Ll, Lt, Lo), not the modifier letters (Lm),
// some of which Windows best-fits to ASCII punctuation (an apostrophe, a caret) when a console reads them (the coral-go-team's Security on #210).
func typedLetter(r rune) bool {
	return unicode.In(r, unicode.Lu, unicode.Ll, unicode.Lt, unicode.Lo)
}

// typedOnly keeps letters, digits and the extra characters, turns every other run into one space, trims the ends, and cuts at max runes
// with "..." (0: no cap).
func typedOnly(s, extra string, max int) string {
	var b strings.Builder
	b.Grow(len(s))
	space := true // drops leading spaces
	lastDigit := false
	n := 0
	rs := []rune(s)
	for i, r := range rs {
		keep := typedLetter(r) || unicode.IsDigit(r) || strings.ContainsRune(extra, r)
		if r == '%' && !space && lastDigit && !(i+1 < len(rs) && nameRune(rs[i+1])) {
			keep = true // a percentage: "2%" (#21501). A '%' anywhere else stays out: cmd.exe reads %NAME% as a variable, and "%s" or "%%" is no number. One followed by a name character ("1%A1%") stays out too: it would open a variable
		}
		if !keep {
			lastDigit = false
			if !space {
				b.WriteByte(' ')
				space = true
				n++ // the cap counts every rune written
			}
			continue
		}
		if max > 0 && n >= max {
			return strings.TrimRight(b.String(), " ") + "..."
		}
		b.WriteRune(r)
		space = false
		lastDigit = unicode.IsDigit(r)
		n++
	}
	return strings.TrimRight(b.String(), " ")
}

// nameRune reports whether r can sit in an environment variable name.
func nameRune(r rune) bool {
	return r == '_' || unicode.IsLetter(r) || unicode.IsDigit(r)
}

// typedOutputsMax is how many output names a typed claim nudge lists before it points to task detail for the rest: the nudge stays one short line.
const typedOutputsMax = 3

// TypedOutputs is the sentence a typed claim nudge names a task's required outputs in (task #25372; the assignment notice says the same with
// its own cleaning, #25351): " Required outputs, by exact name: a, b." A name is listed only when TypedLabel keeps it whole, since the nudge
// promises exact names and task complete matches them exactly; a name it would change, and any past the first typedOutputsMax, are left
// to coral-board task detail <id>, which prints them all with the command that completes the task. The pointer is unquoted: which names
// are dropped depends on their text, and a label may not change which shell characters the line has (the typed census). "" for a task that asks for none.
func TypedOutputs(taskID int64, names []string) string {
	var shown []string
	rest := 0
	for _, n := range names {
		if n == "" {
			continue
		}
		if len(shown) < typedOutputsMax && TypedLabel(n) == n {
			shown = append(shown, n)
		} else {
			rest++
		}
	}
	switch {
	case len(shown) == 0 && rest == 0:
		return ""
	case len(shown) == 0:
		return fmt.Sprintf(" It requires outputs: coral-board task detail %d names them exactly.", taskID)
	case rest == 0:
		return fmt.Sprintf(" Required outputs, by exact name: %s.", strings.Join(shown, ", "))
	}
	return fmt.Sprintf(" Required outputs, by exact name: %s, and %d more in coral-board task detail %d.", strings.Join(shown, ", "), rest, taskID)
}
