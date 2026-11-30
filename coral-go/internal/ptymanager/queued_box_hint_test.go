package ptymanager

import "testing"

// #22872: Claude's box holds "Press up to edit queued messages" while it holds a message in its queue: a hint, not a draft; matched whole: a draft that starts with it and goes on is a person's text.
func TestQueuedBoxHintIsAPlaceholder(t *testing.T) {
	if !boxPlaceholder("Press up to edit queued messages") {
		t.Error("the queued-messages hint is a placeholder, not a draft")
	}
	if boxPlaceholder("Press up to edit queued messages and then send the report") {
		t.Error("a draft that begins with the hint is a person's text, not the hint")
	}
	if boxPlaceholder("Press the button") {
		t.Error("a person's own text is a draft")
	}
}
