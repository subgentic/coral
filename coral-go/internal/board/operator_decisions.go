package board

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/jmoiron/sqlx"
)

// OperatorDecision is server provenance, never a claim accepted from a post body.
// Old records are deliberately not backfilled from author names or answer words.
type OperatorDecision struct {
	ID         int64  `db:"id" json:"id"`
	Board      string `db:"board_id" json:"board"`
	Kind       string `db:"kind" json:"kind"`
	Subject    string `db:"subject" json:"subject"`
	Round      string `db:"round" json:"round"`
	AskedBy    string `db:"asked_by" json:"asked_by"`
	Provenance string `db:"provenance" json:"provenance"`
	Channel    string `db:"channel" json:"channel"`
	Value      string `db:"value" json:"value"`
	Answer     string `db:"answer" json:"answer"`
	At         string `db:"at" json:"at"`
	Verified   bool   `db:"-" json:"verified_operator"`
	AnsweredBy string `db:"-" json:"answered_by"`
	// DecidedBy is the ServerCollabID of a server collaborator who made the decision (#28585), empty for every other provenance. VerifiedCollaborator says so: a collaborator is NOT the Operator, so
	// Verified (verified_operator) stays false and no agent may take the answer as the Operator's own word.
	DecidedBy            string `db:"decided_by" json:"decided_by,omitempty"`
	VerifiedCollaborator bool   `db:"-" json:"verified_collaborator,omitempty"`
}

// ErrAskAnswered is returned for a typed answer to a question the Operator (or a collaborator) already answered: the second answer is refused whole and nothing is written (task #29712).
var ErrAskAnswered = errors.New("this question was already answered")

type operatorDecisionKey struct{}
type operatorDecisionInput struct {
	Provenance, Channel string
	DecidedBy           string // the collaborator behind a "hub_collaborator" provenance
	Value               string
	ReviewAsker         string
	Ask                 int64
	Notice              *OperatorDecision
}

// WithOperatorAnswer is only used after the HTTP identity middleware has classified
// the real input. No wire field can create this private context key.
// splitProvenance reads "hub_collaborator:<ServerCollabID>" (the HTTP layer's spelling for a collaborator's decision, so the caller's id travels with the provenance and nothing on the wire sets either) into
// the provenance and the id; every other provenance is returned as it is with no id.
func splitProvenance(p string) (prov, by string) {
	if rest, ok := strings.CutPrefix(p, "hub_collaborator:"); ok && rest != "" {
		return "hub_collaborator", rest
	}
	return p, ""
}

func WithOperatorAnswer(ctx context.Context, provenance, channel string, ask int64) context.Context {
	prov, by := splitProvenance(provenance)
	return context.WithValue(ctx, operatorDecisionKey{}, operatorDecisionInput{Provenance: prov, DecidedBy: by, Channel: channel, Ask: ask})
}

