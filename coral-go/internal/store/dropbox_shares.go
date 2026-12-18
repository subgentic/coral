package store

// Share via Dropbox (#14944, design v3): the copies made to share. A row is reserved (preparing) before the copy is made, made live once the copy
// is checked and shared, and set stopping while Stop sharing runs; only a finished stop deletes it. Never the link, never who it was shared with,
// never a token (Security's condition 7). Nothing here calls Dropbox.

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"github.com/subgentic/coral/internal/timefmt"
)

// Share states, kinds and audiences, and the hourly bound (Security's condition 10).
const (
	DropboxSharePreparing = "preparing"
	DropboxShareLive      = "live"
	DropboxShareStopping  = "stopping"

	DropboxShareArtifact = "artifact"
	DropboxShareChat     = "chat"
	DropboxShareRemote   = "remote" // a file of another computer, pulled through the Hub's proxy and shared from here (task #27545); its pull counted in the hourly bound

	DropboxSharePeople = "people"
	DropboxShareTeam   = "team"
	DropboxSharePublic = "public"

	DropboxSharesPerHour = 20
)

// ErrShareLimit: more than DropboxSharesPerHour shares were made in the last hour.
var ErrShareLimit = errors.New("20 shares an hour at most; try again later")

// ErrShareNameTaken: another share already uses that path.
var ErrShareNameTaken = errors.New("a share already uses that name")

// DropboxShare is one copy made to share.
type DropboxShare struct {
	ID        int64  `db:"id" json:"id"`
	Path      string `db:"path" json:"path"`
	Digest    string `db:"digest" json:"digest,omitempty"`
	Kind      string `db:"kind" json:"kind"`
	Audience  string `db:"audience" json:"audience"`
	People    int    `db:"people" json:"people,omitempty"`
	AccountID string `db:"account_id" json:"-"`
	FileID    string `db:"file_id" json:"-"`
	Rev       string `db:"rev" json:"-"`
	Hash      string `db:"content_hash" json:"-"`
	State     string `db:"state" json:"state"`
	CreatedAt string `db:"created_at" json:"created_at"`
	ExpiresAt string `db:"expires_at" json:"expires_at,omitempty"`
	// RemoteServer and RemoteRef name the computer and the file a remote share came from (task #27545): the Hub's id for the computer, and
	// "artifact:<digest>" or "file:<session>:<path>". Empty for a file of this computer.
	RemoteServer string `db:"remote_server" json:"remote_server,omitempty"`
	RemoteRef    string `db:"remote_ref" json:"remote_ref,omitempty"`
}

const shareCols = "id, path, digest, kind, audience, people, account_id, file_id, rev, content_hash, state, created_at, expires_at, remote_server, remote_ref"

