package store

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"

	"github.com/subgentic/coral/pkg/hubowner"
	"github.com/subgentic/coral/pkg/hubproxy"
	"github.com/subgentic/coral/pkg/secretbox"
)

// Remote server status values.
const (
	RemoteStatusUnknown         = "unknown"
	RemoteStatusOnline          = "online"
	RemoteStatusUnreachable     = "unreachable"
	RemoteStatusUnauthorized    = "unauthorized"
	RemoteStatusKeyUnreadable   = "key_unreadable"
	RemoteStatusHostRefused     = "host_refused" // the remote refused the Host the hub uses for it (#3649)
	RemoteStatusVersionMismatch = "version_mismatch"
)

// LocalServerID is reserved for the hub itself.
const LocalServerID = "local"

var (
	// ErrRemoteNotFound is returned when a server id is not registered.
	ErrRemoteNotFound = errors.New("remote server not found")
	// ErrRemoteExists is returned when adding a duplicate id.
	ErrRemoteExists = errors.New("remote server already exists")
	// ErrRemoteTransport is an edit that does not fit how the server is reached (a URL for a server reached over SSH).
	ErrRemoteTransport = errors.New("this server is reached over SSH and has no URL")
	// ErrKeyUnreadable wraps any failure to obtain or use the master key or to
	// decrypt a stored key. Callers map it to status key_unreadable.
	ErrKeyUnreadable = errors.New("stored remote key is unreadable")
	// ErrInvalidRemoteID is returned for ids that are not valid slugs.
	ErrInvalidRemoteID = errors.New("id must match [a-z0-9-]{1,32} and not be \"local\"")

	remoteIDRe = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)
)

// ValidateRemoteID checks the slug rules.
func ValidateRemoteID(id string) error {
	if id == LocalServerID || id == "provision" || id == "join" || !remoteIDRe.MatchString(id) { // "provision" and "join" are the paths of the setup and join routes under /api/servers

		return ErrInvalidRemoteID
	}
	return nil
}

// RemoteServer is the safe view of a registered server. It never carries the
// API key, plaintext or encrypted.
type RemoteServer struct {
	ID           string  `json:"id" db:"id"`
	Label        string  `json:"label" db:"label"`
	URL          string  `json:"url" db:"url"`
	AllowPrivate bool    `json:"allow_private" db:"allow_private"`
	Status       string  `json:"status" db:"status"`
	CreatedAt    string  `json:"created_at" db:"created_at"`
	LastSeen     *string `json:"last_seen" db:"last_seen"`
	LastError    *string `json:"last_error" db:"last_error"`
	// KeyRenewSince is when Coral made its data folder private while this server's key was stored in it (UTC); nil when it never was,
	// or a different key has been entered since. the Computers tab shows it until then.
	KeyRenewSince *string `json:"key_renew_since,omitempty" db:"key_renew_since"`
	// Transport is "http" (reached by its URL) or "ssh" (reached over the owner's SSH session, #11370). The three after it are set only for ssh and never leave the hub in JSON but the target.
	Transport  string `json:"transport" db:"transport"`
	SSHTarget  string `json:"ssh_target,omitempty" db:"ssh_target"`
	RemotePort int    `json:"-" db:"remote_port"`
	InstanceID string `json:"-" db:"instance_id"`
	// OwnerStamp is whether this hub holds a secret to sign owner stamps for this server with (#11378). Whether the remote has installed its half is the live health answer's: hub_owner_stamp.
	OwnerStamp bool `json:"owner_stamp" db:"owner_stamp"`
	// KeyKind is what the stored key is (#21220): "api", an API key (every server before this, and every one added with a key), or "link", a request key a person Allowed at that computer (AddLinkKey).
	KeyKind string `json:"key_kind" db:"key_kind"`
	// SSHConnected is an ssh server this hub connected to where Coral already ran (task #25318): this hub did not install it, so nothing that runs Coral's own install there is offered or allowed.
	SSHConnected bool `json:"ssh_connected" db:"ssh_connected"`
	// Supervisor is what keeps Coral up on an ssh server this hub set up (task #26611): the kind sshprov.Runner.Supervisor read after its last good Start, setup or upgrade ("systemd", "nohup", "launchd",
	// "task-restart" or "task"); "" when never read (a row from before, an http server, or a read that failed). The computer's page says it in one line. Set only by SetSupervisor.
	Supervisor string `json:"supervisor,omitempty" db:"supervisor"`
}

