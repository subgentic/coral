package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// OwnComputerCert is this computer's own certificate as stored (#21890 slice 6a). The text was verified before it was stored; it is kept to attach to relays this computer will sign.
type OwnComputerCert struct {
	Cert     string
	OwnerKID string
	SigFP    string
	Epoch    int64
	NotAfter int64
	StoredAt int64
}

// SetOwnComputerCert replaces the one stored certificate.
func (s *SessionStore) SetOwnComputerCert(ctx context.Context, c OwnComputerCert, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO own_computer_cert (id, cert, owner_kid, sig_fp, epoch, not_after, stored_at) VALUES (1,?,?,?,?,?,?)
		ON CONFLICT(id) DO UPDATE SET cert = excluded.cert, owner_kid = excluded.owner_kid, sig_fp = excluded.sig_fp, epoch = excluded.epoch, not_after = excluded.not_after, stored_at = excluded.stored_at`,
		c.Cert, c.OwnerKID, c.SigFP, c.Epoch, c.NotAfter, now.Unix())
	return err
}

// OwnComputerCertRow reads it: ok is false when none is stored.
func (s *SessionStore) OwnComputerCertRow(ctx context.Context) (OwnComputerCert, bool, error) {
	var c OwnComputerCert
	err := s.db.QueryRowContext(ctx, `SELECT cert, owner_kid, sig_fp, epoch, not_after, stored_at FROM own_computer_cert WHERE id = 1`).Scan(&c.Cert, &c.OwnerKID, &c.SigFP, &c.Epoch, &c.NotAfter, &c.StoredAt)
	if errors.Is(err, sql.ErrNoRows) {
		return OwnComputerCert{}, false, nil
	}
	return c, err == nil, err
}

// ClearOwnComputerCert forgets it.
func (s *SessionStore) ClearOwnComputerCert(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM own_computer_cert`)
	return err
}
