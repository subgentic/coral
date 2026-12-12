package routes

import (
	"context"
	"net/http"
)

// Task #26181: the link of an artifact's synced copy in the Operator's Dropbox, so an agent can send it beside the coral:// link. It is the Operator's own
// view of the file in the app's folder (the form the edits list already gives, dropbox_edit_decide.go): it opens only for the signed-in account, and it is
// not a share. The path is ids only (/v1/<hhh>/<doc>/v<n>-<d8>.<ext>). Every route that carries it refuses a Hub caller who is not the owner.

// dropboxFileURLPrefix is the start of every such link.
const dropboxFileURLPrefix = "https://www.dropbox.com/home/Apps/" + dropboxAppFolder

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
	for d, p := range paths {
		out[d] = dropboxFileURLPrefix + p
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