// The kinds of a registered server's key.
const (
	RemoteKeyAPI  = "api"
	RemoteKeyLink = "link"
)

// ErrLinkKeyRemote is an edit a server joined with a request key cannot take: its key is the one its person Allowed, and its address must stay https or this computer (#21220).
var ErrLinkKeyRemote = errors.New("this computer was joined with a request key: its key cannot be changed here, and its address must be https (remove it and join it again)")

// linkKeyFormRe is a request key as the remote's `coral cloud keys create` prints it.
var linkKeyFormRe = regexp.MustCompile(`^lrk_[0-9a-f]{8}_[0-9a-f]{32}$`)

// The transports of a registered server.
const (
	RemoteTransportHTTP = "http"
	RemoteTransportSSH  = "ssh"
)

// RemoteServerStore manages the remote_servers table. API keys are encrypted
// with a master key that lives outside the database (see internal/secretbox).
type RemoteServerStore struct {
	db  *DB
	dir string // Coral data dir holding .remote_secret_key

	mu     sync.Mutex
	box    *secretbox.Box
	boxGen int64 // masterKeyGen when box was loaded: a newer key makes it stale (#3698)

	// rotateFailAfter, when > 0, makes RotateMasterKey fail after that many
	// row updates (test hook for mid-rotation failure).
	rotateFailAfter int
}

// NewRemoteServerStore creates a store. coralDir is the Coral data directory
// where the master key file lives. No key is read or created until needed.
func NewRemoteServerStore(db *DB, coralDir string) *RemoteServerStore {
	return &RemoteServerStore{db: db, dir: coralDir}
}

func unreadable(err error) error {
	return fmt.Errorf("%w: %w", ErrKeyUnreadable, err)
}

func (s *RemoteServerStore) rowCount(ctx context.Context) (int, error) {
	var n int
	err := s.db.GetContext(ctx, &n, "SELECT COUNT(*) FROM remote_servers")
	return n, err
}

// getBox returns the cached box or loads the key. When no key exists and
// allowCreate is true and no encrypted rows exist, a new key file is created.
// A missing key with existing rows never creates a key unless forceCreate.
func (s *RemoteServerStore) getBox(ctx context.Context, allowCreate, forceCreate bool) (*secretbox.Box, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	gen := masterKeyGen.Load()
	if s.box != nil && s.boxGen == gen {
		return s.box, nil
	}
	s.box = nil
	box, err := secretbox.LoadKey(s.dir)
	if err == nil {
		s.box, s.boxGen = box, gen
		return box, nil
	}
	if !errors.Is(err, secretbox.ErrKeyMissing) || !allowCreate {
		return nil, unreadable(err)
	}
	n, cerr := s.rowCount(ctx)
	if cerr != nil {
		return nil, cerr
	}
	if n > 0 && !forceCreate {
		return nil, unreadable(err)
	}
	box, err = secretbox.CreateKeyFile(s.dir)
	if err != nil {
		return nil, unreadable(err)
	}
	s.box, s.boxGen = box, gen
	return box, nil
}

// Add registers a server, encrypting apiKey. Creates the master key on first
// use only if no encrypted rows exist.
func (s *RemoteServerStore) Add(ctx context.Context, id, label, url, apiKey string, allowPrivate bool) (*RemoteServer, error) {
	if err := ValidateRemoteID(id); err != nil {
		return nil, err
	}
	box, err := s.getBox(ctx, true, false)
	if err != nil {
		return nil, err
	}
	env, err := box.Seal(id, []byte(apiKey))
	if err != nil {
		return nil, err
	}
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO remote_servers (id, label, url, api_key, allow_private, status, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		id, label, strings.TrimRight(url, "/"), env, allowPrivate, RemoteStatusUnknown, nowUTC())
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") || strings.Contains(err.Error(), "PRIMARY KEY") {
			return nil, ErrRemoteExists
		}
		return nil, err
	}
	return s.Get(ctx, id)
}