// ReserveShare records a share about to be made (preparing), after the hourly bound: every share made in the last hour counts, a stopped one
// too (it is the creating that is bounded). ErrShareNameTaken when the path is in use.
func (o *DropboxOutbox) ReserveShare(ctx context.Context, sh DropboxShare, now time.Time) (int64, error) {
	if sh.Path == "" || sh.AccountID == "" || sh.Hash == "" {
		return 0, errors.New("a share needs a path, an account and the content hash its copy must have")
	}
	if sh.Kind != DropboxShareArtifact && sh.Kind != DropboxShareChat && sh.Kind != DropboxShareRemote {
		return 0, errors.New("not a share kind")
	}
	if (sh.Kind == DropboxShareRemote) != (sh.RemoteServer != "" && sh.RemoteRef != "") {
		return 0, errors.New("a remote share, and only a remote share, names its computer and file")
	}
	if sh.Audience != DropboxSharePeople && sh.Audience != DropboxShareTeam && sh.Audience != DropboxSharePublic {
		return 0, errors.New("not a share audience")
	}
	tx, err := o.db.BeginTxx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck // a no-op after Commit
	// A remote share's pull was counted already (CountSharePull).
	if sh.Kind != DropboxShareRemote {
		if err := countShare(ctx, tx, now); err != nil {
			return 0, err
		}
	}
	var taken int
	if err := tx.GetContext(ctx, &taken, "SELECT COUNT(*) FROM dropbox_shares WHERE path = ? COLLATE NOCASE", sh.Path); err != nil {
		return 0, err
	}
	if taken > 0 {
		return 0, ErrShareNameTaken
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO dropbox_shares (path, digest, kind, audience, people, account_id, content_hash, state, created_at, expires_at, remote_server, remote_ref)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, sh.Path, sh.Digest, sh.Kind, sh.Audience, sh.People, sh.AccountID, sh.Hash, DropboxSharePreparing, ts(now), sh.ExpiresAt, sh.RemoteServer, sh.RemoteRef)
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

// CountSharePull counts a pull from another computer in the hourly bound (task #27545, Security's MUST 8): every pull counts, a share
// following it or not, so pulls alone cannot copy more than DropboxSharesPerHour files an hour. ErrShareLimit when the bound is reached.
func (o *DropboxOutbox) CountSharePull(ctx context.Context, now time.Time) error {
	tx, err := o.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck // a no-op after Commit
	if err := countShare(ctx, tx, now); err != nil {
		return err
	}
	return tx.Commit()
}

// countShare checks the hourly bound and records one more share (or pull) in it; rows older than two hours are dropped.
func countShare(ctx context.Context, tx *sqlx.Tx, now time.Time) error {
	var made int
	if err := tx.GetContext(ctx, &made, "SELECT COUNT(*) FROM dropbox_share_log WHERE at >= ?", ts(now.Add(-time.Hour))); err != nil {
		return err
	}
	if made >= DropboxSharesPerHour {
		return ErrShareLimit
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO dropbox_share_log (at) VALUES (?)", ts(now)); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM dropbox_share_log WHERE at < ?", ts(now.Add(-2*time.Hour)))
	return err
}

// ShareCopied records the copy's id and rev on a preparing share (so a failure after it still deletes the copy at its rev).
func (o *DropboxOutbox) ShareCopied(ctx context.Context, id int64, fileID, rev string) error {
	return o.oneShareRow(o.db.ExecContext(ctx, "UPDATE dropbox_shares SET file_id = ?, rev = ? WHERE id = ? AND state = ?", fileID, rev, id, DropboxSharePreparing))
}

// ShareLive makes a preparing share live, with its expiry (” never).
func (o *DropboxOutbox) ShareLive(ctx context.Context, id int64, expiresAt string) error {
	return o.oneShareRow(o.db.ExecContext(ctx, "UPDATE dropbox_shares SET state = ?, expires_at = ? WHERE id = ? AND state = ?", DropboxShareLive, expiresAt, id, DropboxSharePreparing))
}

// ShareStopping marks a share as being stopped (from live, or a preparing one being undone).
func (o *DropboxOutbox) ShareStopping(ctx context.Context, id int64) error {
	return o.oneShareRow(o.db.ExecContext(ctx, "UPDATE dropbox_shares SET state = ? WHERE id = ?", DropboxShareStopping, id))
}

// ShareGone deletes a share's row: its link is revoked, its members removed and its copy deleted (or already gone).
func (o *DropboxOutbox) ShareGone(ctx context.Context, id int64) error {
	_, err := o.db.ExecContext(ctx, "DELETE FROM dropbox_shares WHERE id = ?", id)
	return err
}

func (o *DropboxOutbox) oneShareRow(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return sql.ErrNoRows
	}
	return nil
}

// Share is one share by id.
func (o *DropboxOutbox) Share(ctx context.Context, id int64) (DropboxShare, error) {
	var sh DropboxShare
	err := o.db.GetContext(ctx, &sh, "SELECT "+shareCols+" FROM dropbox_shares WHERE id = ?", id)
	return sh, err
}

