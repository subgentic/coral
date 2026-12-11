package board

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"github.com/jmoiron/sqlx"
	"log"
	"strings"
)

// The task list (GET /api/board/{b}/tasks) reads eight facts of each task's workflow: its outcome, who did the work, whether a review was requested, the reviewers of the newest round, the review's areas, whether it
// waits in the pool, how many reviewers it wants and how many distinct artifacts its results hold. It took them with json_extract and json_each over the stored document, which SQLite parses again for every
// one: about 2 ms of the 4 ms the row query took for a page of 200 open tasks, and the artifact count read every document a second time (#9554, #9556). They are columns of task_workflows now (lst_*), and the
// list reads columns only.
//
// The columns are derived data, kept in step by triggers on task_workflows (so any writer of any version leaves them right, as board_message_counts does, #9503), and every open re-derives the rows that
// have none yet and repairs and logs the rows whose columns disagree with their document, so a drift cannot last past a restart. lst_state is 0 for a row not derived yet and 1 once it is; a document that is
// not valid JSON is derived as the defaults (the list used to fail on it).

// listFactCols are the columns, with their definitions and the default of a document that is not valid JSON.
var listFactCols = []struct{ name, def, none string }{
	{"lst_outcome", "TEXT NOT NULL DEFAULT ''", "''"},
	{"lst_author", "TEXT NOT NULL DEFAULT ''", "''"},
	{"lst_review_requested", "INTEGER NOT NULL DEFAULT 0", "0"},
	{"lst_reviewers", "TEXT NOT NULL DEFAULT '[]'", "'[]'"},
	{"lst_review_areas", "TEXT NOT NULL DEFAULT '[]'", "'[]'"},
	{"lst_in_pool", "INTEGER NOT NULL DEFAULT 0", "0"},
	{"lst_wanted", "INTEGER NOT NULL DEFAULT 0", "0"},
	{"lst_artifacts", "INTEGER NOT NULL DEFAULT 0", "0"},
	{"lst_art_refs", "TEXT NOT NULL DEFAULT ''", "''"}, // the artifact references the team artifacts list reads, as one small object (#9594)
	{"lst_parent", "INTEGER NOT NULL DEFAULT 0", "0"},  // the task this one is a follow-up of (0: none): task detail lists a task's follow-ups from it (#9560)
}

// listFactExprs are the expressions of the columns over a document d (a column or NEW.data), in listFactCols order. The artifact count is the distinct stored objects and links of the completion's and the
// review's artifacts, each once, and a piece of inline content once for its place (countDistinctArtifacts, the Go twin the oracle test compares it with).
func listFactExprs(d string) []string {
	uris := `(SELECT COUNT(DISTINCT u) FROM (SELECT json_extract(a.value, '$.uri') AS u FROM json_each(` + d + `, '$.artifacts') a UNION ALL SELECT json_extract(a.value, '$.uri') FROM json_each(` + d + `, '$.completion_review.artifacts') a) WHERE COALESCE(u, '') != '')`
	inline := func(path string) string {
		return `(SELECT COUNT(*) FROM json_each(` + d + `, '` + path + `') a WHERE COALESCE(json_extract(a.value, '$.uri'), '') = '' AND COALESCE(json_extract(a.value, '$.content'), '') != '')`
	}
	return []string{
		`COALESCE(json_extract(` + d + `, '$.outcome'), '')`,
		`COALESCE(json_extract(` + d + `, '$.original_author'), '')`,
		`COALESCE(json_type(` + d + `, '$.completion_review') = 'object', 0)`,
		`COALESCE((SELECT json_group_array(json_extract(v.value, '$.reviewer')) FROM json_each(` + d + `, '$.review_rounds[#-1].reviewers') v WHERE v.type = 'object'), '[]')`,
		`COALESCE(json_extract(` + d + `, '$.review_areas'), '[]')`,
		`CASE WHEN COALESCE(json_extract(` + d + `, '$.review_in_pool'), 0) = 1 THEN 1 ELSE 0 END`,
		`COALESCE(json_extract(` + d + `, '$.reviewers_wanted'), 0)`,
		`CASE WHEN ` + d + ` LIKE '%` + artifactsMark + `%' THEN ` + uris + ` + ` + inline("$.artifacts") + ` + ` + inline("$.completion_review.artifacts") + ` ELSE 0 END`, // a document without the mark (most tasks) holds no artifact row: the text test is cheaper than the two walks (the same mark has_artifacts uses)
		artRefs(d),
		`COALESCE(json_extract(` + d + `, '$.parent_task_id'), 0)`,
	}
}

