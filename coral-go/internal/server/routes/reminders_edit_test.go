package routes

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Walk 4 (task #23336): PATCH /api/reminders/{id} answered 405. It changes the text, the time and the wake setting in place, keeps the id, and checks what it is given as a new reminder is checked.
func TestAReminderIsEditedInPlaceKeepingItsId(t *testing.T) {
	rr := newRemRig(t)
	ctx := context.Background()
	code, out := rr.once("person", "Dev", "Check the pier lamps", time.Hour)
	require.Equal(t, 201, code, out)
	rid := id64(out)
	path := fmt.Sprintf("/api/reminders/%d", rid)

	code, out = rr.call("PATCH", path, "person", map[string]any{"text": "Check the east pier lamps", "no_wake": true})
	require.Equal(t, 200, code, out)
	assert.EqualValues(t, rid, id64(out), "the id stays")
	assert.Equal(t, "Check the east pier lamps", out["instruction"])
	assert.Equal(t, false, out["wake_if_asleep"], "no_wake true: it will not wake the agent")

	code, out = rr.call("PATCH", path, "person", map[string]any{"kind": "once", "at": rr.at(3 * time.Hour), "timezone": "UTC"})
	require.Equal(t, 200, code, out)
	assert.Equal(t, rr.at(3*time.Hour), out["at"])
	assert.Equal(t, "Check the east pier lamps", out["instruction"], "what was not sent is kept")

	code, out = rr.call("PATCH", path, "person", map[string]any{"no_wake": false})
	require.Equal(t, 200, code, out)
	assert.Equal(t, true, out["wake_if_asleep"])
	check, err := rr.ch.sched.ChiefCheck(ctx, rid)
	require.NoError(t, err)
	assert.EqualValues(t, 4, check.Revision, "the create and three edits made four revisions")
}

func TestAReminderEditIsCheckedLikeANewOne(t *testing.T) {
	rr := newRemRig(t)
	code, out := rr.once("person", "Dev", "Check", time.Hour)
	require.Equal(t, 201, code, out)
	path := fmt.Sprintf("/api/reminders/%d", id64(out))
	for name, body := range map[string]map[string]any{
		"empty text":       {"text": "  "},
		"a time passed":    {"kind": "once", "at": rr.at(-time.Hour), "timezone": "UTC"},
		"too far ahead":    {"kind": "once", "at": rr.now.AddDate(2, 0, 0).Format("2006-01-02T15:04"), "timezone": "UTC"},
		"a time no kind":   {"at": rr.at(2 * time.Hour)},
		"an unknown kind":  {"kind": "hourly"},
		"a secret in text": {"text": "password=yellow-test-value"},
	} {
		code, out := rr.call("PATCH", path, "person", body)
		assert.Equal(t, 400, code, "%s: %v", name, out)
	}
	code, _ = rr.call("PATCH", path, "person", map[string]any{"bogus": 1})
	assert.Equal(t, 400, code, "an unknown field")
	_, out = rr.call("GET", path, "person", nil)
	assert.Equal(t, "Check", out["instruction"], "nothing refused changed it")
}

func TestWhoMayEditAReminder(t *testing.T) {
	rr := newRemRig(t)
	_, own := rr.once("agent:1", "", "Mine", time.Hour)
	ownPath := fmt.Sprintf("/api/reminders/%d", id64(own))
	code, _ := rr.call("PATCH", ownPath, "agent:2", map[string]any{"text": "x"})
	assert.Equal(t, 404, code, "not another member's")
	code, _ = rr.call("PATCH", ownPath, "agent:1", map[string]any{"text": "Mine, changed"})
	assert.Equal(t, 200, code, "an agent edits its own")
	code, _ = rr.call("PATCH", ownPath, "", map[string]any{"text": "x"})
	assert.NotEqual(t, 200, code, "nobody")

	_, theirs := rr.once("person", "Dev", "Set by the Operator", time.Hour)
	code, out := rr.call("PATCH", fmt.Sprintf("/api/reminders/%d", id64(theirs)), "agent:1", map[string]any{"text": "x"})
	assert.Equal(t, 403, code, "an agent cannot edit what the Operator set: %v", out)
	code, _ = rr.call("PATCH", "/api/reminders/99999", "person", map[string]any{"text": "x"})
	assert.Equal(t, 404, code)
}

func TestAnAgentsEditCannotRepeatMoreOftenThanItsOwnReminderMay(t *testing.T) {
	rr := newRemRig(t)
	_, own := rr.call("POST", "/api/reminders", "agent:1", map[string]any{"text": "Poll", "kind": "every", "every_minutes": 15, "timezone": "UTC"})
	code, out := rr.call("PATCH", fmt.Sprintf("/api/reminders/%d", id64(own)), "agent:1", map[string]any{"kind": "every", "every_minutes": 3, "timezone": "UTC"})
	assert.Equal(t, 400, code, out)
	code, out = rr.call("PATCH", fmt.Sprintf("/api/reminders/%d", id64(own)), "agent:1", map[string]any{"kind": "every", "every_minutes": 5, "timezone": "UTC"})
	assert.Equal(t, 200, code, "5 minutes is now the agent's floor (task #29062): %v", out)
}

// Task #23336: each reminder says when it is next due (UTC), so the page can show it; null once it is cancelled.
func TestAReminderSaysWhenItIsNextDue(t *testing.T) {
	rr := newRemRig(t)
	code, out := rr.once("person", "Dev", "Check the pier lamps", 2*time.Hour)
	require.Equal(t, 201, code, out)
	path := fmt.Sprintf("/api/reminders/%d", id64(out))
	_, one := rr.call("GET", path, "person", nil)
	assert.Equal(t, rr.now.Add(2*time.Hour).UTC().Format("2006-01-02T15:04")+":00Z", one["next_at"], "a one-time reminder is due at its time")

	code, out = rr.call("PATCH", path, "person", map[string]any{"kind": "daily", "at": "09:30", "timezone": "UTC"})
	require.Equal(t, 200, code, out)
	next, ok := out["next_at"].(string)
	require.True(t, ok, "a daily reminder has a next time: %v", out)
	at, err := time.Parse(time.RFC3339, next)
	require.NoError(t, err)
	assert.Equal(t, "09:30", at.UTC().Format("15:04"))
	assert.True(t, at.After(time.Now()), "and it is ahead")

	code, _ = rr.call("DELETE", path, "person", nil)
	require.Equal(t, 200, code)
	_, out = rr.call("GET", path, "person", nil)
	assert.Nil(t, out["next_at"], "a cancelled reminder has no next time")
}