// WithOperatorButton records the stored option the person actually selected.
func WithOperatorButton(ctx context.Context, provenance string, ask int64, value string) context.Context {
	prov, by := splitProvenance(provenance)
	return context.WithValue(ctx, operatorDecisionKey{}, operatorDecisionInput{Provenance: prov, DecidedBy: by, Channel: "button", Ask: ask, Value: value})
}
func WithOperatorReview(ctx context.Context, provenance, uploader string) context.Context {
	prov, by := splitProvenance(provenance)
	return context.WithValue(ctx, operatorDecisionKey{}, operatorDecisionInput{Provenance: prov, DecidedBy: by, Channel: "review", ReviewAsker: uploader})
}
func WithOperatorReviewNotice(ctx context.Context, d *OperatorDecision) context.Context {
	return context.WithValue(ctx, operatorDecisionKey{}, operatorDecisionInput{Notice: d})
}
func (d *OperatorDecision) classify() {
	d.Verified = d.Provenance == "dashboard_session" || d.Provenance == "hub_owner" || d.Provenance == "local_unauthenticated"
	if d.Verified {
		d.AnsweredBy = "operator"
	}
	if d.Provenance == "hub_collaborator" && d.DecidedBy != "" { // a server collaborator: never verified_operator
		d.AnsweredBy, d.VerifiedCollaborator = "collaborator", true
	}
}
func (s *Store) ensureOperatorDecisionsSchema(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS operator_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, board_id TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, round TEXT NOT NULL, asked_by TEXT NOT NULL, provenance TEXT NOT NULL, channel TEXT NOT NULL, value TEXT NOT NULL, answer TEXT NOT NULL, at TEXT NOT NULL, decided_by TEXT NOT NULL DEFAULT '')`,
		`CREATE INDEX IF NOT EXISTS operator_decisions_subject ON operator_decisions(board_id,kind,subject,id)`,
		`CREATE TABLE IF NOT EXISTS operator_decision_messages (message_id INTEGER PRIMARY KEY, decision_id INTEGER NOT NULL)`} {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	if err := s.ensureAskSubmissionsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureAuthRequestsSchema(ctx); err != nil {
		return err
	}
	return s.addOperatorDecisionsDecidedBy(ctx)
}
func insertOperatorDecision(ctx context.Context, tx *sqlx.Tx, d *OperatorDecision) error {
	if d.Provenance != "hub_collaborator" {
		d.DecidedBy = "" // only a collaborator's row has one
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO operator_decisions(board_id,kind,subject,round,asked_by,provenance,channel,value,answer,at,decided_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)`, d.Board, d.Kind, d.Subject, d.Round, d.AskedBy, d.Provenance, d.Channel, d.Value, d.Answer, d.At, d.DecidedBy)
	if err != nil {
		return err
	}
	d.ID, err = res.LastInsertId()
	d.classify()
	return err
}

