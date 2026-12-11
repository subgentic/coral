package routes

// The skills test rig, as skillsroutes' tests have it (skills_agent_test.go, skills_operator_test.go, skills_attach_live_test.go, skills_publish_test.go), for the tests that stay in routes
// because they need its Needs you, its sessions, its Activity record, its key-only read notice or the Hub's reads (task #25656). The handler's home folder is set through SetHome.

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/skills"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

type skillsEnv struct {
	t      *testing.T
	h      *SkillsHandler
	ss     *store.SessionStore
	router chi.Router
	dir    string
}

func newSkillsEnv(t *testing.T) *skillsEnv {
	t.Helper()
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "skills.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	cfg := &config.Config{}
	dir := t.TempDir()
	cfg.UseCoralDir(dir)
	h := NewSkillsHandler(db, cfg)
	r := chi.NewRouter()
	r.Get("/api/agent/skills", h.ListSkills)
	r.Get("/api/agent/skills/search", h.SearchSkills)
	r.Get("/api/agent/skills/{id}", h.GetSkill)
	r.Post("/api/agent/skills", h.PublishSkillAgent)
	r.Post("/api/skills", h.PublishSkillOperator)
	r.Get("/api/skills", h.ListSkillsOperator)
	r.Get("/api/skills/search", h.SearchSkillsMenu)
	r.Post("/api/sessions/live/{name}/skills", h.AttachSkillToLive)
	r.Get("/api/skills/{id}", h.GetSkillOperator)
	r.Post("/api/skills/{id}/approve", h.ApproveSkill)
	r.Post("/api/skills/{id}/reject", h.RejectSkill)
	r.Delete("/api/skills/{id}", h.RemoveSkill)
	home := t.TempDir()
	h.SetHome(func() (string, error) { return home, nil }) // never the real home folder: a test sees only the skills it writes
	return &skillsEnv{t: t, h: h, ss: store.NewSessionStore(db), router: r, dir: dir}
}

func zipOf(t *testing.T, files map[string]string) []byte {
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names) // the same files make the same bytes, so the same digest
	for _, name := range names {
		fw, err := w.Create(name)
		require.NoError(t, err)
		_, _ = fw.Write([]byte(files[name]))
	}
	require.NoError(t, w.Close())
	return buf.Bytes()
}

// publish stores a skill zip as an artifact object and adds it as the Operator's (approved) or an agent's (pending).
func (e *skillsEnv) publish(files map[string]string, kind string) (*store.SkillRow, string) {
	data := zipOf(e.t, files)
	sum := sha256.Sum256(data)
	digest := hex.EncodeToString(sum[:])
	objects := filepath.Join(e.dir, "skills", "objects")
	require.NoError(e.t, os.MkdirAll(objects, 0o700))
	require.NoError(e.t, os.WriteFile(filepath.Join(objects, digest), data, 0o600))
	sk, err := skills.Parse(data)
	require.NoError(e.t, err)
	row, _, err := e.ss.AddSkill(context.Background(), store.AddSkillInput{Skill: sk, Digest: digest, Kind: kind, Agent: "Backend Dev", Team: "alpha", ScriptsAcked: true})
	require.NoError(e.t, err)
	return row, digest
}

func (e *skillsEnv) get(path, who string) (int, map[string]any) {
	req := httptest.NewRequest("GET", path, nil)
	switch who {
	case "agent":
		req = req.WithContext(context.WithValue(req.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "sid-a", SessionName: "claude-a"}))
	case "operator":
		req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerDashCookie))
	}
	rec := httptest.NewRecorder()
	e.router.ServeHTTP(rec, req)
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

const skillMD = "---\nname: release-notes\ndescription: Writes release notes from merged PRs.\n---\n# Release notes\nList the PRs.\n"

func (e *skillsEnv) call(method, path, body, who string) (int, map[string]any) {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	switch who {
	case "agent":
		req = req.WithContext(context.WithValue(req.Context(), verifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "sid-a", SessionName: "claude-a"}))
	case "operator":
		req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerDashCookie))
	case "key":
		req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerAPIKey))
	}
	rec := httptest.NewRecorder()
	e.router.ServeHTTP(rec, req)
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

const scriptedMD = "---\nname: db-review\ndescription: Checks a SQL migration for locks.\n---\n# DB review\nRun the checker.\n"

func (e *skillsEnv) liveAgent(id string) {
	e.t.Helper()
	require.NoError(e.t, e.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: id, AgentType: "claude", AgentName: "Backend Dev", WorkingDir: e.t.TempDir()}))
}

func (e *skillsEnv) approved(name, desc string, n int) store.SkillRow {
	return approvedSkill(e.t, e.ss, name, desc, n)
}

func (e *skillsEnv) attachPath(id string) string {
	return "/api/sessions/live/claude-" + id + "/skills?session_id=" + id
}

func attachBody(id string) string { return `{"skill_id":"` + id + `"}` }

func zipBody(t *testing.T, files map[string]string, acked bool) string {
	b, err := json.Marshal(map[string]any{"zip_base64": base64.StdEncoding.EncodeToString(zipOf(t, files)), "scripts_acked": acked})
	require.NoError(t, err)
	return string(b)
}
