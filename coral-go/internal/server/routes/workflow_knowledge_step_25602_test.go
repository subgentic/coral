package routes

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #25602: no request makes a "knowledge" step; an edit of a saved workflow may keep the one it has.
func TestAKnowledgeStepIsNeverMadeByAWorkflowRequestAndAnEditMayKeepOne(t *testing.T) {
	step := []json.RawMessage{json.RawMessage(`{"name":"distill","type":"knowledge","team":"alpha"}`)}
	assert.Contains(t, validateSteps(step, nil), "knowledge step is made by a team's distilling switch only")
	assert.Equal(t, "", validateStepsKeeping(step, nil, map[string]string{"distill": "alpha"}), "the saved one is kept")
	assert.NotEqual(t, "", validateStepsKeeping(step, nil, map[string]string{"distill": "other"}), "another team is a new step")
	assert.NotEqual(t, "", validateStepsKeeping(step, nil, map[string]string{"other-name": "alpha"}), "another name is a new step")
	withBody := []json.RawMessage{json.RawMessage(`{"name":"distill","type":"knowledge","team":"alpha","command":"rm -rf /"}`)}
	assert.NotEqual(t, "", validateStepsKeeping(withBody, nil, map[string]string{"distill": "alpha"}), "a kept step takes nothing else")
	assert.Equal(t, map[string]string{"distill": "alpha"}, knowledgeStepsOf(`[{"name":"distill","type":"knowledge","team":"alpha"},{"name":"x","type":"shell","command":"true"}]`))
}
