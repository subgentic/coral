package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29459 (audit #29455, Hub #379633): the artifact routes. A server collaborator's saved edit, Send of it and review question are stored as theirs, "collab:<id>"; the owner's stay the Operator's.

func collabHubRouter(register func(r chi.Router)) http.Handler {
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			next.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub)))
		})
	})
	register(r)
	return r
}

func TestACollaboratorsSavedEditIsRecordedAsTheirsAndTheOwnersAsTheOperators(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	e := newEditEnv(t, "")
	router := collabHubRouter(func(r chi.Router) {
		r.Post("/api/board/{project}/artifacts/{digest}/edit", e.h.SaveArtifactEdit)
	})
	prev := e.seed(t, sessAlice, "plan.md", "text/markdown", "", "# plan\n")
	for i, who := range collabWhos(t) {
		text := "# plan\n\nedit by " + who.name + "\n"
		req := who.req("POST", "/api/board/alpha/artifacts/"+prev+"/edit")
		req.Header.Set("Origin", "http://example.test")
		w := hubCall(t, router, req, text)
		require.Equal(t, http.StatusCreated, w.Code, who.name+": "+w.Body.String())
		var out map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &out))
		id := editSha(text)
		raw, err := os.ReadFile(filepath.Join(e.coralDir, "artifacts", "uploads", sessAlice, id+".json"))
		require.NoError(t, err, who.name)
		var rec agentUploadRecord
		require.NoError(t, json.Unmarshal(raw, &rec))
		assert.Equal(t, who.want, rec.Uploader, who.name+": the uploader")
		assert.Equal(t, sourceOperatorEdit, rec.Source, who.name+": a saved edit, so Send and the series read it so")
		if who.want == board.OperatorName {
			assert.Equal(t, "operator", rec.Role)
			assert.Equal(t, "owner", rec.UploadedBy)
		} else {
			assert.Equal(t, "collaborator", rec.Role)
			assert.Equal(t, "collaborator", rec.UploadedBy)
		}
		prev = id
		_ = i
	}
}

func TestACollaboratorsReviewQuestionIsStoredUnderTheirNameAndTheOwnersAsTheOperators(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	_, h, coralDir := teamArtifactServer(t)
	subscribeSession(t, h, "alpha", "Alice", sessAlice)
	router := collabHubRouter(func(r chi.Router) {
		r.Put("/api/board/{project}/artifacts/{id}/review", h.MarkArtifactForReview)
	})
	for _, who := range collabWhos(t) {
		id := storeManagedArtifact(t, coralDir, "# the plan of "+who.name, true, true)
		completeWithArtifactsAs(t, h, "alpha", "Alice", "A work "+who.name, []board.TaskArtifact{{Name: "plan.md", URI: "coral://artifacts/" + id}})
		w := hubCall(t, router, who.req("PUT", "/api/board/alpha/artifacts/"+id+"/review"), `{"question":"Is this the plan?"}`)
		require.Equal(t, http.StatusOK, w.Code, who.name+": "+w.Body.String())
		qs, err := h.bs.ArtifactQuestions(context.Background(), "alpha")
		require.NoError(t, err)
		require.Contains(t, qs, id, who.name)
		assert.Equal(t, "Is this the plan?", qs[id].Question)
		want := who.want
		if want == board.OperatorName {
			want = board.OperatorQuestionSession
		}
		assert.Equal(t, want, qs[id].Session, who.name+": who asked")
	}
}

func TestACollaboratorsSendOfAnEditIsTheirMessageNeverTheOperators(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	rig.edited()
	hdr := map[string]string{testDashboardHeader: "1", "Sec-Fetch-Site": "same-origin"}
	req := collabReq(t, "POST", editSendPath(editV2), collabOne)
	for k := range req.Header {
		hdr[k] = req.Header.Get(k)
	}
	code, out := rig.editSend(hdr, "Dev")
	require.Equal(t, http.StatusOK, code, out)
	msgs, err := rig.h.bs.ListMessages(context.Background(), "team-a", 100, 0, 0)
	require.NoError(t, err)
	var from []string
	for _, m := range msgs {
		if strings.HasPrefix(m.Content, "@Dev ") {
			from = append(from, m.SubscriberID)
			assert.NotContains(t, m.Content, "the Operator's edit", "it does not say the Operator edited")
			assert.Contains(t, m.Content, "a server collaborator's (not the Operator's) edit")
		}
	}
	assert.Equal(t, []string{"collab:" + collabOne}, from, "the one message is the collaborator's")
	assert.Empty(t, rig.operatorMessages(), "nothing was sent as the Operator")
}
