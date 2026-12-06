package store

import (
	"context"
	"testing"
)

// Task #24634: every query of the sessions file's signatures runs on a current file (a kind left out would put its list back on the old timer).
func TestInboxSignaturesReadEveryKind(t *testing.T) {
	db := openTestDB(t)
	got := db.InboxSignatures(context.Background())
	for _, q := range inboxSignatureQueries {
		if _, ok := got[q.kind]; !ok {
			t.Errorf("no %s signature: its query fails on a current file", q.kind)
		}
	}
}