// listFactAssign is "lst_outcome = <expr>, ..., lst_state = 1" over d, each expression guarded by json_valid(d) so an invalid document is the defaults.
func listFactAssign(d string) string {
	exprs := listFactExprs(d)
	parts := make([]string, 0, len(exprs)+1)
	for i, c := range listFactCols {
		parts = append(parts, fmt.Sprintf("%s = CASE WHEN json_valid(%s) THEN %s ELSE %s END", c.name, d, exprs[i], c.none))
	}
	return strings.Join(parts, ", ") + ", lst_state = 1"
}

// listFactDiffers is true for a row whose columns are not what its document says (or that has none yet).
func listFactDiffers() string {
	exprs := listFactExprs("data")
	parts := []string{"lst_state = 0"}
	for i, c := range listFactCols {
		parts = append(parts, fmt.Sprintf("%s IS NOT CASE WHEN json_valid(data) THEN %s ELSE %s END", c.name, exprs[i], c.none))
	}
	return strings.Join(parts, " OR ")
}

// listFactDerivation names the derivation the columns above are made by: it is the hash of the column definitions, their expressions and the triggers' text (listFactDerivationOf), written to
// board_derivations once the rows are derived. TestListFactDerivationIsPinned fails when the code changes the derivation without this being updated, which is the reminder to bump it: a changed
// expression is the one case where rows already derived must be derived again.
const listFactDerivation = "eae5b4cb650f778f"

const listFactTriggerNames = `'task_workflows_lst_ai', 'task_workflows_lst_au'`

// listFactTriggerSQL is the two triggers' statements over NEW.data.
func listFactTriggerSQL() []string {
	out := []string{}
	for _, t := range []struct{ name, event string }{{"task_workflows_lst_ai", "AFTER INSERT ON task_workflows"}, {"task_workflows_lst_au", "AFTER UPDATE OF data ON task_workflows"}} {
		out = append(out, `CREATE TRIGGER IF NOT EXISTS `+t.name+` `+t.event+` BEGIN UPDATE task_workflows SET `+listFactAssign("NEW.data")+` WHERE task_id = NEW.task_id; END`)
	}
	return out
}

