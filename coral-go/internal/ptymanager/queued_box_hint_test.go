package ptymanager

import "testing"

// #22872: Claude's box holds "Press up to edit queued messages" while it holds a message in its queue: a hint, not a draft; a person's own text that starts like it, with more, is still a draft's text only when it differs.
func TestQueuedBoxHintIsAPlaceholder(t *testing.T) {
	if !boxPlaceholder("Press up to edit queued messages") {
		t.Error("the queued-messages hint is a placeholder, not a draft")
	}
	if boxPlaceholder("Press the button") {
		t.Error("a person's own text is a draft")
	}
}
