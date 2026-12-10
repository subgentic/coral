package routes

// The Dropbox share provider's sync side (task #25474): the backup's own connection (Coral's App Folder app), which uploads the copy into "Shared from
// Coral" and makes links. It is what internal/share/dropboxshare.Sync asks for, so the share provider never holds the backup's token. An upload does not
// depend on background sync (auto-sync) being on: it is the Share press that uploads (or copies the backup's own file of the same bytes).

import (
	"context"
	"errors"

	"github.com/subgentic/coral/internal/dropbox"
	"github.com/subgentic/coral/internal/share"
)

// syncSession is the backup connection one share request already holds (the client and a fresh access token), so the provider's steps do not refresh again.
type syncSession struct {
	cl              *dropbox.Client
	access, account string
}

type syncSessionKey struct{}

func withSyncSession(ctx context.Context, cl *dropbox.Client, access, account string) context.Context {
	return context.WithValue(ctx, syncSessionKey{}, syncSession{cl: cl, access: access, account: account})
}

// dropboxSync adapts the backup to dropboxshare.Sync.
type dropboxSync struct{ b *DropboxBackup }

func (s dropboxSync) session(ctx context.Context) (syncSession, error) {
	if ss, ok := ctx.Value(syncSessionKey{}).(syncSession); ok {
		return ss, nil
	}
	cl, access, account, err := s.b.dropboxAccess(ctx)
	if err != nil {
		return syncSession{}, share.ErrNotConnected
	}
	return syncSession{cl: cl, access: access, account: account}, nil
}

// Upload puts the file's bytes at f.Path in the backup's Dropbox: a copy inside Dropbox of the backup's own file of the same bytes, else an upload (never over a file there).
func (s dropboxSync) Upload(ctx context.Context, f share.File) (share.Handle, error) {
	ss, err := s.session(ctx)
	if err != nil {
		return share.Handle{}, err
	}
	meta, err := s.b.copyToShare(ctx, ss.cl, ss.access, ss.account, f.Digest, f.Data, f.Path)
	if err != nil {
		return share.Handle{}, err
	}
	return share.Handle{ID: meta.FileID, Path: f.Path, Rev: meta.Rev, Hash: meta.ContentHash, Account: ss.account}, nil
}

// CreateLink makes a link to the uploaded copy, view only. A link the copy already has (it cannot, but Dropbox might say so) is read rather than guessed.
func (s dropboxSync) CreateLink(ctx context.Context, h share.Handle, set share.LinkSettings) (share.Link, error) {
	ss, err := s.session(ctx)
	if err != nil {
		return share.Link{}, err
	}
	l, err := ss.cl.CreateLink(ctx, ss.access, h.Path, dropbox.Audience(set.Audience), set.Expires)
	if errors.Is(err, dropbox.ErrLinkExists) {
		var links []dropbox.Link
		if links, err = ss.cl.SharedLinks(ctx, ss.access, h.Path); err == nil && len(links) > 0 {
			l = links[0]
		} else if err == nil {
			err = dropbox.ErrBadLink
		}
	}
	if err != nil {
		return share.Link{}, err
	}
	return share.Link{URL: l.URL, Audience: string(l.Audience), Expires: l.Expires}, nil
}
