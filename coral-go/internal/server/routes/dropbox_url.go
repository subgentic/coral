package routes

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/share"
)

// Task #26181: the link of an artifact's synced copy in the Operator's Dropbox, so an agent can send it beside the coral:// link. It is the Operator's own
// view of the file in the app's folder (the form the edits list already gives, dropbox_edit_decide.go): it opens only for the signed-in account, and it is
// not a share. The path is ids only (/v1/<hhh>/<doc>/v<n>-<d8>.<ext>). Every route that carries it refuses a Hub caller who is not the owner.

// dropboxAppsURL is Dropbox's web view of the Apps folder, which holds the sync app's folder (task #26567). It is the link when that folder's name is not
// known: it always exists, and the page that offers it says "Open the Coral folder inside Apps" (the dashboard and coral-agent compare a link with it).
const dropboxAppsURL = "https://www.dropbox.com/home/Apps"

// appFolderRetry is how long a lookup of the app folder that could ask Dropbox and failed (a network error, no stored file found) is not tried again.
const appFolderRetry = 10 * time.Minute

// dropboxFileURL is the web view of the file at inAppPath (the sync app's own path) when the app's folder is known, else the Apps folder. The folder's name
// is Dropbox's, so it is escaped as one path segment ("coralhub (1)"); the path is ids only.
func dropboxFileURL(folder, inAppPath string) string {
	if folder == "" || !strings.HasPrefix(inAppPath, "/") {
		return dropboxAppsURL
	}
	return dropboxAppsURL + "/" + url.PathEscape(folder) + inAppPath
}

// appFolder is the sync app's folder under /Apps for account, the connected one: the one stored, else learned now from a stored file through the share
// app and stored (task #26567: Dropbox names it per account and app, so it is never guessed). "" when it cannot be learned: no share sign-in to the same
// account, no stored file, or Dropbox did not answer (that is tried again after appFolderRetry). A connection made before this change learns it here, at
// its first link, with no new sign-in.
func (b *DropboxBackup) appFolder(ctx context.Context, account string) string {
	if f, err := b.d.store.AppFolder(ctx); err == nil && f != "" {
		return f
	}
	if account == "" {
		return ""
	}
	b.folderMu.Lock()
	defer b.folderMu.Unlock()
	if f, err := b.d.store.AppFolder(ctx); err == nil && f != "" {
		return f // learned while this one waited
	}
	if b.folderFor == account && time.Since(b.folderTried) < appFolderRetry {
		return ""
	}
	find := b.findAppFolder
	if find == nil {
		find = b.shareAppFolder
	}
	fileID, path, err := b.outbox.AStoredFile(ctx, account)
	if err != nil {
		return "" // nothing stored yet: asked again at the next link
	}
	lctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	name, err := find(lctx, account, fileID, path)
	if err != nil {
		if !errors.Is(err, share.ErrNotConnected) && !errors.Is(err, share.ErrUnavailable) && !errors.Is(err, share.ErrOtherAccount) {
			b.folderTried, b.folderFor = time.Now(), account // Dropbox was asked and could not say: not again for a while
		}
		return ""
	}
	if err := b.d.store.SetAppFolder(ctx, account, name); err != nil {
		return ""
	}
	return name
}

// shareAppFolder asks the Dropbox share provider, the one app that sees /Apps (ErrUnavailable when this build has none).
func (b *DropboxBackup) shareAppFolder(ctx context.Context, account, fileID, inAppPath string) (string, error) {
	if b.shares != nil {
		if p, ok := b.shares.Get(defaultShareProvider); ok {
			if f, ok := p.(interface {
				AppFolder(ctx context.Context, account, fileID, inAppPath string) (string, error)
			}); ok {
				return f.AppFolder(ctx, account, fileID, inAppPath)
			}
		}
	}
	return "", share.ErrUnavailable
}

// dropboxURLs is, per digest, the link of its newest version file the connected account has in Dropbox now. It is empty when the backup is not set up,
// Dropbox is not connected, the data folder looks copied from another computer, or the ledger cannot be read; a digest with no file there is absent.
func dropboxURLs(ctx context.Context, coralDir string, digests []string) map[string]string {
	b := dropboxBackupFor(coralDir)
	if b == nil || b.d == nil || b.outbox == nil || len(digests) == 0 {
		return nil
	}
	c, err := b.d.store.Get(ctx)
	if err != nil || !c.Connected || c.AccountID == "" || b.d.looksLikeCopy(ctx) {
		return nil
	}
	var ids []string
	for _, d := range digests {
		if objectNameRe.MatchString(d) {
			ids = append(ids, d)
		}
	}
	paths, err := b.outbox.StoredPaths(ctx, c.AccountID, ids)
	if err != nil {
		return nil
	}
	out := make(map[string]string, len(paths))
	if len(paths) == 0 {
		return out
	}
	folder := b.appFolder(ctx, c.AccountID)
	for d, p := range paths {
		out[d] = dropboxFileURL(folder, p)
	}
	return out
}

// dropboxURLOf is one digest's link, or nil (JSON null) when it has none.
func dropboxURLOf(r *http.Request, coralDir, digest string) *string {
	if u, ok := dropboxURLs(r.Context(), coralDir, []string{digest})[digest]; ok {
		return &u
	}
	return nil
}

// attachDropboxURLs sets each row's link (rows of a team's or every team's artifact list; a row that is not a stored artifact keeps null).
func (h *BoardHandler) attachDropboxURLs(r *http.Request, rows []teamArtifact) {
	if h.coralDir == "" || len(rows) == 0 {
		return
	}
	ids := make([]string, 0, len(rows))
	for i := range rows {
		ids = append(ids, rows[i].managed)
	}
	urls := dropboxURLs(r.Context(), h.coralDir, ids)
	for i := range rows {
		if u, ok := urls[rows[i].managed]; ok && rows[i].managed != "" {
			rows[i].DropboxURL = &u
		}
	}
}