// noteOperatorMessage runs inside the message insertion's transaction, including
// the reply link: a visible answer and its provenance commit or fail together.
func noteOperatorMessage(ctx context.Context, tx *sqlx.Tx, project string, message int64) error {
	in, ok := ctx.Value(operatorDecisionKey{}).(operatorDecisionInput)
	if !ok {
		return nil
	}
	d := in.Notice
	if d != nil {
		// A notice may refer only to a decision of this board that is still current.
		var n int
		if err := tx.GetContext(ctx, &n, `SELECT count(*) FROM operator_decisions d JOIN artifact_reviews r ON r.board_id=d.board_id AND r.hex=d.subject AND r.state=d.value AND r.at=d.at JOIN artifact_review_sent sent ON sent.board_id=d.board_id AND sent.hex=d.subject AND sent.at=d.round WHERE d.id=? AND d.board_id=? AND d.kind='artifact'`, d.ID, project); err != nil {
			return err
		}
		if n != 1 {
			return fmt.Errorf("operator review decision is no longer current")
		}
	} else if in.Ask > 0 && in.Provenance != "" && !NoAnswerFrom(ctx) {
		var ask struct {
			Asker string `db:"asker"`
			Asked string `db:"asked"`
		}
		if err := tx.GetContext(ctx, &ask, `SELECT asker,asked FROM board_asks WHERE project=? AND message_id=?`, project, in.Ask); err != nil {
			if err == sql.ErrNoRows {
				return nil
			}
			return err
		}
		var targets []string
		if err := json.Unmarshal([]byte(ask.Asked), &targets); err != nil {
			return err
		}
		operator := false
		for _, t := range targets {
			if SameIdentity(t, OperatorName) {
				operator = true
			}
		}
		if !operator {
			return nil
		}
		var text, at string
		if err := tx.QueryRowxContext(ctx, `SELECT content,created_at FROM board_messages WHERE project=? AND id=?`, project, message).Scan(&text, &at); err != nil {
			return err
		}
		var floor int64
		if err := tx.GetContext(ctx, &floor, `SELECT COALESCE(MAX(after_id),0) FROM board_ask_reopened WHERE project=? AND message_id=?`, project, in.Ask); err != nil {
			return err
		}
		if in.Channel == "typed" {
			if err := askSubmissionCheck(ctx, tx, project, in.Ask); err != nil { // a retry of an answer already taken: replayed or refused before anything else is read or written
				return err
			}
			if want, ok := ctx.Value(askRoundKey{}).(int64); ok && want != floor { // after the submission lookup (a retained one replays even after a reopen), before the answered and closed checks: a stale round writes nothing
				return ErrAskRoundStale
			}
			// A typed answer is taken once (task #29712, Hub #383929). The check is in the transaction that writes the reply, and the board database has one writer, so two answers at once cannot both see the
			// question open: the second finds the first's reply and is refused whole (the transaction rolls back, no reply, no decision row).
			var closed, answered bool
			if err := tx.GetContext(ctx, &closed, `SELECT EXISTS(SELECT 1 FROM board_ask_closed WHERE project=? AND message_id=?)`, project, in.Ask); err != nil {
				return err
			}
			if closed {
				return ErrAskClosed
			}
			if err := tx.GetContext(ctx, &answered, `SELECT EXISTS(SELECT 1 FROM operator_decisions d JOIN operator_decision_messages m ON m.decision_id=d.id WHERE d.board_id=? AND d.kind='ask' AND d.subject=? AND d.round=? AND m.message_id<>?)
				OR EXISTS(SELECT 1 FROM board_replies r JOIN board_messages b ON b.id=r.message_id AND b.project=r.project WHERE r.project=? AND r.reply_to=? AND r.message_id>? AND r.message_id<>? AND b.subscriber_id=? AND COALESCE(b.external_json,'') IN ('','null'))`,
				project, strconv.FormatInt(in.Ask, 10), fmt.Sprintf("%d:%d", in.Ask, floor), message, project, in.Ask, floor, message, OperatorName); err != nil {
				return err
			}
			if answered {
				return ErrAskAnswered
			}
			if err := askSubmissionRecord(ctx, tx, project, in.Ask, message); err != nil {
				return err
			}
		}
		d = &OperatorDecision{Board: project, Kind: "ask", Subject: strconv.FormatInt(in.Ask, 10), Round: fmt.Sprintf("%d:%d", in.Ask, floor), AskedBy: ask.Asker, Provenance: in.Provenance, DecidedBy: in.DecidedBy, Channel: in.Channel, Value: in.Value, Answer: text, At: at}
		if err := insertOperatorDecision(ctx, tx, d); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO board_replies(message_id,project,reply_to) VALUES(?,?,?)`, message, project, in.Ask); err != nil {
			return err
		}
	}
	if d == nil {
		return nil
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO operator_decision_messages(message_id,decision_id) VALUES(?,?)`, message, d.ID)
	return err
}
func (s *Store) operatorMessageDecision(ctx context.Context, project string, message int64) *OperatorDecision {
	var d OperatorDecision
	err := s.reader().GetContext(ctx, &d, `SELECT d.* FROM operator_decisions d JOIN operator_decision_messages m ON m.decision_id=d.id JOIN board_messages b ON b.id=m.message_id AND b.project=d.board_id WHERE m.message_id=? AND d.board_id=? AND COALESCE(b.external_json,'') IN ('','null')`, message, project)
	if err != nil {
		return nil
	}
	d.classify()
	return &d
}
func (s *Store) fillOperatorDecisions(ctx context.Context, project string, msgs []Message) {
	ids := make([]int64, 0, len(msgs)*2)
	for _, m := range msgs {
		if len(m.External) > 0 {
			continue
		}
		ids = append(ids, m.ID)
		if m.Ask != nil && m.Ask.Answer != nil {
			ids = append(ids, m.Ask.Answer.MessageID)
		}
	}
	byID := map[int64]*OperatorDecision{}
	byQuestion := map[string]*OperatorDecision{}
	for len(ids) > 0 {
		n := min(len(ids), 400)
		chunk := ids[:n]
		ids = ids[n:]
		query, args, err := sqlx.In(`SELECT d.*,m.message_id FROM operator_decisions d JOIN operator_decision_messages m ON m.decision_id=d.id JOIN board_messages b ON b.id=m.message_id AND b.project=d.board_id LEFT JOIN board_ask_reopened rp ON d.kind='ask' AND rp.project=d.board_id AND rp.message_id=CAST(d.subject AS INTEGER) WHERE d.board_id=? AND (m.message_id IN (?) OR (d.kind='ask' AND CAST(d.subject AS INTEGER) IN (?))) AND m.message_id>COALESCE(rp.after_id,0) AND COALESCE(b.external_json,'') IN ('','null') ORDER BY d.id`, project, chunk, chunk)
		if err != nil {
			return
		}
		var rows []struct {
			OperatorDecision
			MessageID int64 `db:"message_id"`
		}
		if err = s.reader().SelectContext(ctx, &rows, query, args...); err != nil {
			return
		}
		for _, row := range rows {
			d := row.OperatorDecision
			d.classify()
			byID[row.MessageID] = &d
			if d.Kind == "ask" {
				if old := byQuestion[d.Subject]; old == nil || old.ID < d.ID {
					byQuestion[d.Subject] = &d
				}
			}
		}
	}
	for i := range msgs {
		m := &msgs[i]
		if len(m.External) > 0 {
			continue
		}
		m.OperatorDecision = byID[m.ID]
		if m.Ask != nil && !m.Ask.Withdrawn {
			d := byQuestion[strconv.FormatInt(m.ID, 10)]
			if m.Ask.Answer != nil {
				d = byID[m.Ask.Answer.MessageID]
			}
			if d != nil && d.Kind == "ask" && d.Subject == strconv.FormatInt(m.ID, 10) && SameIdentity(d.AskedBy, m.SubscriberID) {
				m.Ask.OperatorDecision = d
			}
		}
	}
}