// Shares lists every share, newest first.
func (o *DropboxOutbox) Shares(ctx context.Context) ([]DropboxShare, error) {
	var out []DropboxShare
	err := o.db.SelectContext(ctx, &out, "SELECT "+shareCols+" FROM dropbox_shares ORDER BY id DESC")
	return out, err
}

// SharesOf lists the live and stopping shares of an artifact's bytes, newest first.
func (o *DropboxOutbox) SharesOf(ctx context.Context, digest string) ([]DropboxShare, error) {
	var out []DropboxShare
	if digest == "" {
		return nil, nil
	}
	err := o.db.SelectContext(ctx, &out, "SELECT "+shareCols+" FROM dropbox_shares WHERE digest = ? AND state <> ? ORDER BY id DESC", digest, DropboxSharePreparing)
	return out, err
}

// SharedCount is how many shares are live or being stopped, or were left preparing: what Disconnect, Rekey and Switch warn about (condition 9).
func (o *DropboxOutbox) SharedCount(ctx context.Context) (int, error) {
	var n int
	err := o.db.GetContext(ctx, &n, "SELECT COUNT(*) FROM dropbox_shares")
	return n, err
}

// StaleShares lists shares a crash or a failure left preparing or stopping since before, for the cleanup to undo.
func (o *DropboxOutbox) StaleShares(ctx context.Context, before time.Time) ([]DropboxShare, error) {
	var out []DropboxShare
	err := o.db.SelectContext(ctx, &out, "SELECT "+shareCols+" FROM dropbox_shares WHERE state IN (?, ?) AND created_at < ? ORDER BY id",
		DropboxSharePreparing, DropboxShareStopping, ts(before))
	return out, err
}

// ForgetShares deletes every share row: the Operator confirmed a Disconnect, Rekey or Switch with files still shared, which leaves those copies
// and links in their Dropbox, theirs to manage there. It returns how many were forgotten.
func (o *DropboxOutbox) ForgetShares(ctx context.Context) (int, error) {
	_, _ = o.db.ExecContext(ctx, "DELETE FROM dropbox_share_contacts") // the addresses were the old account's (#16170)
	res, err := o.db.ExecContext(ctx, "DELETE FROM dropbox_shares")
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return int(n), nil
}

// MaxShareContacts is how many addresses are kept per account (#16170): the newest.
const MaxShareContacts = 100

// RememberShareContacts records the addresses a share to people was made to (already checked, lower-cased), newest first kept, at most MaxShareContacts per account.
func (o *DropboxOutbox) RememberShareContacts(ctx context.Context, account string, emails []string, now time.Time) error {
	at := now.UTC().Format(timefmt.Layout)
	for _, e := range emails {
		if _, err := o.db.ExecContext(ctx, `INSERT INTO dropbox_share_contacts (account_id, email, used_at) VALUES (?, ?, ?)
			ON CONFLICT(account_id, email) DO UPDATE SET used_at = excluded.used_at`, account, e, at); err != nil {
			return err
		}
	}
	_, err := o.db.ExecContext(ctx, `DELETE FROM dropbox_share_contacts WHERE account_id = ? AND email NOT IN
		(SELECT email FROM dropbox_share_contacts WHERE account_id = ? ORDER BY used_at DESC, rowid DESC LIMIT ?)`, account, account, MaxShareContacts)
	return err
}

// ShareContacts returns the remembered addresses of the account that contain q (case-insensitive; every one when q is empty), the most recently used first, at most limit.
func (o *DropboxOutbox) ShareContacts(ctx context.Context, account, q string, limit int) ([]string, error) {
	q = strings.ToLower(q)
	var out []string
	err := o.db.SelectContext(ctx, &out, `SELECT email FROM dropbox_share_contacts WHERE account_id = ? AND instr(email, ?) > 0 ORDER BY used_at DESC, rowid DESC LIMIT ?`, account, q, limit)
	return out, err
}
