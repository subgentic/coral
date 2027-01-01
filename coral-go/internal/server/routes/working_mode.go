package routes

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"log/slog"
	"net/http"
	"strings"
)

func (h *BoardHandler) GetWorkingMode(w http.ResponseWriter, r *http.Request) {
	mode, err := h.bs.GetWorkingMode(r.Context(), urlParam(r, "project"))
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, mode)
}
func (h *BoardHandler) SetWorkingMode(w http.ResponseWriter, r *http.Request) {
	r, _, ok := manageTeam(w, r, h.bs, h.liveSession, urlParam(r, "project"), "change a team's working mode", false) // the Operator, or the Orchestrator of the team that started this one (task #30721)
	if !ok {
		return
	}
	var in struct {
		board.WorkingMode
		Images      json.RawMessage `json:"images"` // the custom instructions' pictures (#20767): {"custom_instructions": [hex]}
		ImagesDraft string          `json:"images_draft"`
	}
	if err := decodeJSON(r, &in); err != nil {
		errBadRequest(w, "invalid working mode JSON")
		return
	}
	images, err := namedPictures(in.Images)
	if err != nil {
		writeError(w, http.StatusBadRequest, "images_invalid", "images must be {field: [hex, ...]}")
		return
	}
	mode := in.WorkingMode
	if refuseGuestNewBoard(w, r, h.bs, urlParam(r, "project")) {
		return
	}
	// A server collaborator chooses among the team's ways of working, and nothing more (task #28999, Security's MUST): the custom instructions and their pictures are typed into every agent of the team
	// as its standing instructions, with no author on them, so they stay the owner's, as at a collaborator's launch (collab_launch.go). The text must be the stored one and no picture may be named.
	// The Orchestrator of the launching team is held to the same line (task #30721, Security's MUST): the custom instructions are typed into every agent with no author on them, so it chooses among the ways of working and leaves the text as stored.
	if _, collab := collabCaller(r); collab || launcherLabel(r) != "" {
		stored, err := h.bs.GetWorkingMode(r.Context(), urlParam(r, "project"))
		if err != nil {
			errInternalServer(w, err.Error())
			return
		}
		if strings.TrimSpace(mode.CustomInstructions) != stored.CustomInstructions || len(images) > 0 || in.ImagesDraft != "" {
			if launcherLabel(r) != "" {
				orchRefusal(w, http.StatusForbidden, "beyond_launcher", "the custom instructions are typed into every agent of the team: only the Operator can change them; the launching team's Orchestrator may choose the mode")
				return
			}
			writeError(w, http.StatusForbidden, "owner_only", "only the owner of this Coral can change a team's custom instructions")
			return
		}
	}
	pictures, ok := h.fieldPictures(w, r, urlParam(r, "project"), "instruction", in.ImagesDraft, images, h.recordedFieldImages(r, urlParam(r, "project"), board.FieldImagesWorkingMode, ""), "custom_instructions")
	if !ok {
		return
	}
	priorMode, _ := h.bs.GetWorkingMode(r.Context(), urlParam(r, "project")) // what the Orchestrator is told changed (#13173)
	result, err := h.bs.SetWorkingMode(r.Context(), urlParam(r, "project"), mode)
	if err != nil {
		errBadRequest(w, err.Error())
		return
	}
	noteSettingsChange(h.bs, r, urlParam(r, "project"), workingModeShown(priorMode), workingModeShown(result))
	noteCollabAction("working_mode", urlParam(r, "project"), urlParam(r, "project"), "Working mode", "", r) // a server collaborator's change is a row of the Operator's Activity under their own id (task #28999); nothing for the owner
	lost := false
	if len(pictures) > 0 {
		if err := h.saveFieldImages(r.Context(), urlParam(r, "project"), board.FieldImagesWorkingMode, "", pictures); err != nil {
			slog.Warn("[working mode] the pictures of the custom instructions were not kept", "board", urlParam(r, "project"), "error", err)
			lost = true
		}
	}
	if shown, err := h.bs.GetWorkingMode(r.Context(), urlParam(r, "project")); err == nil {
		result = shown // with its pictures and the lines they add to the instructions
	}
	result.PicturesNotSaved = lost
	writeJSON(w, http.StatusOK, result)
}

