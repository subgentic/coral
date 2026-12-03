package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/jmoiron/sqlx"
)

// PinnedAgentsSetting is the agents a person pinned under their team's orchestrator (task #23895): a JSON list of {team, id} in the order they were
// pinned, written by the dashboard, so the pins hold across browsers, the Mac app and the phone and survive a restart of Coral. id is the agent's session id.
const PinnedAgentsSetting = "pinned_agents"

// carryPinnedAgentTx moves a pin from oldID to newID: a restart or resume gives the agent a new session id, and the agent stays pinned (as it keeps its place in
// the saved order, carrySessionOrderTx). Nothing changes when oldID is not pinned or the setting is not a JSON list of objects (it is the user's data: it is
// not rewritten); every other field of an entry is kept as it was.
func carryPinnedAgentTx(ctx context.Context, tx *sqlx.Tx, oldID, newID string) error {
	if oldID == "" || newID == "" || oldID == newID {
		return nil
	}
	var raw string
	switch err := tx.GetContext(ctx, &raw, "SELECT value FROM user_settings WHERE key = ?", PinnedAgentsSetting); {
	case errors.Is(err, sql.ErrNoRows):
		return nil
	case err != nil:
		return err
	}
	var saved []map[string]json.RawMessage
	if json.Unmarshal([]byte(raw), &saved) != nil {
		return nil
	}
	oldJSON, _ := json.Marshal(oldID)
	newJSON, _ := json.Marshal(newID)
	changed := false
	for _, e := range saved {
		if string(e["id"]) == string(oldJSON) {
			e["id"] = newJSON
			changed = true
		}
	}
	if !changed {
		return nil
	}
	out, err := json.Marshal(saved)
	if err != nil {
		return nil
	}
	_, err = tx.ExecContext(ctx, `UPDATE user_settings SET value = ? WHERE key = ?`, string(out), PinnedAgentsSetting)
	return err
}
