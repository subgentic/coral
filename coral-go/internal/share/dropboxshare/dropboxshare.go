// Package dropboxshare is the Dropbox share provider (task #25474), the first implementation of internal/share.Provider.
//
// Dropbox refuses sharing/add_file_member for an App Folder app ("Your API app is an App Folder app. It is not allowed to access this API function"), and
// Coral's backup app is one. So Dropbox sharing uses TWO connections to the same Dropbox account:
//
//   - the sync connection (the App Folder app, owned by the backup code in internal/server/routes) uploads the copy into "Shared from Coral" and makes links.
//     It is reached through the Sync interface, so this package never holds that token and a share works with background sync switched off;
//   - the share connection (this package: Coral's SECOND Dropbox app, config.DropboxShareAppKey) asks for sharing.write and files.metadata.read only, never
//     files.content.*, and does one thing: adds people to the uploaded copy by email. Its token is kept per provider id in store.ShareConnectionStore,
//     separate from the sync token; Disconnect removes it.
//
// Finding the file. The share app does not own the copy: the App Folder app made it at /Apps/<the sync app's folder>/Shared from Coral/<team>/<name>, and the
// answer to the upload names it by file id ("id:..."), which Dropbox accepts as a path from any app of the same account that may read metadata. So the share
// app first reads the file by that id and checks it is the very file that was uploaded (same id, same content hash). If the id is not found it looks under
// /Apps/<folder>/<path the upload used> for every app folder it can list and takes only a file whose id is the uploaded one. A different account, an unreadable
// file or a changed copy is refused, never shared. NOT yet exercised against live Dropbox (needs the Operator's second app key): the tests use a fake.
package dropboxshare

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/dropbox"
	"github.com/subgentic/coral/internal/share"
	"github.com/subgentic/coral/internal/store"
)

// ProviderID is this provider's id: its row in the token store, its routes and its entry in the dialog.
const ProviderID = "dropbox"

// Sync is the backup's own (App Folder) connection, which uploads the copy and makes links. The share provider never sees its token.
type Sync interface {
	Upload(ctx context.Context, f share.File) (share.Handle, error)
	CreateLink(ctx context.Context, h share.Handle, s share.LinkSettings) (share.Link, error)
}

// Tokens is the share connection's token store, keyed by provider id (store.ShareConnectionStore).
type Tokens interface {
	Save(ctx context.Context, provider, accountID, refreshToken string) error
	RefreshToken(ctx context.Context, provider string) (token, account string, err error)
	Get(ctx context.Context, provider string) (*store.ShareConnection, error)
	SetState(ctx context.Context, provider, state string) error
	Disconnect(ctx context.Context, provider string) error
}

// Provider is the Dropbox share provider.
type Provider struct {
	// Key is the share app's key now ("" when none is built in or set: the provider is then unavailable and hidden).
	Key func() string
	// Client makes a client for Dropbox with the key.
	Client func(appKey string) *dropbox.Client
	Tokens Tokens
	Sync   Sync
	// Port is the loopback port of the one-shot sign-in callback.
	Port int

	flows *dropbox.Flows
}

// New makes the provider. The sign-in flow state is held in memory only.
func New(key func() string, client func(string) *dropbox.Client, tokens Tokens, sync Sync, port int) *Provider {
	return &Provider{Key: key, Client: client, Tokens: tokens, Sync: sync, Port: port, flows: dropbox.NewFlows()}
}

var _ share.Provider = (*Provider)(nil)

// ID is "dropbox".
func (p *Provider) ID() string { return ProviderID }

// Label is what the dialog calls it.
func (p *Provider) Label() string { return "Dropbox" }

// Capabilities: links always (through the sync app, which needs no share key) and people by email only when a share key exists (through the share app).
func (p *Provider) Capabilities() share.Capabilities {
	return share.Capabilities{Email: p.Key() != "", Link: true, LinkAudiences: []string{string(dropbox.AudiencePublic), string(dropbox.AudienceTeam)}}
}

