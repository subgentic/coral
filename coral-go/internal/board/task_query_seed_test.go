package board

import (
	"fmt"
	"github.com/stretchr/testify/require"
	"math/rand"
	"strings"
	"testing"
	"time"
)

// Shared by the task query tests: seeded boards and random valid queries (kept from the #4599 parity tests removed in #27571).

var qtOracleTimes = []string{"2026-10-01T09:00:00Z", "2026-10-01T09:00:00Z", "2026-10-02T10:30:00Z", "2026-10-03T08:15:00Z", "2026-10-03T08:15:00Z", "2026-10-05T12:00:00Z", "2026-10-07T18:45:00Z"}

// qtOracleBoards: team (verEnv's), two labelled boards, one with an empty label, and one with no row at all.
var qtOracleBoards = []string{"team", "b-one", "b-two", "b-empty", "b-none"}

var qtOracleNames = []string{"lead", "worker", "rev1", "rev2", "ops", "o'brien"}

// seedTaskQueryOracle fills a board for the oracle.
func seedTaskQueryOracle(t *testing.T, rng *rand.Rand) *verEnv {
	t.Helper()
	e := newVerEnv(t)
	art := []TaskArtifact{{Name: "report", Content: "x"}}
	e.done("plain", "success", nil, nil)
	e.done("evidence", "success", art, nil)
	e.done("failed", "failed", art, nil)
	e.reviewed("reviewed", art, "rev1")
	e.done("attested", "success", art, &CreateTaskOpts{Workflow: TaskWorkflow{CompletionGates: reportGate}})
	e.done("checked", "success", art, &CreateTaskOpts{Workflow: TaskWorkflow{CompletionGates: checkGate}})
	var blobs []string
	require.NoError(t, e.s.db.SelectContext(e.ctx, &blobs, `SELECT data FROM task_workflows ORDER BY task_id`))
	require.NotEmpty(t, blobs)
	blobs = append(blobs, `{"instructions": 7}`) // JSON the filters read, but not a workflow Go can decode: no state
	for id, label := range map[string]string{"b-one": "Board One", "b-two": "Board Two", "b-empty": ""} {
		_, err := e.s.db.ExecContext(e.ctx, `INSERT INTO boards (id, label, created_at) VALUES (?, ?, ?)`, id, label, qtOracleTimes[0])
		require.NoError(t, err)
	}
	opt := func(p float64, vals []string) any {
		if rng.Float64() < p {
			return nil
		}
		return vals[rng.Intn(len(vals))]
	}
	day := 24 * time.Hour
	for i := 0; i < 120+rng.Intn(60); i++ {
		status := taskStatuses[rng.Intn(len(taskStatuses))]
		if rng.Intn(5) < 2 {
			status = "completed"
		}
		var parkedReason, parkedUntil any
		switch rng.Intn(4) {
		case 0:
			parkedReason = "waiting"
		case 1:
			parkedReason, parkedUntil = "later", time.Now().Add(day).UTC().Format(time.RFC3339)
		case 2:
			parkedReason, parkedUntil = "was", time.Now().Add(-day).UTC().Format(time.RFC3339)
		}
		res, err := e.s.db.ExecContext(e.ctx, `INSERT INTO board_tasks (board_id, title, body, status, priority, created_by, assigned_to,
			completed_by, completion_message, created_at, claimed_at, completed_at, last_activity_at, parked_reason, parked_until, remind_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			qtOracleBoards[rng.Intn(len(qtOracleBoards))], fmt.Sprintf("task %d", i), opt(0.3, []string{"a body", "' OR 1=1 --", ""}), status,
			taskPriorities[rng.Intn(len(taskPriorities))], qtOracleNames[rng.Intn(len(qtOracleNames))], opt(0.25, qtOracleNames),
			opt(0.5, qtOracleNames), opt(0.5, []string{"done", "landed"}), qtOracleTimes[rng.Intn(len(qtOracleTimes))],
			opt(0.4, qtOracleTimes), opt(0.4, qtOracleTimes), opt(0.5, qtOracleTimes), parkedReason, parkedUntil, opt(0.7, qtOracleTimes))
		require.NoError(t, err)
		if rng.Intn(10) < 6 {
			id, _ := res.LastInsertId()
			_, err = e.s.db.ExecContext(e.ctx, `INSERT INTO task_workflows (task_id, data) VALUES (?, ?)`, id, blobs[rng.Intn(len(blobs))])
			require.NoError(t, err)
		}
	}
	return e
}

// some is up to n distinct values from vals, or nil.
func some(rng *rand.Rand, vals []string, n int) []string {
	if rng.Intn(2) == 0 {
		return nil
	}
	var out []string
	for _, i := range rng.Perm(len(vals))[:1+rng.Intn(min(n, len(vals)))] {
		out = append(out, vals[i])
	}
	return []string{strings.Join(out, ",")}
}

func randomValidTaskQuery(rng *rand.Rand) TaskQueryParams {
	var p TaskQueryParams
	fieldNames := append(oracleFieldNames(), "summary")
	switch rng.Intn(4) {
	case 0: // none: the hidden columns only
	case 1:
		p.Fields = []string{"summary"}
	default:
		p.Fields = some(rng, fieldNames, 6)
		if rng.Intn(3) == 0 {
			p.Fields = []string{strings.Join([]string{"verification", "board_label", "id"}[:1+rng.Intn(3)], ",")}
		}
	}
	p.Status = some(rng, taskStatuses, 3)
	p.Priority = some(rng, taskPriorities, 2)
	p.Verification = some(rng, []string{VerificationVerified, VerificationEvidence, VerificationUnverified}, 2)
	p.AssignedTo = some(rng, qtOracleNames, 3)
	p.Board = some(rng, qtOracleBoards, 3)
	p.CreatedBy = some(rng, qtOracleNames, 3)
	if rng.Intn(3) == 0 {
		p.Parked = []string{[]string{"true", "false"}[rng.Intn(2)]}
	}
	if rng.Intn(4) == 0 {
		p.CreatedSince = []string{qtOracleTimes[rng.Intn(len(qtOracleTimes))]}
	}
	if rng.Intn(4) == 0 {
		p.UpdatedSince = []string{qtOracleTimes[rng.Intn(len(qtOracleTimes))]}
	}
	if rng.Intn(2) == 0 {
		p.Sort = []string{[]string{"created_at", "updated_at"}[rng.Intn(2)]}
	}
	if rng.Intn(2) == 0 {
		p.Order = []string{[]string{"asc", "desc"}[rng.Intn(2)]}
	}
	if rng.Intn(4) != 0 {
		p.Limit = []string{fmt.Sprint(1 + rng.Intn(25))}
	}
	return p
}

// qtUses names what a query exercises, for the floors.

// distinctValues is n different comma-separated values (the parser counts values after dropping repeats).
func distinctValues(n int) string {
	vals := make([]string, n)
	for i := range vals {
		vals[i] = fmt.Sprintf("v%d", i)
	}
	return strings.Join(vals, ",")
}

// oracleFieldNames are the task fields the random queries draw: goal_title (#7345), artifact_count (#8591) and the person
// fields (#25389) are left out, as they have their own tests.
func oracleFieldNames() []string {
	var out []string
	for _, n := range TaskQueryFieldNames() {
		if n != "goal_title" && n != "artifact_count" && !personFields[n] {
			out = append(out, n)
		}
	}
	return out
}