// AddSSH registers a server the provisioner set up and reaches over SSH (#11370). It and AddSSHConnected are the ONLY ways a row gets the ssh transport. The id must be new: an existing id is ErrRemoteExists and nothing
// of it is touched, and a remote whose instance id is already registered under another id is ErrRemoteInstanceExists (the same machine is not added twice, and a re-run never replaces a key).
func (s *RemoteServerStore) AddSSH(ctx context.Context, id, label, sshTarget string, remotePort int, instanceID, apiKey string) (*RemoteServer, error) {
	return s.addSSH(ctx, id, label, sshTarget, remotePort, instanceID, apiKey, false)
}

// AddSSHConnected registers an ssh server this hub did not set up (task #25318): Coral already ran there, and the person gave its API key. The rules are AddSSH's; the row is marked ssh_connected.
func (s *RemoteServerStore) AddSSHConnected(ctx context.Context, id, label, sshTarget string, remotePort int, instanceID, apiKey string) (*RemoteServer, error) {
	return s.addSSH(ctx, id, label, sshTarget, remotePort, instanceID, apiKey, true)
}

func (s *RemoteServerStore) addSSH(ctx context.Context, id, label, sshTarget string, remotePort int, instanceID, apiKey string, connected bool) (*RemoteServer, error) {
	if err := ValidateRemoteID(id); err != nil {
		return nil, err
	}
	if instanceID == "" || remotePort < 1 || remotePort > 65535 || sshTarget == "" || apiKey == "" {
		return nil, errors.New("an SSH server needs a target, a port, an instance id and a key")
	}
	if other, err := s.FindByInstance(ctx, instanceID); err != nil {
		return nil, err
	} else if other != "" {
		return nil, ErrRemoteInstanceExists
	}
	box, err := s.getBox(ctx, true, false)
	if err != nil {
		return nil, err
	}
	env, err := box.Seal(id, []byte(apiKey))
	if err != nil {
		return nil, err
	}
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO remote_servers (id, label, url, api_key, allow_private, status, created_at, transport, ssh_target, remote_port, instance_id, ssh_connected)
		 VALUES (?, ?, ?, ?, 0, ?, ?, 'ssh', ?, ?, ?, ?)`,
		id, label, "ssh://"+sshTarget, env, RemoteStatusUnknown, nowUTC(), sshTarget, remotePort, instanceID, connected)
	if err != nil {
		if strings.Contains(err.Error(), "remote_servers.instance_id") {
			return nil, ErrRemoteInstanceExists // a second AddSSH for the same machine that passed the check at the same time
		}
		if strings.Contains(err.Error(), "UNIQUE") || strings.Contains(err.Error(), "PRIMARY KEY") {
			return nil, ErrRemoteExists
		}
		return nil, err
	}
	return s.Get(ctx, id)
}

// AddLinkKey registers a server this hub joined with a request key (#21220, design B): the remote's person Allowed the key's request and the hub finished it as a key link, so the key now reaches
// that computer at the cap they gave. The key is sealed like an API key (and never leaves this store but into a request to url). url must be https, or plain http to this computer: the key is
// never sent across a network in clear (Security's MUST 6).
func (s *RemoteServerStore) AddLinkKey(ctx context.Context, id, label, url, key string, allowPrivate bool) (*RemoteServer, error) {
	if err := ValidateRemoteID(id); err != nil {
		return nil, err
	}
	if !linkKeyFormRe.MatchString(key) {
		return nil, errors.New("not a request key")
	}
	if !hubproxy.KeySafeURL(url) {
		return nil, hubproxy.ErrLinkKeyPlainHTTP
	}
	box, err := s.getBox(ctx, true, false)
	if err != nil {
		return nil, err
	}
	env, err := box.Seal(id, []byte(key))
	if err != nil {
		return nil, err
	}
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO remote_servers (id, label, url, api_key, allow_private, status, created_at, key_kind)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		id, label, strings.TrimRight(url, "/"), env, allowPrivate, RemoteStatusUnknown, nowUTC(), RemoteKeyLink)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") || strings.Contains(err.Error(), "PRIMARY KEY") {
			return nil, ErrRemoteExists
		}
		return nil, err
	}
	return s.Get(ctx, id)
}

// ErrRemoteInstanceExists is a remote machine that is already registered (by its instance id) under another id.
var ErrRemoteInstanceExists = errors.New("this remote Coral is already registered")

// FindByInstance returns the id of the server registered with this instance id, or "".
func (s *RemoteServerStore) FindByInstance(ctx context.Context, instanceID string) (string, error) {
	if instanceID == "" {
		return "", nil
	}
	var id string
	err := s.db.GetContext(ctx, &id, "SELECT id FROM remote_servers WHERE instance_id = ?", instanceID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// FindByKey returns the registered server whose stored key is key, or nil (task #25318). An API key belongs to one Coral's data folder, so the same key is the same Coral, however it was added; the
// per-run instance id a running Coral reports cannot say that after a restart. Each stored key is opened in memory only and compared in constant time; a row whose key cannot be opened is skipped.
func (s *RemoteServerStore) FindByKey(ctx context.Context, key string) (*RemoteServer, error) {
	if key == "" {
		return nil, nil
	}
	rows, err := s.List(ctx)
	if err != nil {
		return nil, err
	}
	for i := range rows {
		have, err := s.DecryptedKey(ctx, rows[i].ID)
		if err != nil {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(have), []byte(key)) == 1 {
			return &rows[i], nil
		}
	}
	return nil, nil
}

// RemoteServerUpdate holds optional edits; nil fields are left unchanged.
// APIKey is write-only: setting it re-encrypts it, which also recovers a
// server whose stored key was unreadable.
type RemoteServerUpdate struct {
	Label        *string
	URL          *string
	APIKey       *string
	AllowPrivate *bool
}

// Update applies edits to a server.
func (s *RemoteServerStore) Update(ctx context.Context, id string, u RemoteServerUpdate) (*RemoteServer, error) {
	cur, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if cur.KeyKind == RemoteKeyLink && (u.APIKey != nil || (u.URL != nil && !hubproxy.KeySafeURL(*u.URL))) {
		return nil, ErrLinkKeyRemote
	}
	if u.Label != nil {
		if _, err := s.db.ExecContext(ctx, "UPDATE remote_servers SET label = ? WHERE id = ?", *u.Label, id); err != nil {
			return nil, err
		}
	}
	if u.URL != nil {
		cur, err := s.Get(ctx, id)
		if err != nil {
			return nil, err
		}
		if cur.Transport != RemoteTransportHTTP {
			return nil, ErrRemoteTransport // a server reached over SSH has no URL to edit: it would turn into a direct one
		}
		if _, err := s.db.ExecContext(ctx, "UPDATE remote_servers SET url = ?, status = ?, last_error = NULL WHERE id = ?",
			strings.TrimRight(*u.URL, "/"), RemoteStatusUnknown, id); err != nil {
			return nil, err
		}
	}
	if u.AllowPrivate != nil {
		if _, err := s.db.ExecContext(ctx, "UPDATE remote_servers SET allow_private = ? WHERE id = ?", *u.AllowPrivate, id); err != nil {
			return nil, err
		}
	}
	if u.APIKey != nil {
		// Only a DIFFERENT key ends the warning (KeyRenewSince); the same key entered again leaves it. A stored key that can't be read
		// counts as different. Read before the key is replaced below.
		keepMark := false
		if old, err := s.DecryptedKey(ctx, id); err == nil {
			keepMark = subtle.ConstantTimeCompare([]byte(old), []byte(*u.APIKey)) == 1
		}
		// Re-entering a key is the explicit recovery path, so a lost key
		// file may be replaced here (other rows were already unreadable).
		box, err := s.getBox(ctx, true, true)
		if err != nil {
			return nil, err
		}
		env, err := box.Seal(id, []byte(*u.APIKey))
		if err != nil {
			return nil, err
		}
		clear := ", key_renew_since = NULL"
		if keepMark {
			clear = ""
		}
		if _, err := s.db.ExecContext(ctx, "UPDATE remote_servers SET api_key = ?, status = ?, last_error = NULL"+clear+" WHERE id = ?",
			env, RemoteStatusUnknown, id); err != nil {
			return nil, err
		}
	}
	return s.Get(ctx, id)
}

// MarkKeysForRenewal sets KeyRenewSince = now on every stored server, keeping an earlier time where there is one. For a start that made the
// data folder private (config.DataDirMadePrivate).
func (s *RemoteServerStore) MarkKeysForRenewal(ctx context.Context) (int64, error) {
	res, err := s.db.ExecContext(ctx, "UPDATE remote_servers SET key_renew_since = ? WHERE key_renew_since IS NULL", nowUTC())
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// Delete removes a server. Returns ErrRemoteNotFound if absent.
func (s *RemoteServerStore) Delete(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM remote_servers WHERE id = ?", id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrRemoteNotFound
	}
	return nil
}

const remoteCols = "id, label, url, allow_private, status, created_at, last_seen, last_error, key_renew_since, transport, ssh_target, remote_port, instance_id, (owner_secret != '') AS owner_stamp, key_kind, ssh_connected, supervisor"

// Get returns one server (without its key). Status is key_unreadable when the
// stored key cannot be decrypted.
func (s *RemoteServerStore) Get(ctx context.Context, id string) (*RemoteServer, error) {
	var rs RemoteServer
	err := s.db.GetContext(ctx, &rs, "SELECT "+remoteCols+" FROM remote_servers WHERE id = ?", id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrRemoteNotFound
	}
	if err != nil {
		return nil, err
	}
	if _, kerr := s.DecryptedKey(ctx, id); kerr != nil && errors.Is(kerr, ErrKeyUnreadable) {
		rs.Status = RemoteStatusKeyUnreadable
	}
	return &rs, nil
}

// List returns all servers ordered by creation, without keys. Servers whose
// key cannot be decrypted get status key_unreadable; others are unaffected.
func (s *RemoteServerStore) List(ctx context.Context) ([]RemoteServer, error) {
	var out []RemoteServer
	if err := s.db.SelectContext(ctx, &out, "SELECT "+remoteCols+" FROM remote_servers ORDER BY created_at, id"); err != nil {
		return nil, err
	}
	if out == nil {
		out = []RemoteServer{}
	}
	for i := range out {
		if _, err := s.DecryptedKey(ctx, out[i].ID); err != nil && errors.Is(err, ErrKeyUnreadable) {
			out[i].Status = RemoteStatusKeyUnreadable
		}
	}
	return out, nil
}

// ownerSuffix ends the envelope AAD of a server's owner secret, so it is never the API key's (the id alone) and the two cannot be swapped.
const ownerSuffix = "#owner-stamp"

func ownerAAD(id string) string { return id + ownerSuffix }

// SetOwnerSecret stores the secret this hub signs the server's owner stamps with (#11378), sealed like the API key. secret is 64 lower-case hex digits (hubowner.NewSecret).
func (s *RemoteServerStore) SetOwnerSecret(ctx context.Context, id, secret string) error {
	if !hubowner.ValidSecret(secret) {
		return errors.New("not a valid owner stamp secret")
	}
	if _, err := s.Get(ctx, id); err != nil {
		return err
	}
	box, err := s.getBox(ctx, true, false)
	if err != nil {
		return err
	}
	env, err := box.Seal(ownerAAD(id), []byte(secret))
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, "UPDATE remote_servers SET owner_secret = ? WHERE id = ?", env, id)
	return err
}

// OwnerSecret returns the server's owner stamp secret, for signing only: into a local variable, never stored on a struct, logged or put in an error. ok is false when there is none.
func (s *RemoteServerStore) OwnerSecret(ctx context.Context, id string) (secret string, ok bool, err error) {
	var env string
	if err := s.db.GetContext(ctx, &env, "SELECT owner_secret FROM remote_servers WHERE id = ?", id); errors.Is(err, sql.ErrNoRows) {
		return "", false, ErrRemoteNotFound
	} else if err != nil {
		return "", false, err
	}
	if env == "" {
		return "", false, nil
	}
	box, err := s.getBox(ctx, false, false)
	if err != nil {
		return "", false, err
	}
	pt, err := box.Open(ownerAAD(id), env)
	if err != nil {
		return "", false, unreadable(err)
	}
	secret = string(pt)
	secretbox.Zero(pt)
	return secret, true, nil
}

// DecryptedKey returns the remote's API key. It is for dialing only: use it
// into a local variable, never store it on a struct, log it, or put it in an
// error. Errors wrapping ErrKeyUnreadable mean the key cannot be decrypted.
func (s *RemoteServerStore) DecryptedKey(ctx context.Context, id string) (string, error) {
	var env string
	err := s.db.GetContext(ctx, &env, "SELECT api_key FROM remote_servers WHERE id = ?", id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrRemoteNotFound
	}
	if err != nil {
		return "", err
	}
	box, err := s.getBox(ctx, false, false)
	if err != nil {
		return "", err
	}
	pt, err := box.Open(id, env)
	if err != nil {
		return "", unreadable(err)
	}
	key := string(pt)
	secretbox.Zero(pt)
	return key, nil
}

// SetStatus records the outcome of a contact attempt. status online sets
// last_seen and clears last_error; other statuses record errMsg (truncated).
// errMsg must not contain key material.
// supervisorKindRe is the shape of a kind SetSupervisor keeps: a short lowercase word (the caller checks it is one sshprov knows); anything else is refused, so the column never holds what a far computer printed.
var supervisorKindRe = regexp.MustCompile(`^[a-z][a-z-]{0,19}$`)

// SetSupervisor records what keeps Coral up on a server (task #26611). Only the provisioner calls it, with a kind sshprov.SupervisorNote knows.
func (s *RemoteServerStore) SetSupervisor(ctx context.Context, id, kind string) error {
	if !supervisorKindRe.MatchString(kind) {
		return errors.New("not a supervisor kind")
	}
	res, err := s.db.ExecContext(ctx, "UPDATE remote_servers SET supervisor = ? WHERE id = ?", kind, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrRemoteNotFound
	}
	return nil
}

func (s *RemoteServerStore) SetStatus(ctx context.Context, id, status, errMsg string) error {
	if len(errMsg) > 500 {
		errMsg = errMsg[:500]
	}
	if status == RemoteStatusOnline {
		_, err := s.db.ExecContext(ctx,
			"UPDATE remote_servers SET status = ?, last_seen = ?, last_error = NULL WHERE id = ?", status, nowUTC(), id)
		return err
	}
	var e any
	if errMsg != "" {
		e = errMsg
	}
	_, err := s.db.ExecContext(ctx, "UPDATE remote_servers SET status = ?, last_error = ? WHERE id = ?", status, e, id)
	return err
}

// rotateUpdate and rotateID map a re-encrypted row back to its column and its server: an AAD that ends in the owner marker is an owner secret, any other an API key.
func rotateUpdate(aad string) string {
	if strings.HasPrefix(aad, googleAADPrefix) { // the Google refresh token (#20022)
		return "UPDATE google_connection SET refresh_token = ? WHERE id = 1 AND account_id = ?"
	}
	if strings.HasPrefix(aad, shareAADPrefix) { // a share provider's refresh token (#25474), keyed by provider id
		return "UPDATE share_connections SET refresh_token = ? WHERE provider_id = ?"
	}
	if strings.HasPrefix(aad, dropboxAADPrefix) { // the Dropbox refresh token (#14609)
		return "UPDATE dropbox_connection SET refresh_token = ? WHERE id = 1 AND account_id = ?"
	}
	if strings.HasSuffix(aad, ownerSuffix) {
		return "UPDATE remote_servers SET owner_secret = ? WHERE id = ?"
	}
	return "UPDATE remote_servers SET api_key = ? WHERE id = ?"
}

func rotateID(aad string) string {
	if strings.HasPrefix(aad, googleAADPrefix) {
		return strings.TrimPrefix(aad, googleAADPrefix)
	}
	if strings.HasPrefix(aad, dropboxAADPrefix) {
		return strings.TrimPrefix(aad, dropboxAADPrefix)
	}
	if strings.HasPrefix(aad, shareAADPrefix) { // "share-token:<provider>:<account>": a provider id has no ":", an account id may
		provider, _, _ := strings.Cut(strings.TrimPrefix(aad, shareAADPrefix), ":")
		return provider
	}
	return strings.TrimSuffix(aad, ownerSuffix)
}

// RotateMasterKey generates a new master key and re-encrypts every row in one
// transaction. On any failure the old key file and rows remain valid. Not
// supported when the key comes from CORAL_SECRET_KEY.
func (s *RemoteServerStore) RotateMasterKey(ctx context.Context) error {
	old, err := s.getBox(ctx, false, false)
	if err != nil {
		return err
	}
	if old.Source() == secretbox.SourceEnv {
		return fmt.Errorf("master key comes from %s; rotate it externally", secretbox.EnvKey)
	}
	next, commitKey, abortKey, err := secretbox.StageRotatedKey(s.dir)
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			abortKey()
		}
	}()

	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var rows []struct {
		ID          string `db:"id"`
		APIKey      string `db:"api_key"`
		OwnerSecret string `db:"owner_secret"`
	}
	if err := tx.SelectContext(ctx, &rows, "SELECT id, api_key, owner_secret FROM remote_servers"); err != nil {
		return err
	}
	in := make([]secretbox.Row, 0, 2*len(rows))
	for _, r := range rows {
		in = append(in, secretbox.Row{AAD: r.ID, Envelope: r.APIKey})
		if r.OwnerSecret != "" { // the owner stamp secret (#11378) is under the same master key and moves with it
			in = append(in, secretbox.Row{AAD: ownerAAD(r.ID), Envelope: r.OwnerSecret})
		}
	}
	var dbx struct {
		Account sql.NullString `db:"account_id"`
		Token   sql.NullString `db:"refresh_token"`
	}
	if err := tx.GetContext(ctx, &dbx, "SELECT account_id, refresh_token FROM dropbox_connection WHERE id = 1"); err == nil && dbx.Token.Valid && dbx.Account.Valid {
		in = append(in, secretbox.Row{AAD: dropboxAAD(dbx.Account.String), Envelope: dbx.Token.String}) // the Dropbox token moves with the key (#14609)
	} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var shares []struct {
		Provider string         `db:"provider_id"`
		Account  sql.NullString `db:"account_id"`
		Token    sql.NullString `db:"refresh_token"`
	}
	if err := tx.SelectContext(ctx, &shares, "SELECT provider_id, account_id, refresh_token FROM share_connections"); err != nil {
		return err
	}
	for _, sc := range shares {
		if sc.Token.Valid && sc.Account.Valid {
			in = append(in, secretbox.Row{AAD: shareAAD(sc.Provider, sc.Account.String), Envelope: sc.Token.String}) // a share provider's token moves with the key (#25474)
		}
	}
	var gg struct {
		Account sql.NullString `db:"account_id"`
		Token   sql.NullString `db:"refresh_token"`
	}
	if err := tx.GetContext(ctx, &gg, "SELECT account_id, refresh_token FROM google_connection WHERE id = 1"); err == nil && gg.Token.Valid && gg.Account.Valid {
		in = append(in, secretbox.Row{AAD: googleAAD(gg.Account.String), Envelope: gg.Token.String}) // the Google token moves with the key (#20022)
	} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	out, err := secretbox.Reencrypt(old, next, in)
	if err != nil {
		return err
	}
	for i, r := range out {
		if s.rotateFailAfter > 0 && i >= s.rotateFailAfter {
			return errors.New("simulated rotation failure")
		}
		if _, err := tx.ExecContext(ctx, rotateUpdate(r.AAD), r.Envelope, rotateID(r.AAD)); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	committed = true
	if err := commitKey(); err != nil {
		// Rows are now under the new key but the file still holds the old
		// one. Roll the rows back to the old key.
		abortKey()
		back, rerr := secretbox.Reencrypt(next, old, out)
		if rerr == nil {
			if tx2, terr := s.db.BeginTxx(ctx, nil); terr == nil {
				for _, r := range back {
					tx2.ExecContext(ctx, rotateUpdate(r.AAD), r.Envelope, rotateID(r.AAD))
				}
				tx2.Commit()
			}
		}
		return fmt.Errorf("install rotated key: %w", err)
	}
	s.mu.Lock()
	s.box, s.boxGen = next, masterKeyGen.Add(1) // every other store reloads the new key (#3698)
	s.mu.Unlock()
	return nil
}

// MAC is a keyed pseudonym of msg under label, with this install's master key (creating the key on first use when no encrypted row needs a key that is missing, as every other use of it does).
func (s *RemoteServerStore) MAC(ctx context.Context, label string, msg []byte) ([]byte, error) {
	box, err := s.getBox(ctx, true, false)
	if err != nil {
		return nil, err
	}
	return box.MAC(label, msg), nil
}