// Status is what the dialog shows. The provider is always available (links need no share key); connected means the SHARE sign-in (the one email needs) is stored.
func (p *Provider) Status(ctx context.Context) (share.Status, error) {
	st := share.Status{Available: true, Pending: p.flows.Pending()}
	c, err := p.Tokens.Get(ctx, ProviderID)
	if err != nil {
		return st, err
	}
	st.Connected, st.Account = c.Connected, c.AccountID
	st.Reconnect = !c.Connected && c.State == store.ShareStateReconnect
	return st, nil
}

// Connect starts the share app's sign-in: PKCE, loopback callback, only the share scopes. The browser returns to the one-shot listener, which stores the token.
func (p *Provider) Connect(_ context.Context, binding string) (string, *http.Cookie, error) {
	key := p.Key()
	if key == "" {
		return "", nil, share.ErrUnavailable
	}
	redirect, err := dropbox.ServeCallbackOnce(p.Port, dropbox.FlowTTL, p.finish)
	if err != nil {
		return "", nil, share.ErrBusy
	}
	u, err := p.flows.StartScoped(key, redirect, binding, dropbox.ShareScopes)
	if err != nil {
		return "", nil, err
	}
	return u, &http.Cookie{Name: dropbox.FlowCookie, Value: binding, Path: dropbox.CallbackPath, MaxAge: int(dropbox.FlowTTL / time.Second), HttpOnly: true, SameSite: http.SameSiteLaxMode}, nil
}

