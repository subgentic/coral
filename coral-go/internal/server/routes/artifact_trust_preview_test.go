package routes

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #14730 (design v3, Security's conditions): the owner trusts ONE exact version (its digest) of an HTML file so the viewer runs its scripts; only a person (never an agent's token); per digest; undoable at
// once; only HTML; and a read is never an error for a file that cannot run scripts (the page treats every answer but a clean "trusted" as "no scripts").
func TestTrustPreviewRoute(t *testing.T) {
	rig := newPruneRig(t)
	html1, _, err := storeArtifact(rig.coralDir, "s1", "page.html", "text/html", []byte("<script>1</script>"))
	require.NoError(t, err)
	html2, _, err := storeArtifact(rig.coralDir, "s1", "page.html", "text/html", []byte("<script>2</script>")) // a newer version: another digest
	require.NoError(t, err)
	text, _, err := storeArtifact(rig.coralDir, "s1", "notes.txt", "text/plain", []byte("hello"))
	require.NoError(t, err)
	require.NotEqual(t, html1, html2)

	call := func(method, id string, hdr map[string]string) (int, map[string]any) {
		req, err := http.NewRequest(method, rig.srv.URL+"/api/artifacts/"+id+"/trust-preview", nil)
		require.NoError(t, err)
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var out map[string]any
		_ = json.Unmarshal(raw, &out)
		return resp.StatusCode, out
	}
	dash := map[string]string{testDashboardHeader: "1"}
	agent := map[string]string{testAgentHeader: "s1"}

	// an agent's token never reads, trusts or undoes: scripts are the person's decision
	for _, m := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		code, _ := call(m, html1, agent)
		assert.Equal(t, http.StatusForbidden, code, "an agent's %s is refused", m)
	}
	code, out := call(http.MethodGet, html1, dash)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, false, out["trusted"], "nothing is trusted by default, and the agent's refused PUT trusted nothing")

	// ids that are not a whole digest, and files that do not exist
	code, _ = call(http.MethodPut, "abc", dash)
	assert.Equal(t, http.StatusBadRequest, code)
	code, _ = call(http.MethodPut, strings.ToUpper(html1), dash)
	assert.Equal(t, http.StatusBadRequest, code, "only the lower-case digest")
	code, _ = call(http.MethodPut, strings.Repeat("0", 64), dash)
	assert.Equal(t, http.StatusNotFound, code)

	// the owner trusts one version; it reads back; the other version stays untrusted (per exact bytes)
	code, out = call(http.MethodPut, html1, dash)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, true, out["trusted"])
	_, out = call(http.MethodGet, html1, dash)
	assert.Equal(t, true, out["trusted"], "the trusted version reads trusted")
	_, out = call(http.MethodGet, html2, dash)
	assert.Equal(t, false, out["trusted"], "a newer version has another digest and is untrusted")
	code, _ = call(http.MethodPut, html1, dash)
	assert.Equal(t, http.StatusOK, code, "trusting twice is harmless")

	// undo: at once, the record is gone
	code, out = call(http.MethodDelete, html1, dash)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, false, out["trusted"])
	_, out = call(http.MethodGet, html1, dash)
	assert.Equal(t, false, out["trusted"], "Turn off takes effect at once")

	// only HTML can be trusted; reading a file that cannot run scripts is simply "not trusted"
	code, out = call(http.MethodPut, text, dash)
	assert.Equal(t, http.StatusUnsupportedMediaType, code)
	assert.Equal(t, "not_html", out["code"])
	code, out = call(http.MethodGet, text, dash)
	assert.Equal(t, http.StatusOK, code)
	assert.Equal(t, false, out["trusted"])
}