// listFactDerivationOf is the hash of what derives the columns.
func listFactDerivationOf() string {
	h := sha256.New()
	for _, c := range listFactCols {
		fmt.Fprintf(h, "%s|%s|%s\n", c.name, c.def, c.none)
	}
	fmt.Fprintln(h, listFactAssign("data"))
	for _, q := range listFactTriggerSQL() {
		fmt.Fprintln(h, q)
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// ensureWorkflowListFacts adds the columns and the triggers and keeps the rows right. The triggers keep every row right for any writer of any version, so the full check (derive the rows that have none, re-derive and
// log the rows that disagree with their document: ten JSON walks over every stored document, 70 ms on 5,000 workflows and 600 ms on 50,000, #9601) runs only when something could have left a row wrong: the stored
// derivation is not this code's (a first open, an upgrade, a changed expression), a trigger is missing (a database a binary without them wrote to, or a manual edit of the schema) or a row has no facts yet. Every other open
// costs three small reads. All in one transaction, so no write lands between the check and the triggers being in place.
func (s *Store) ensureWorkflowListFacts(ctx context.Context) error {
	return s.inTx(ctx, func(tx *sqlx.Tx) error {
		if _, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS board_derivations (name TEXT PRIMARY KEY, version TEXT NOT NULL) WITHOUT ROWID`); err != nil {
			return err
		}
		cols := append([]struct{ name, def, none string }{{"lst_state", "INTEGER NOT NULL DEFAULT 0", "0"}}, listFactCols...)
		for _, c := range cols {
			var n int
			if err := tx.GetContext(ctx, &n, `SELECT COUNT(*) FROM pragma_table_info('task_workflows') WHERE name = ?`, c.name); err != nil {
				return err
			}
			if n == 0 {
				if _, err := tx.ExecContext(ctx, `ALTER TABLE task_workflows ADD COLUMN `+c.name+` `+c.def); err != nil {
					return err
				}
			}
		}
		var stored string
		if err := tx.GetContext(ctx, &stored, `SELECT COALESCE((SELECT version FROM board_derivations WHERE name = 'task_workflows_list_facts'), '')`); err != nil {
			return err
		}
		// the rows with no facts yet are a partial index: any writer of any version keeps it, so the check below is one index probe, not a read of every row's document (#25669)
		if _, err := tx.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_task_workflows_lst_pending ON task_workflows(task_id) WHERE lst_state = 0`); err != nil {
			return err
		}
		var triggers, fresh int
		if err := tx.GetContext(ctx, &triggers, `SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name IN (`+listFactTriggerNames+`)`); err != nil {
			return err
		}
		if err := tx.GetContext(ctx, &fresh, `SELECT COUNT(*) FROM task_workflows WHERE lst_state = 0`); err != nil {
			return err
		}
		if stored != listFactDerivation || triggers != len(listFactTriggerSQL()) || fresh > 0 {
			if fresh > 0 {
				if _, err := tx.ExecContext(ctx, `UPDATE task_workflows SET `+listFactAssign("data")+` WHERE lst_state = 0`); err != nil {
					return err
				}
			}
			res, err := tx.ExecContext(ctx, `UPDATE task_workflows SET `+listFactAssign("data")+` WHERE `+listFactDiffers())
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n > 0 {
				log.Printf("board: re-derived the task list facts of %d task workflow(s): they did not match the stored documents", n)
			}
		}
		// the follow-ups of a task are the rows with its id here: a partial index of the few follow-ups, so task detail does not walk every workflow (#9560)
		if _, err := tx.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_task_workflows_parent ON task_workflows(lst_parent) WHERE lst_parent > 0`); err != nil {
			return err
		}
		if stored != listFactDerivation {
			// CREATE TRIGGER IF NOT EXISTS keeps a trigger of the same name whatever its body: after a changed derivation the old triggers would derive every later write by the old expressions for good
			for _, name := range []string{"task_workflows_lst_ai", "task_workflows_lst_au"} {
				if _, err := tx.ExecContext(ctx, `DROP TRIGGER IF EXISTS `+name); err != nil {
					return err
				}
			}
		}
		for _, q := range listFactTriggerSQL() {
			if _, err := tx.ExecContext(ctx, q); err != nil {
				return err
			}
		}
		if stored != listFactDerivation {
			if _, err := tx.ExecContext(ctx, `INSERT INTO board_derivations (name, version) VALUES ('task_workflows_list_facts', ?) ON CONFLICT (name) DO UPDATE SET version = excluded.version`, listFactDerivation); err != nil {
				return err
			}
		}

		return nil
	})
}

// artRefs is the expression of lst_art_refs over a document d: exactly what the team artifacts read takes from a workflow (the completion's artifacts, and the review's submitter, time and artifacts), empty for a
// document without the artifacts mark. The list used to select and decode the whole document (about 800 bytes) for these.
func artRefs(d string) string {
	return `CASE WHEN ` + d + ` LIKE '%` + artifactsMark + `%' THEN json_object('artifacts', json_extract(` + d + `, '$.artifacts'), 'completion_review', CASE WHEN json_type(` + d + `, '$.completion_review') = 'object' THEN json_object('submitted_by', json_extract(` + d + `, '$.completion_review.submitted_by'), 'submitted_at', json_extract(` + d + `, '$.completion_review.submitted_at'), 'artifacts', json_extract(` + d + `, '$.completion_review.artifacts')) END) ELSE '' END`
}
