package ptymanager

import "time"

// boxState names what the send gate makes of an agent's input box, for the screen tests: liveBoxState asks the same functions AutomatedInput.look does (#28937).
type boxState int

const (
	boxUnknown boxState = iota // no input box on screen (a prompt, or output in the way)
	boxEmpty                   // empty, or the agent's placeholder
	boxOurs                    // exactly the text Coral typed last, or the placeholder for its long paste
	boxOther                   // something else: a person's draft, or text Coral can't place
)

// liveBoxState is look's verdict on screen's box, when Coral has just pasted text.
func liveBoxState(screen, text string) boxState {
	box, ok := inputBoxText(screen)
	switch now := time.Now(); {
	case !ok:
		return boxUnknown
	case emptyBox(box, false):
		return boxEmpty
	case ownBox(box, typedMemo{text: squeeze(text), paste: true, at: now}, now):
		return boxOurs
	}
	return boxOther
}