// #622 (design revision 4, Security's conditions for step 3b): a "Run scripts" click is remembered per RECORD, never per digest. The server finds the record from its own store; the same
// bytes from another team or uploader ask again; a doc the digest has no record of, or a view with 0 or 2+ documents, remembers nothing; the digest-only rows are gone.
func TestTrustPreviewIsRememberedPerRecord(t *testing.T) {
	rig := newPruneRig(t)
	body := []byte("<script>same bytes</script>")
	digest, _, err := storeArtifact(rig.coralDir, "s1", "page.html", "text/html", body)
	require.NoError(t, err)
	setBoard := func(session, board string) string { // the record as an upload on a board writes it (Board from the uploader's credential); its document id back
		path := filepath.Join(uploadsDir(rig.coralDir, session), digest+".json")
		raw, err := os.ReadFile(path)
		require.NoError(t, err)
		var m map[string]any
		require.NoError(t, json.Unmarshal(raw, &m))
		m["board"] = board
		raw, err = json.Marshal(m)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(path, raw, 0o600))
		doc, _ := m["doc_id"].(string)
		require.Regexp(t, `^[0-9a-f]{32}$`, doc, "an upload record has a document id")
		return doc
	}
	docA := setBoard("s1", "team-a")
	call := func(method, query string) (int, map[string]any) {
		req, err := http.NewRequest(method, rig.srv.URL+"/api/artifacts/"+digest+"/trust-preview"+query, nil)
		require.NoError(t, err)
		req.Header.Set(testDashboardHeader, "1")
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var out map[string]any
		_ = json.Unmarshal(raw, &out)
		return resp.StatusCode, out
	}

	// the digest-only table is gone: an old row cannot grant anything
	var n int
	require.NoError(t, rig.h.db.Get(&n, "SELECT COUNT(*) FROM sqlite_master WHERE name = 'artifact_preview_trust'"))
	assert.Equal(t, 0, n, "the digest-only trust table is dropped")

	// one record: remembered for it, from a bare link too
	code, out := call(http.MethodPut, "?board=team-a")
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, true, out["trusted"])
	assert.Equal(t, true, out["remembered"])
	_, out = call(http.MethodGet, "")
	assert.Equal(t, true, out["trusted"], "a bare link that matches exactly one record uses it")
	_, out = call(http.MethodGet, "?doc="+docA)
	assert.Equal(t, true, out["trusted"], "the record's own document id")

	// the same bytes uploaded by someone else on another team: another document, which asks again
	_, _, err = storeArtifact(rig.coralDir, "s2", "copy.html", "text/html", body)
	require.NoError(t, err)
	docB := setBoard("s2", "team-b")
	require.NotEqual(t, docA, docB)
	_, out = call(http.MethodGet, "?board=team-b")
	assert.Equal(t, false, out["trusted"], "the same bytes on another team ask again")
	assert.Equal(t, true, out["remembered"], "and that team's one record can remember its own click")
	_, out = call(http.MethodGet, "?board=team-a")
	assert.Equal(t, true, out["trusted"], "the first team's click stands")
	_, out = call(http.MethodGet, "")
	assert.Equal(t, false, out["trusted"], "a bare link to two records asks every time")
	assert.Equal(t, false, out["remembered"])
	code, out = call(http.MethodPut, "")
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, true, out["trusted"], "runs this once")
	assert.Equal(t, false, out["remembered"], "and remembers nothing")
	_, out = call(http.MethodGet, "?board=team-b")
	assert.Equal(t, false, out["trusted"], "the bare click wrote no record for team b")

	// a second uploader on the SAME board: two documents in one view, nothing is remembered there
	_, _, err = storeArtifact(rig.coralDir, "s3", "again.html", "text/html", body)
	require.NoError(t, err)
	setBoard("s3", "team-b")
	code, out = call(http.MethodPut, "?board=team-b")
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, false, out["remembered"], "two uploads of the same bytes on one board: no single record")
	_, out = call(http.MethodGet, "?board=team-b")
	assert.Equal(t, false, out["trusted"])
	// ...unless the caller names one of them
	_, out = call(http.MethodPut, "?board=team-b&doc="+docB)
	assert.Equal(t, true, out["remembered"])
	_, out = call(http.MethodGet, "?doc="+docB)
	assert.Equal(t, true, out["trusted"])

	// a document id that is not a record of this digest, or not on the board named, remembers nothing
	other, _, err := storeArtifact(rig.coralDir, "s4", "other.html", "text/html", []byte("<p>other</p>"))
	require.NoError(t, err)
	raw, err := os.ReadFile(filepath.Join(uploadsDir(rig.coralDir, "s4"), other+".json"))
	require.NoError(t, err)
	var om map[string]any
	require.NoError(t, json.Unmarshal(raw, &om))
	otherDoc, _ := om["doc_id"].(string)
	_, out = call(http.MethodPut, "?doc="+otherDoc)
	assert.Equal(t, false, out["remembered"], "another file's document")
	_, out = call(http.MethodPut, "?doc="+strings.Repeat("e", 32))
	assert.Equal(t, false, out["remembered"], "a document id nobody has")
	_, out = call(http.MethodGet, "?doc="+docA+"&board=team-b")
	assert.Equal(t, false, out["trusted"], "team a's document seen from team b's view")

	// Turn off is per record
	_, out = call(http.MethodDelete, "?board=team-a")
	assert.Equal(t, false, out["trusted"])
	_, out = call(http.MethodGet, "?board=team-a")
	assert.Equal(t, false, out["trusted"], "off for team a")
	_, out = call(http.MethodGet, "?doc="+docB)
	assert.Equal(t, true, out["trusted"], "team b's record is untouched")
	// Turn off in a view that is ambiguous (two documents on team b) still turns off every document it could mean, and no other (Security, 3b review 2)
	_, out = call(http.MethodPut, "?board=team-a")
	require.Equal(t, true, out["remembered"])
	_, out = call(http.MethodDelete, "?board=team-b")
	assert.Equal(t, false, out["remembered"], "the view is still ambiguous")
	_, out = call(http.MethodGet, "?doc="+docB)
	assert.Equal(t, false, out["trusted"], "team b's trusted record is off after Turn off in its ambiguous view")
	_, out = call(http.MethodGet, "?board=team-a")
	assert.Equal(t, true, out["trusted"], "team a's record is not in team b's view and stays")
	_, _ = call(http.MethodDelete, "")
	_, out = call(http.MethodGet, "?board=team-a")
	assert.Equal(t, false, out["trusted"], "Turn off from a bare link turns off every record of the digest")

	// a received row is a document of its own
	sum := sha256.Sum256([]byte("team-c"))
	dir := filepath.Join(rig.coralDir, "artifacts", "received", hex.EncodeToString(sum[:16]))
	require.NoError(t, os.MkdirAll(dir, 0o700))
	row, _ := json.Marshal(crossTeamArtifactRecord{ID: digest, Name: "page.html", Board: "team-c", OtherBoard: "team-a", Server: "local", DocID: strings.Repeat("c", 32)})
	require.NoError(t, os.WriteFile(filepath.Join(dir, digest+".json"), row, 0o600))
	_, out = call(http.MethodGet, "?board=team-c")
	assert.Equal(t, false, out["trusted"], "received from another team: asks again")
	_, out = call(http.MethodPut, "?board=team-c")
	assert.Equal(t, true, out["remembered"], "the received row's document")
	// a row in another board's folder is not that board's
	row, _ = json.Marshal(crossTeamArtifactRecord{ID: digest, Name: "page.html", Board: "team-d", Server: "local", DocID: strings.Repeat("d", 32)})
	require.NoError(t, os.WriteFile(filepath.Join(dir, digest+".json"), row, 0o600))
	_, out = call(http.MethodGet, "?board=team-d")
	assert.Equal(t, false, out["remembered"], "a row filed under another board's folder counts for nothing")

	// what the view may say: one doc, one board, well formed
	for _, q := range []string{"?doc=xyz", "?doc=" + strings.Repeat("A", 32), "?doc=" + docA + "&doc=" + docB, "?board=a&board=b", "?board=" + strings.Repeat("x", 257), "?board=%01x"} {
		code, _ := call(http.MethodGet, q)
		assert.Equal(t, http.StatusBadRequest, code, q)
	}
}

func TestTrustableMediaTypeIsHTMLOnly(t *testing.T) {
	for mt, want := range map[string]bool{"text/html": true, "text/html; charset=utf-8": true, "TEXT/HTML": true, "application/xhtml+xml": true,
		"image/svg+xml": false, "application/pdf": false, "text/javascript": false, "text/plain": false, "": false, "application/octet-stream": false} {
		assert.Equal(t, want, trustableMediaType(mt), mt)
	}
}
