package routes

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29413 (coral-hub's #379033): a server collaborator on the owner routes was folded into the machine owner's stored identity in artifact comments, review drafts, and opened versions / stars. They are their own
// person on all of them (collab:<id>), hold the owner's rights as before, and the owner, a team machine's person and a plain Hub guest are unchanged. No stored row is rewritten.
func TestACollaboratorIsTheirOwnPersonOnCommentsDraftsOpenedAndStars(t *testing.T) {
	rig := newCmtRig(t)
	withLabel(t, cmtHubUser, nil)
	commentsPath := cp(cmtDoc)

	collabCall := func(method, path string) commentCaller {
		req := collabReq(t, method, path, collabOne)
		req.Header.Set(tunnel.HubRoleHeader, "owner") // the connector stamps the owner marker for a collaborator too
		r2 := httptest.NewRequest(method, path, nil)
		r2.Header = req.Header.Clone()
		c, status, code := rig.h.artifactCommentCaller(r2)
		require.Zero(t, status, code)
		return c
	}
	ownerCall := func(method, path string) commentCaller {
		r := httptest.NewRequest(method, path, nil)
		r.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
		r.Header.Set(tunnel.HubUserHeader, cmtHubUser)
		r.Header.Set(tunnel.HubRoleHeader, "owner")
		c, status, code := rig.h.artifactCommentCaller(r)
		require.Zero(t, status, code)
		return c
	}

	// 1. comments: the collaborator's author is their own, the owner's is the install's, and neither can edit or delete the other's as its author
	collab := collabCall("POST", commentsPath)
	owner := ownerCall("POST", commentsPath)
	assert.Equal(t, commentCallerOwner, collab.Kind, "the owner's rights are kept")
	assert.True(t, collab.ViaHub)
	assert.Equal(t, commentCollabIssuer, collab.Issuer)
	assert.Equal(t, collabOne, collab.Subject)
	assert.Equal(t, "install-owner-id", owner.Subject, "the owner is the install's owner id, as before")
	assert.NotEqual(t, owner.Issuer+"|"+owner.Subject, collab.Issuer+"|"+collab.Subject)
	ownerComment := &store.ArtifactComment{AuthorIssuer: owner.Issuer, AuthorSubject: owner.Subject}
	collabComment := &store.ArtifactComment{AuthorIssuer: collab.Issuer, AuthorSubject: collab.Subject}
	assert.True(t, owner.sameAuthor(ownerComment))
	assert.True(t, collab.sameAuthor(collabComment))
	assert.False(t, collab.sameAuthor(ownerComment), "a collaborator is not the owner's comment's author")
	assert.False(t, owner.sameAuthor(collabComment), "the owner is not a collaborator's comment's author")
	for _, action := range []string{commentEdit, commentDelete} {
		okOwn, _ := commentPolicy(collab, action, collabComment, false, true)
		okOther, _ := commentPolicy(collab, action, ownerComment, false, true)
		assert.True(t, okOwn, "a collaborator "+action+"s their own")
		assert.False(t, okOther, "a collaborator may not "+action+" the owner's comment as its author")
		okOwner, _ := commentPolicy(owner, action, collabComment, false, true)
		assert.False(t, okOwner, "the owner may not "+action+" a collaborator's comment as its author")
	}
	// what a viewer is shown: never "Owner" for a collaborator, "You" to themselves, and their id never leaves
	va := viewAuthor(owner, commentCallerOwner, collab.Issuer, collab.Subject, "Sam")
	assert.Equal(t, "Sam", va.Name)
	assert.Equal(t, "collaborator", va.Subject)
	assert.Equal(t, commentYouLabel, viewAuthor(collab, commentCallerOwner, collab.Issuer, collab.Subject, "Sam").Name)
	assert.Equal(t, commentCollabLabel, viewAuthor(owner, commentCallerOwner, collab.Issuer, collab.Subject, "").Name)
	assert.Equal(t, commentOwnerLabel, viewAuthor(collab, commentCallerOwner, owner.Issuer, owner.Subject, "").Name, "the owner is still the Owner")
	// the Inbox byline names them
	assert.Equal(t, "collab:"+collabOne, commentActorName(collab))
	assert.Equal(t, "Operator", commentActorName(owner))

	// 2. review drafts: separate keys, the owner's the install's
	draftKey := func(req *http.Request) string {
		w := httptest.NewRecorder()
		key, _, ok := rig.h.reviewDraftOwner(w, req)
		require.True(t, ok, w.Body.String())
		return key
	}
	dreq := func(base *http.Request) *http.Request {
		r := httptest.NewRequest("GET", "/api/artifacts/"+cmtDoc+"/review-drafts", nil)
		r.Header = base.Header.Clone()
		return r
	}
	ob := hubReq(t, "GET", "/x", "owner", cmtHubUser)
	cb := collabReq(t, "GET", "/x", collabOne)
	cb.Header.Set(tunnel.HubRoleHeader, "owner")
	ownerKey, collabKey := draftKey(dreq(ob)), draftKey(dreq(cb))
	assert.NotEqual(t, ownerKey, collabKey, "a collaborator's drafts do not collide with the owner's")
	assert.Equal(t, commentCollabIssuer+"|"+collabOne, collabKey)

	// 3. opened versions and stars: the person key
	assert.Equal(t, "collab:"+collabOne, personKeyOf(callerIdentity{Owner: true, Collab: true, HubUserID: collabOne}))
	assert.Equal(t, ownerPersonKey, personKeyOf(callerIdentity{Owner: true}), "the Hub owner keeps the constant key")
	assert.Equal(t, "hub:org-1:u1", personKeyOf(callerIdentity{Owner: true, Team: true, Org: "org-1", HubUserID: "u1"}), "a team machine's person is unchanged")
	assert.NotEqual(t, personKeyOf(callerIdentity{Owner: true, Collab: true, HubUserID: collabOne}), personKeyOf(callerIdentity{Owner: true, Collab: true, HubUserID: "other"}), "two collaborators are two people")
}