// finish handles the browser's return; its answer is the text the browser shows. A failure changes nothing stored.
func (p *Provider) finish(res dropbox.CallbackResult) string {
	const didNotFinish = "Dropbox sharing sign-in didn't finish. Go back to Coral and try again."
	verifier, redirect, ok := p.flows.Take(res.State, res.Binding)
	if !ok || res.Error != "" || res.Code == "" {
		return didNotFinish
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	tok, err := p.Client(p.Key()).Exchange(ctx, res.Code, verifier, redirect)
	if err != nil || tok.Refresh == "" || tok.AccountID == "" {
		return didNotFinish
	}
	old, _, _ := p.Tokens.RefreshToken(ctx, ProviderID) // the sign-in this one replaces, revoked once the new one is saved
	if err := p.Tokens.Save(ctx, ProviderID, tok.AccountID, tok.Refresh); err != nil {
		return didNotFinish
	}
	if old != "" && old != tok.Refresh {
		p.revoke(ctx, old)
	}
	return "Connected for sharing. You can close this tab."
}

// revoke ends a refresh token at Dropbox, best effort.
func (p *Provider) revoke(ctx context.Context, refresh string) {
	cl := p.Client(p.Key())
	if access, err := cl.Refresh(ctx, refresh); err == nil {
		_ = cl.Revoke(ctx, access)
	}
}

// Disconnect revokes at Dropbox first, then forgets the share sign-in here whatever that did. The backup's sign-in is never touched.
func (p *Provider) Disconnect(ctx context.Context) error {
	if tok, _, err := p.Tokens.RefreshToken(ctx, ProviderID); err == nil && p.Key() != "" {
		p.revoke(ctx, tok)
	}
	return p.Tokens.Disconnect(ctx, ProviderID)
}

// Upload puts the copy where the share app can see it: through the sync connection, whether or not background sync is on.
func (p *Provider) Upload(ctx context.Context, f share.File) (share.Handle, error) {
	return p.Sync.Upload(ctx, f)
}

// CreateLink makes a link through the sync connection (links work for an App Folder app; only email does not).
func (p *Provider) CreateLink(ctx context.Context, h share.Handle, s share.LinkSettings) (share.Link, error) {
	return p.Sync.CreateLink(ctx, h, s)
}

// maxAppFolders is how many folders under /Apps the lookup by path tries.
const maxAppFolders = 50

// ShareByEmail adds the people to the uploaded copy, view only, through the share app. See the package comment for how the file is found.
func (p *Provider) ShareByEmail(ctx context.Context, h share.Handle, emails []string, role share.Role) error {
	if role != share.RoleViewer {
		return share.ErrUnsupported
	}
	if p.Key() == "" {
		return share.ErrUnavailable
	}
	refresh, account, err := p.Tokens.RefreshToken(ctx, ProviderID)
	if err != nil {
		if errors.Is(err, store.ErrNoShareConnection) {
			return share.ErrNotConnected
		}
		return err
	}
	if h.Account != "" && h.Account != account {
		return share.ErrOtherAccount // the share app is signed in to another Dropbox: it cannot see this copy, and must not be sent after it
	}
	cl := p.Client(p.Key())
	access, err := cl.Refresh(ctx, refresh)
	if err != nil {
		if errors.Is(err, dropbox.ErrInvalidGrant) {
			_ = p.Tokens.SetState(ctx, ProviderID, store.ShareStateReconnect)
			return share.ErrSignInAgain
		}
		return err
	}
	id, err := p.locate(ctx, cl, access, h)
	if err != nil {
		return err
	}
	if err := cl.AddFileMembers(ctx, access, id, emails); err != nil {
		if errors.Is(err, dropbox.ErrMissingScope) {
			return share.ErrSignInAgain
		}
		return err
	}
	return nil
}

// Unshare removes every member from the copy through the share app, the one connection Dropbox lets do it (the App Folder app's attempt is refused).
// Nothing to undo (not connected, no key, another account, a copy that is gone) is reported as that, for the caller to go on.
func (p *Provider) Unshare(ctx context.Context, h share.Handle) error {
	if p.Key() == "" {
		return share.ErrUnavailable
	}
	refresh, account, err := p.Tokens.RefreshToken(ctx, ProviderID)
	if err != nil {
		if errors.Is(err, store.ErrNoShareConnection) {
			return share.ErrNotConnected
		}
		return err
	}
	if h.Account != "" && h.Account != account {
		return share.ErrOtherAccount
	}
	cl := p.Client(p.Key())
	access, err := cl.Refresh(ctx, refresh)
	if err != nil {
		if errors.Is(err, dropbox.ErrInvalidGrant) {
			_ = p.Tokens.SetState(ctx, ProviderID, store.ShareStateReconnect)
			return share.ErrSignInAgain
		}
		return err
	}
	id, err := p.locate(ctx, cl, access, h)
	if err != nil {
		return err
	}
	if err := cl.UnshareFile(ctx, access, id); err != nil {
		if errors.Is(err, dropbox.ErrMissingScope) {
			return share.ErrSignInAgain
		}
		return err
	}
	return nil
}

// AppFolder is the name of the sync app's folder under /Apps in this Dropbox (task #26567), learned from a file the sync app stored: fileID is its id and
// inAppPath its path as the sync app sees it ("/v1/..."). Dropbox names that folder per account and per app (coralhub, coralhub2.0, "coralhub (1)", a
// rename), and an App Folder app is never told it, so only this app, which sees the whole Dropbox, can read it. The file is read by its id first: its full
// path is /Apps/<folder><inAppPath>. If the id is not found, each folder under /Apps is tried for a file at inAppPath with that id. The name is never
// guessed: ErrFileNotFound when no folder holds that very file; ErrNotConnected, ErrUnavailable or ErrOtherAccount when this app cannot look.
func (p *Provider) AppFolder(ctx context.Context, account, fileID, inAppPath string) (string, error) {
	if p.Key() == "" {
		return "", share.ErrUnavailable
	}
	if !strings.HasPrefix(fileID, "id:") || !strings.HasPrefix(inAppPath, "/") {
		return "", share.ErrFileNotFound
	}
	refresh, shareAccount, err := p.Tokens.RefreshToken(ctx, ProviderID)
	if err != nil {
		if errors.Is(err, store.ErrNoShareConnection) {
			return "", share.ErrNotConnected
		}
		return "", err
	}
	if account == "" || account != shareAccount {
		return "", share.ErrOtherAccount // another Dropbox: its folders say nothing about this one
	}
	cl := p.Client(p.Key())
	access, err := cl.Refresh(ctx, refresh)
	if err != nil {
		if errors.Is(err, dropbox.ErrInvalidGrant) {
			_ = p.Tokens.SetState(ctx, ProviderID, store.ShareStateReconnect)
			return "", share.ErrSignInAgain
		}
		return "", err
	}
	m, err := cl.Metadata(ctx, access, fileID)
	if err == nil && m.FileID == fileID {
		if name, ok := appFolderOf(m.PathDisplay, inAppPath); ok {
			return name, nil
		}
	} else if err != nil && !errors.Is(err, dropbox.ErrNotFound) {
		return "", err
	}
	folders, err := cl.FolderNames(ctx, access, "/Apps")
	if err != nil {
		if errors.Is(err, dropbox.ErrNotFound) {
			return "", share.ErrFileNotFound
		}
		return "", err
	}
	for i, name := range folders {
		if i >= maxAppFolders {
			break
		}
		m, err := cl.Metadata(ctx, access, "/Apps/"+name+inAppPath)
		if err == nil && m.FileID == fileID && validFolderName(name) {
			return name, nil
		}
		if err != nil && !errors.Is(err, dropbox.ErrNotFound) {
			return "", err
		}
	}
	return "", share.ErrFileNotFound
}

// appFolderOf is the folder in full, a path /Apps/<folder><inAppPath>, or false when full is not that shape (Dropbox keeps the case it was given, so the
// two ends are compared without case).
func appFolderOf(full, inAppPath string) (string, bool) {
	const apps = "/apps/"
	if len(full) <= len(apps)+len(inAppPath) || !strings.EqualFold(full[:len(apps)], apps) || !strings.EqualFold(full[len(full)-len(inAppPath):], inAppPath) {
		return "", false
	}
	name := full[len(apps) : len(full)-len(inAppPath)]
	return name, validFolderName(name)
}

// validFolderName is one folder name: not empty, no slash, no control character, not . or .., at most 255 bytes.
func validFolderName(name string) bool {
	if name == "" || name == "." || name == ".." || len(name) > 255 || strings.Contains(name, "/") {
		return false
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

// locate finds the uploaded copy as the share app sees it and returns its file id, after checking it is the uploaded file.
func (p *Provider) locate(ctx context.Context, cl *dropbox.Client, access string, h share.Handle) (string, error) {
	if !strings.HasPrefix(h.ID, "id:") {
		return "", share.ErrFileNotFound
	}
	same := func(m dropbox.Meta) bool {
		return m.FileID == h.ID && (h.Hash == "" || m.ContentHash == "" || m.ContentHash == h.Hash)
	}
	m, err := cl.Metadata(ctx, access, h.ID) // an id is a path to Dropbox
	if err == nil {
		if same(m) {
			return h.ID, nil
		}
		return "", share.ErrFileNotFound // there is a file by that id and it is not these bytes: not shared
	}
	if !errors.Is(err, dropbox.ErrNotFound) {
		return "", err
	}
	if !strings.HasPrefix(h.Path, "/") {
		return "", share.ErrFileNotFound
	}
	folders, err := cl.FolderNames(ctx, access, "/Apps")
	if err != nil {
		if errors.Is(err, dropbox.ErrNotFound) {
			return "", share.ErrFileNotFound
		}
		return "", err
	}
	for i, name := range folders {
		if i >= maxAppFolders {
			break
		}
		m, err := cl.Metadata(ctx, access, "/Apps/"+name+h.Path)
		if err == nil && same(m) {
			return m.FileID, nil
		}
		if err != nil && !errors.Is(err, dropbox.ErrNotFound) {
			return "", err
		}
	}
	return "", share.ErrFileNotFound
}
