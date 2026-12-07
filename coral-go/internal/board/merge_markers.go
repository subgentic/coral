package board

import (
	"context"
	"encoding/json"
)

// MergeMarker is evidence supplied by a verified mover. It records an observation;
// recording it never runs a deploy or changes a batch's test result.
type MergeMarker struct {
	Commit string `json:"commit"`
	Ref    string `json:"ref,omitempty"`
	Who    string `json:"who"`
	At     string `json:"at"`
}

// RecordMergeMarker replaces just this marker in the definition atomically. Existing
// definitions and batches need no migration; queues without markers read as before.
func (s *Store) RecordMergeMarker(ctx context.Context, id int64, name string, m MergeMarker) error {
	if !stageKeyRe.MatchString(name) {
		return invalidQueue("invalid marker name")
	}
	data, err := json.Marshal(m)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `UPDATE merge_queues SET definition=json_set(definition, ?, json(?)), updated_at=? WHERE id=?`, "$.markers."+name, string(data), nowUTC(), id)
	return err
}
