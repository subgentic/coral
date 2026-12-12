package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// Cross-computer relays (#21890, slice 5a): what this computer remembers about the grants its owner signed for another owner's computers and about the computer keys the anchor revoked. Nothing here decides anything: the verifier
// (internal/devicekey) checks the statement before it is stored, and the relay path asks for the live rows on every relay.

var (
	ErrRelayGrantLimit   = errors.New("relay grant limit reached")
	ErrUnknownRelayGrant = errors.New("unknown relay grant")
)

// RelayGrantCap bounds the table (live and pending rows; ended rows are pruned when a new grant is added): past it a new grant is refused until the person removes one.
const RelayGrantCap = 200

// RelayGrantRow is one stored grant. KeptAt is 0 until the person at this computer pressed Keep; RevokedAt is 0 while it stands.
type RelayGrantRow struct {
	ID                             int64
	GrantingOwnerKID, GranteeSigFP string
	GranteeHubID, GranteeServerID  string
	Kinds                          int
	Boards                         []string
	NotBefore, NotAfter, Epoch     int64
	ReceivedAt, KeptAt, RevokedAt  int64
}

// AddRelayGrant stores a verified grant as pending (not kept): it authorizes nothing until KeepRelayGrant. A grant is never replaced here; a renewal is a new row and takes over only when kept.
func (s *SessionStore) AddRelayGrant(ctx context.Context, g RelayGrantRow, now time.Time) (int64, error) {
	boards, err := json.Marshal(g.Boards)
	if err != nil {
		return 0, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM relay_grants WHERE revoked_at <> 0 OR not_after <= ?`, now.Unix()); err != nil {
		return 0, err
	}
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM relay_grants`).Scan(&n); err != nil {
		return 0, err
	}
	if n >= RelayGrantCap {
		return 0, ErrRelayGrantLimit
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO relay_grants (granting_owner_kid, grantee_sig_fp, grantee_hub_id, grantee_server_id, kinds, boards, not_before, not_after, epoch, received_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
		g.GrantingOwnerKID, g.GranteeSigFP, g.GranteeHubID, g.GranteeServerID, g.Kinds, string(boards), g.NotBefore, g.NotAfter, g.Epoch, now.Unix())
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

// KeepRelayGrant is the person at this computer pressing Keep: the grant stands from now, and any other live grant for the same computer key, Hub and server ends at once (a renewal replaces the grant it renews).
func (s *SessionStore) KeepRelayGrant(ctx context.Context, id int64, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var fp, hub, srv string
	var revoked int64
	switch err := tx.QueryRowContext(ctx, `SELECT grantee_sig_fp, grantee_hub_id, grantee_server_id, revoked_at FROM relay_grants WHERE id = ?`, id).Scan(&fp, &hub, &srv, &revoked); {
	case errors.Is(err, sql.ErrNoRows):
		return ErrUnknownRelayGrant
	case err != nil:
		return err
	case revoked != 0:
		return ErrUnknownRelayGrant // an ended grant is never revived
	}
	if _, err := tx.ExecContext(ctx, `UPDATE relay_grants SET revoked_at = ? WHERE grantee_sig_fp = ? AND grantee_hub_id = ? AND grantee_server_id = ? AND id <> ? AND kept_at <> 0 AND revoked_at = 0`, now.Unix(), fp, hub, srv, id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE relay_grants SET kept_at = ? WHERE id = ? AND kept_at = 0`, now.Unix(), id); err != nil {
		return err
	}
	return tx.Commit()
}

// RevokeRelayGrant ends a grant (pending or kept) at once. The relay path reads the live rows on every relay, so it takes effect on the next one.
func (s *SessionStore) RevokeRelayGrant(ctx context.Context, id int64, now time.Time) error {
	res, err := s.db.ExecContext(ctx, `UPDATE relay_grants SET revoked_at = ? WHERE id = ? AND revoked_at = 0`, now.Unix(), id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrUnknownRelayGrant
	}
	return nil
}

// RelayGrantRows are the live grants for a computer key: kept, not revoked, inside their window, and signed at or above the granting owner's current epoch (an anchor that raised its epoch voids older grants, as it does older certificates). It reads the table every time.
func (s *SessionStore) RelayGrantRows(ctx context.Context, senderSigFP string, now time.Time) ([]RelayGrantRow, error) {
	return s.relayGrants(ctx, `WHERE grantee_sig_fp = ? AND kept_at <> 0 AND revoked_at = 0 AND not_after > ? AND not_before <= ? AND epoch >= COALESCE((SELECT epoch FROM owner_epochs WHERE owner_kid = relay_grants.granting_owner_kid), 0)`, senderSigFP, now.Unix(), now.Add(5*time.Minute).Unix())
}

// PruneRelayGrants deletes ended rows (revoked, or past not_after) so they stop counting against RelayGrantCap; live and pending rows stay. It returns how many were removed.
func (s *SessionStore) PruneRelayGrants(ctx context.Context, now time.Time) (int, error) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM relay_grants WHERE revoked_at <> 0 OR not_after <= ?`, now.Unix())
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	return int(n), err
}

// RemoveRelayGrant deletes one ended row by id (the settings page's Remove); a live or pending grant must be revoked first.
func (s *SessionStore) RemoveRelayGrant(ctx context.Context, id int64, now time.Time) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM relay_grants WHERE id = ? AND (revoked_at <> 0 OR not_after <= ?)`, id, now.Unix())
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrUnknownRelayGrant
	}
	return nil
}

// ListRelayGrants is every row, newest first, for the settings page: pending, kept and ended.
func (s *SessionStore) ListRelayGrants(ctx context.Context) ([]RelayGrantRow, error) {
	return s.relayGrants(ctx, `WHERE 1 = 1`)
}

func (s *SessionStore) relayGrants(ctx context.Context, where string, args ...any) ([]RelayGrantRow, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, granting_owner_kid, grantee_sig_fp, grantee_hub_id, grantee_server_id, kinds, boards, not_before, not_after, epoch, received_at, kept_at, revoked_at FROM relay_grants `+where+` ORDER BY id DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []RelayGrantRow
	for rows.Next() {
		var g RelayGrantRow
		var boards string
		if err := rows.Scan(&g.ID, &g.GrantingOwnerKID, &g.GranteeSigFP, &g.GranteeHubID, &g.GranteeServerID, &g.Kinds, &boards, &g.NotBefore, &g.NotAfter, &g.Epoch, &g.ReceivedAt, &g.KeptAt, &g.RevokedAt); err != nil {
			return nil, err
		}
		if json.Unmarshal([]byte(boards), &g.Boards) != nil {
			continue // an unreadable row grants nothing
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// AddComputerRevoke stores a verified revoke record: the anchor's statement that a computer's signing key is void. The highest epoch for the pair is kept; a lower one changes nothing.
func (s *SessionStore) AddComputerRevoke(ctx context.Context, ownerKID, sigFP string, epoch, issuedAt int64) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO computer_revokes (owner_kid, sig_fp, epoch, issued_at) VALUES (?,?,?,?)
		ON CONFLICT(owner_kid, sig_fp) DO UPDATE SET epoch = excluded.epoch, issued_at = excluded.issued_at WHERE excluded.epoch > computer_revokes.epoch`, ownerKID, sigFP, epoch, issuedAt)
	return err
}

// ComputerRevoked reports whether the anchor revoked this computer signing key.
func (s *SessionStore) ComputerRevoked(ctx context.Context, ownerKID, sigFP string) (bool, error) {
	var one int
	switch err := s.db.QueryRowContext(ctx, `SELECT 1 FROM computer_revokes WHERE owner_kid = ? AND sig_fp = ?`, ownerKID, sigFP).Scan(&one); {
	case err == nil:
		return true, nil
	case errors.Is(err, sql.ErrNoRows):
		return false, nil
	default:
		return false, err
	}
}
