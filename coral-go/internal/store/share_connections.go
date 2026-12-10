package store

// The sign-ins of the share providers (task #25474, internal/share): one row per provider id, each separate from the others and from the Dropbox backup's own
// sign-in. A provider's refresh token is sealed with the same master key as the other secrets (AAD "share-token:<provider>:<account>", so a token cannot be
// moved to another provider's row or another account), moves with a key rotation and is discarded by a re-key. The token is read for a token call only.

import (
	"context"
	"database/sql"
	"errors"

	"github.com/subgentic/coral/pkg/secretbox"
)

// Share connection states.
const (
	ShareStateDisconnected = "disconnected"
	ShareStateConnected    = "connected"
	ShareStateReconnect    = "reconnect" // the token was discarded (a re-key) or refused by the provider: connect again
)

// ErrNoShareConnection is returned when a provider has no sign-in here.
var ErrNoShareConnection = errors.New("not connected to this share provider")

const shareAADPrefix = "share-token:"

func shareAAD(provider, account string) string { return shareAADPrefix + provider + ":" + account }

// ShareConnection is the safe view of one provider's sign-in. It never carries the token.
type ShareConnection struct {
	Provider    string `json:"provider"`
	AccountID   string `json:"account_id"`
	State       string `json:"state"`
	ConnectedAt string `json:"connected_at"`
	Connected   bool   `json:"connected"`
}

// ShareConnectionStore keeps the sign-ins.
type ShareConnectionStore struct {
	db *DB
	rs *RemoteServerStore // owns the master key loading/creation policy
}

// NewShareConnectionStore creates the store. rs supplies the shared master key.
func NewShareConnectionStore(db *DB, rs *RemoteServerStore) *ShareConnectionStore {
	return &ShareConnectionStore{db: db, rs: rs}
}

// Save records a provider's sign-in: the refresh token sealed and bound to the provider and the account. Another provider's row is never touched.
func (s *ShareConnectionStore) Save(ctx context.Context, provider, accountID, refreshToken string) error {
	if provider == "" || accountID == "" || refreshToken == "" {
		return errors.New("a share sign-in needs a provider, an account id and a refresh token")
	}
	box, err := s.rs.getBox(ctx, true, false)
	if err != nil {
		return err
	}
	env, err := box.Seal(shareAAD(provider, accountID), []byte(refreshToken))
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO share_connections (provider_id, account_id, refresh_token, state, connected_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(provider_id) DO UPDATE SET account_id = excluded.account_id, refresh_token = excluded.refresh_token, state = excluded.state, connected_at = excluded.connected_at`,
		provider, accountID, env, ShareStateConnected, nowUTC())
	return err
}

// RefreshToken returns the decrypted refresh token and its account, for a token call only: keep it in a local variable, never on a struct, in a log or in an error.
func (s *ShareConnectionStore) RefreshToken(ctx context.Context, provider string) (token, account string, err error) {
	var r struct {
		Account sql.NullString `db:"account_id"`
		Token   sql.NullString `db:"refresh_token"`
	}
	err = s.db.GetContext(ctx, &r, "SELECT account_id, refresh_token FROM share_connections WHERE provider_id = ?", provider)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && (!r.Token.Valid || !r.Account.Valid)) {
		return "", "", ErrNoShareConnection
	}
	if err != nil {
		return "", "", err
	}
	box, err := s.rs.getBox(ctx, false, false)
	if err != nil {
		return "", "", err
	}
	pt, err := box.Open(shareAAD(provider, r.Account.String), r.Token.String)
	if err != nil {
		return "", "", unreadable(err)
	}
	tok := string(pt)
	secretbox.Zero(pt)
	return tok, r.Account.String, nil
}

// Get returns one provider's sign-in without its token. With no row it reports not connected.
func (s *ShareConnectionStore) Get(ctx context.Context, provider string) (*ShareConnection, error) {
	var r struct {
		Account sql.NullString `db:"account_id"`
		Token   sql.NullString `db:"refresh_token"`
		State   string         `db:"state"`
		At      sql.NullString `db:"connected_at"`
	}
	err := s.db.GetContext(ctx, &r, "SELECT account_id, refresh_token, state, connected_at FROM share_connections WHERE provider_id = ?", provider)
	if errors.Is(err, sql.ErrNoRows) {
		return &ShareConnection{Provider: provider, State: ShareStateDisconnected}, nil
	}
	if err != nil {
		return nil, err
	}
	return &ShareConnection{Provider: provider, AccountID: r.Account.String, State: r.State, ConnectedAt: r.At.String, Connected: r.Token.Valid && r.Account.Valid}, nil
}

// SetState records a state (reconnect, when the provider refuses the token). Only the three constants are accepted.
func (s *ShareConnectionStore) SetState(ctx context.Context, provider, state string) error {
	switch state {
	case ShareStateDisconnected, ShareStateConnected, ShareStateReconnect:
	default:
		return errors.New("not a share connection state")
	}
	_, err := s.db.ExecContext(ctx, "UPDATE share_connections SET state = ? WHERE provider_id = ?", state, provider)
	return err
}

// Disconnect forgets one provider's token and account; no other provider's row is touched.
func (s *ShareConnectionStore) Disconnect(ctx context.Context, provider string) error {
	_, err := s.db.ExecContext(ctx, "UPDATE share_connections SET refresh_token = NULL, account_id = NULL, state = ?, connected_at = NULL WHERE provider_id = ?", ShareStateDisconnected, provider)
	return err
}