// Presets are team guidance editable by users and agents, not task assignments.
func (h *BoardHandler) ListWorkflowPresets(w http.ResponseWriter, r *http.Request) {
	project := urlParam(r, "project")
	presets, err := h.bs.ListWorkflowPresets(r.Context(), project)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	mode, err := h.bs.GetWorkingMode(r.Context(), project)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"presets": presets, "working_mode": mode})
}
func (h *BoardHandler) SaveWorkflowPreset(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID           string `json:"id"`
		Name         string `json:"name"`
		Instructions string `json:"instructions"`
	}
	if err := decodeJSON(r, &body); err != nil {
		errBadRequest(w, "invalid preset JSON")
		return
	}
	if refuseGuestNewBoard(w, r, h.bs, urlParam(r, "project")) {
		return
	}
	// A preset's text becomes a team's standing instructions when it is chosen: through the Hub only the owner and a Launch server collaborator write one (task #29462), and the collaborator's is stored under their name.
	if refusePresetWriter(w, r) {
		return
	}
	create := r.Method == http.MethodPost
	id := chi.URLParam(r, "presetID")
	if create {
		id = body.ID
	}
	priorPreset := h.presetBefore(r.Context(), urlParam(r, "project"), id)
	p, err := h.bs.SaveWorkflowPreset(withCollabAuthor(r), urlParam(r, "project"), id, body.Name, body.Instructions, create)
	if err != nil {
		if errors.Is(err, board.ErrPresetExists) {
			errConflict(w, err.Error())
		} else {
			errBadRequest(w, err.Error())
		}
		return
	}
	noteSettingsChange(h.bs, r, urlParam(r, "project"), priorPreset, presetShown(p))
	noteCollabAction("working_mode_preset", p.ID, urlParam(r, "project"), p.Name, "", r)
	status := http.StatusOK
	if create {
		status = http.StatusCreated
	}
	writeJSON(w, status, p)
}
func (h *BoardHandler) ResetWorkflowPreset(w http.ResponseWriter, r *http.Request) {
	if refusePresetWriter(w, r) {
		return
	}
	priorPreset := h.presetBefore(r.Context(), urlParam(r, "project"), chi.URLParam(r, "presetID"))
	p, err := h.bs.ResetWorkflowPreset(r.Context(), urlParam(r, "project"), chi.URLParam(r, "presetID"))
	if err != nil {
		errBadRequest(w, err.Error())
		return
	}
	noteSettingsChange(h.bs, r, urlParam(r, "project"), priorPreset, presetShown(p))
	noteCollabAction("working_mode_preset", p.ID, urlParam(r, "project"), p.Name, "reset", r)
	writeJSON(w, http.StatusOK, p)
}

// refusePresetWriter answers 403 owner_only to a Hub caller who is neither the owner nor a stamped server collaborator (an ordinary guest, a grantee, a guide): a preset's text is typed into a team's agents as
// standing instructions. A collaborator passes; the store records their name on what they write (task #29462). This computer's own page and the owner are never refused.
func refusePresetWriter(w http.ResponseWriter, r *http.Request) bool {
	if _, collab := collabCaller(r); collab || !hubGuest(r) {
		return false
	}
	writeError(w, http.StatusForbidden, "owner_only", "only the owner of this Coral, or a collaborator it invited with Launch, can write a team's working instructions")
	return true
}

// workingModeShown is a working mode as the settings notice compares it: the choices, not the instruction text built from them.
func workingModeShown(m board.WorkingMode) map[string]any {
	return map[string]any{"working_mode.mode": m.Mode, "working_mode.dependency_guidance": m.DependencyGuidance, "working_mode.asks_are_tasks": m.AsksAreTasks, "working_mode.custom_instructions": m.CustomInstructions}
}

// presetShown is a workflow preset as the settings notice compares it: its name and instructions.
func presetShown(p board.WorkflowPreset) map[string]any {
	return map[string]any{"workflow_preset." + p.ID + ".name": p.Name, "workflow_preset." + p.ID + ".instructions": p.Instructions, "workflow_preset." + p.ID + ".author": p.Author}
}

// presetBefore is the preset id as it is now (nothing when it does not exist yet: a create).
func (h *BoardHandler) presetBefore(ctx context.Context, project, id string) map[string]any {
	presets, err := h.bs.ListWorkflowPresets(ctx, project)
	if err != nil {
		return nil
	}
	for _, p := range presets {
		if p.ID == id {
			return presetShown(p)
		}
	}
	return nil
}

// namedPictures reads the images of a write: {field: [hex]}. What a GET shows ({field: [{hex, name, ...}]}) comes back unchanged
// when a client reads the record and writes it whole; it names nothing, so it leaves the pictures as they are (#20768). Anything else is refused.
func namedPictures(raw json.RawMessage) (map[string][]string, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	var named map[string][]string
	if err := json.Unmarshal(raw, &named); err == nil {
		return named, nil
	}
	var shown map[string][]board.GoalImage
	if err := json.Unmarshal(raw, &shown); err != nil {
		return nil, err
	}
	return nil, nil
}
