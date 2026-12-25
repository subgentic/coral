package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29459 (audit #29455, Hub #379633): through Coral Hub a server collaborator acts with the Operator's authority, so the checks see "Operator"; what a write STORES as its author is the collaborator,
// "collab:<id>". The owner's writes still store "Operator". Old rows are not migrated. The routes here are the ones the audit found still storing "Operator": closing, claiming and settling an ask, and a goal's
// edit line (the artifact edit, Send and the review question are in collab_stored_author_artifacts_29459_test.go).
func collabStoredRouter(h *BoardHandler) http.Handler {
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			req = withActor(req, Actor{Kind: ActorHub, Name: "Operator"})
			next.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub)))
		})
	})
	r.Post("/api/board/{project}/asks/{messageID}/close", h.CloseAsk)
	r.Post("/api/board/{project}/asks/{messageID}/buttons/{buttonID}/claim", h.ClaimAskButton)
	r.Post("/api/board/{project}/asks/{messageID}/buttons/{buttonID}/settle", h.SettleAskButton)
	r.Patch("/api/board/{project}/goals/{goalID}", h.UpdateGoal)
	return r
}

type collabWho struct {
	name, want string
	req        func(method, path string) *http.Request
}

func collabWhos(t *testing.T) []collabWho {
	return []collabWho{
		{"collaborator", "collab:" + collabOne, func(m, p string) *http.Request { return collabReq(t, m, p, collabOne) }},
		{"owner", "Operator", func(m, p string) *http.Request { return hubReq(t, m, p, "owner", "hub-user-1234abcd") }},
	}
}

func TestACollaboratorsAskCloseClaimAndSettleStoreTheCollaboratorNeverTheOperator(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	for _, n := range []string{"Lead", "Dev"} {
		_, err := bs.Subscribe(ctx, "team", n, n, "", nil, "all")
		require.NoError(t, err)
	}
	router := collabStoredRouter(h)
	ask := func(buttons ...board.AskButton) (int64, []board.AskButton) {
		q, err := bs.PostMessage(ctx, "team", "Lead", "@Operator may I proceed?", nil)
		require.NoError(t, err)
		require.NoError(t, bs.RecordAsk(ctx, "team", q, []string{"Operator"}))
		if len(buttons) > 0 {
			require.NoError(t, bs.RecordAskButtons(ctx, "team", q.ID, buttons, time.Now()))
		}
		got, err := bs.AskButtonsOf(ctx, "team", []int64{q.ID})
		require.NoError(t, err)
		return q.ID, got[q.ID]
	}
	closedBy := func(id int64) string {
		m, err := bs.GetMessageByID(ctx, "team", id)
		require.NoError(t, err)
		require.NotNil(t, m.Ask)
		require.True(t, m.Ask.Closed, "the question is closed")
		return m.Ask.ClosedBy
	}
	for _, who := range collabWhos(t) {
		// route 9: the question closed (Ignore)
		id, _ := ask()
		w := hubCall(t, router, who.req("POST", "/api/board/team/asks/"+strconv.FormatInt(id, 10)+"/close"), `{"note":"Dismissed"}`)
		require.Equal(t, http.StatusOK, w.Code, who.name+": "+w.Body.String())
		assert.Equal(t, who.want, closedBy(id), who.name+": who closed the question")

		// route 8: an open button, claimed and settled by the page
		id, bts := ask(board.AskButton{Label: "Wake Dev", Action: board.ActionWake, Arg: "Dev"})
		require.Len(t, bts, 1)
		base := "/api/board/team/asks/" + strconv.FormatInt(id, 10) + "/buttons/" + strconv.FormatInt(bts[0].ID, 10)
		w = hubCall(t, router, who.req("POST", base+"/claim"), `{}`)
		require.Equal(t, http.StatusOK, w.Code, who.name+": claim: "+w.Body.String())
		w = hubCall(t, router, who.req("POST", base+"/settle"), `{"outcome":"done"}`)
		require.Equal(t, http.StatusOK, w.Code, who.name+": settle: "+w.Body.String())
		assert.Equal(t, who.want, closedBy(id), who.name+": who settled the button")

		// route 7: a reply button, claimed (the claim posts the reply and closes the question)
		id, bts = ask(board.AskButton{Label: "Yes, ship it", Action: board.ActionReply})
		require.Len(t, bts, 1)
		base = "/api/board/team/asks/" + strconv.FormatInt(id, 10) + "/buttons/" + strconv.FormatInt(bts[0].ID, 10)
		w = hubCall(t, router, who.req("POST", base+"/claim"), `{}`)
		require.Equal(t, http.StatusOK, w.Code, who.name+": reply claim: "+w.Body.String())
		want := who.want
		assert.Equal(t, want, closedBy(id), who.name+": who closed the question by a reply button")
	}
}

func TestACollaboratorsGoalEditLineIsTheirsAndTheOwnersStaysTheOperators(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	h, bs := operatorAsksRig(t)
	ctx := context.Background()
	_, err := bs.Subscribe(ctx, "team", "Lead", "Lead", "", nil, "all")
	require.NoError(t, err)
	router := collabStoredRouter(h)
	for _, who := range collabWhos(t) {
		g, err := bs.CreateGoal(ctx, "team", board.GoalInput{Title: "Old " + who.name, Outcome: "o", DoneWhen: "d", CreatedBy: "Operator", State: board.GoalActive})
		require.NoError(t, err)
		w := hubCall(t, router, who.req("PATCH", "/api/board/team/goals/"+strconv.FormatInt(g.ID, 10)), `{"subscriber_id":"Operator","title":"New `+who.name+`"}`)
		require.Equal(t, http.StatusOK, w.Code, who.name+": "+w.Body.String())
		msgs, err := bs.ListMessages(ctx, "team", 50, 0, 0)
		require.NoError(t, err)
		var line *board.Message
		for i := range msgs {
			if strings.Contains(msgs[i].Content, "Goal #"+strconv.FormatInt(g.ID, 10)+" was edited by") {
				line = &msgs[i]
			}
		}
		require.NotNil(t, line, who.name+": the goal's edit line is on the board")
		assert.Equal(t, who.want, line.SubscriberID, who.name+": who the line is from")
		assert.Contains(t, line.Content, "was edited by "+who.want+".", who.name+": and who the line says edited it")
		if who.want != "Operator" {
			if line.Origin != nil {
				assert.NotEqual(t, board.OriginHubOperator, *line.Origin, "never the Operator's origin")
			}
		}
	}
	_ = json.Marshal
}
