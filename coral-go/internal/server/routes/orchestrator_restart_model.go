package routes

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"

	"github.com/subgentic/coral/internal/agentmodels"
	at "github.com/subgentic/coral/internal/agenttypes"
)

// The Orchestrator's restart onto another model (task #28310): coral-board restart <member> --model <id>. The body may name a model and nothing else; the model must be a full ID the agent's CLI type lists
// (the model picker's list: the CLI's own, Coral's built-in ones and the Operator's custom models), never an alias such as "sonnet". The restart then runs as the dashboard's Restart with only the model changed,
// so the mode, permissions, folder, prompt and flags stay as launched, and the new model is stored for later restarts and wakes.

// maxOrchRestartBody is the most of a restart body that is read: {"model": "<id>"} is far smaller.
const maxOrchRestartBody = 1 << 10

// orchRestartBody is everything a restart body may say.
type orchRestartBody struct {
	Model *string `json:"model"`
}

// readOrchRestartModel reads the body's model: "" when the body is empty or names none. A body with any other field, or one that is not JSON, is refused: nothing but the model changes through this path.
func readOrchRestartModel(r *http.Request) (string, string) {
	if r.Body == nil {
		return "", ""
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxOrchRestartBody+1))
	if err != nil {
		return "", "the request could not be read"
	}
	if len(raw) > maxOrchRestartBody {
		return "", "the request is too long: it may name a model and nothing else"
	}
	if strings.TrimSpace(string(raw)) == "" {
		return "", ""
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	var b orchRestartBody
	if err := dec.Decode(&b); err != nil {
		return "", "a restart may name a model and nothing else: send {\"model\": \"<full model ID>\"}"
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return "", "a restart may name a model and nothing else: send {\"model\": \"<full model ID>\"}"
	}
	if b.Model == nil {
		return "", ""
	}
	m := strings.TrimSpace(*b.Model)
	if m == "" {
		return "", "name the model to restart onto: a full model ID such as claude-sonnet-5-5"
	}
	return m, ""
}

// SetModelValues gives the sessions handler the model picker's list for an agent type (it lives with the models service on the system handler).
func (h *SessionsHandler) SetModelValues(f func(ctx context.Context, agentType string) []string) {
	h.modelValues = f
}

// ModelValues is the models an agent type can be started on, as the model picker lists them: the CLI's own list (or Coral's built-in one until it is read) and the Operator's custom models for that CLI.
func (h *SystemHandler) ModelValues(ctx context.Context, agentType string) []string {
	var out []string
	if h.models != nil {
		for _, m := range h.models.Get(agentType).Models {
			out = append(out, m.Value)
		}
	}
	if custom, err := h.loadCustomModels(ctx); err == nil {
		for _, c := range custom {
			if c.Family == agentmodels.Family(agentType) {
				out = append(out, c.Value)
			}
		}
	}
	return out
}

// restartModelValues is the list a restart's model is checked against: the picker's when the server wired it, else Coral's built-in models for the type.
func (h *SessionsHandler) restartModelValues(ctx context.Context, agentType string) []string {
	var out []string
	if h.modelValues != nil {
		out = h.modelValues(ctx, agentType)
	}
	if len(out) == 0 {
		out = at.AgentTypeModels[agentType]
	}
	return out
}

// fullModelID reports whether a model value is a full model ID and not an alias: "claude-sonnet-5-5", "gpt-5.6-sol" and "openai/gpt-4o" are; "sonnet", "opus[1m]" and "default" are not.
func fullModelID(m string) bool {
	base := m
	if i := strings.IndexAny(base, "[:"); i >= 0 {
		base = base[:i]
	}
	return strings.ContainsAny(base, "0123456789") && strings.ContainsAny(base, "-/")
}

// restartModelProblem is the sentence that says why an agent of this type cannot be restarted onto model, or "" when it can.
func (h *SessionsHandler) restartModelProblem(ctx context.Context, agentType, model string) string {
	if agentType == at.Terminal || agentmodels.Family(agentType) == "" {
		return "that agent's CLI takes no model"
	}
	if !agentmodels.ValidModelValue(model) {
		return "that is not a model ID: give a full model ID such as claude-sonnet-5-5"
	}
	if !fullModelID(model) {
		return "\"" + model + "\" is an alias, not a full model ID: give the full ID, such as claude-sonnet-5-5"
	}
	if err := validateAgentModel(agentType, model); err != nil {
		return err.Error()
	}
	listed := h.restartModelValues(ctx, agentType)
	if slices.Contains(listed, model) {
		return ""
	}
	var ids []string
	for _, v := range listed {
		if fullModelID(v) {
			ids = append(ids, v)
		}
	}
	if len(ids) == 0 {
		return "\"" + model + "\" is not a model Coral knows for " + agentType + " agents (Settings > Providers > Custom models adds one)"
	}
	if len(ids) > 8 {
		ids = append(ids[:8], "...")
	}
	return "\"" + model + "\" is not a model " + agentType + " agents can use: one of " + strings.Join(ids, ", ")
}