// CurrentArtifactOperatorDecision requires the current digest/round's review row.
// Undo, resend, a new version and automatic older-version settlement inherit none.
func (s *Store) CurrentArtifactOperatorDecision(ctx context.Context, project, digest string) *OperatorDecision {
	var d OperatorDecision
	err := s.reader().GetContext(ctx, &d, `SELECT d.* FROM operator_decisions d JOIN artifact_reviews r ON r.board_id=d.board_id AND r.hex=d.subject AND r.at=d.at AND r.state=d.value JOIN artifact_review_sent sent ON sent.board_id=d.board_id AND sent.hex=d.subject AND sent.at=d.round WHERE d.board_id=? AND d.kind='artifact' AND d.subject=? ORDER BY d.id DESC LIMIT 1`, project, digest)
	if err != nil {
		return nil
	}
	d.classify()
	return &d
}

func noteOperatorReview(ctx context.Context, tx *sqlx.Tx, project, digest, state, at string, q *ArtifactQuestionRow) error {
	in, ok := ctx.Value(operatorDecisionKey{}).(operatorDecisionInput)
	if !ok || in.Provenance == "" {
		return nil
	}
	round, asker := "", in.ReviewAsker
	if q != nil && q.Session != "" {
		asker = q.Session
	}
	if err := tx.GetContext(ctx, &round, `SELECT at FROM artifact_review_sent WHERE board_id=? AND hex=?`, project, digest); err != nil {
		if err == sql.ErrNoRows {
			return nil
		}
		return err
	}
	if round == "" {
		return nil
	}

	// The upload session is a scope, not a display name. Bind its board identity if present.
	if asker != "" {
		var name string
		if err := tx.GetContext(ctx, &name, `SELECT subscriber_id FROM board_subscribers WHERE project=? AND (session_name=? OR session_name LIKE ?) LIMIT 1`, project, asker, "%"+asker); err == nil {
			asker = name
		}
	}
	return insertOperatorDecision(ctx, tx, &OperatorDecision{Board: project, Kind: "artifact", Subject: digest, Round: round, AskedBy: asker, Provenance: in.Provenance, DecidedBy: in.DecidedBy, Channel: "review", Value: state, At: at})
}

// addOperatorDecisionsDecidedBy adds the decided_by column to a table made before #28585 (the column the collaborator's id is kept in); a table that has it is left alone.
func (s *Store) addOperatorDecisionsDecidedBy(ctx context.Context) error {
	var n int
	if err := s.db.GetContext(ctx, &n, `SELECT count(*) FROM pragma_table_info('operator_decisions') WHERE name='decided_by'`); err != nil || n > 0 {
		return err
	}
	_, err := s.db.ExecContext(ctx, `ALTER TABLE operator_decisions ADD COLUMN decided_by TEXT NOT NULL DEFAULT ''`)
	return err
}
