package agentmodels

import (
	"strings"

	at "github.com/subgentic/coral/internal/agenttypes"
)

// FullModelID is the full model ID an alias names for an agent type, from Coral's built-in list (agenttypes.AgentTypeModels): "sonnet" is
// claude-sonnet-5-5 for Claude, "opus[1m]" is claude-opus-5-5[1m]. A value that is already an ID (it has a digit), an alias Coral does not know
// ("default") or one that names more than one built-in model is returned as it was (task #28307: a restart onto Sonnet typed --model sonnet).
func FullModelID(agentType, model string) string {
	base, suffix := model, ""
	if i := strings.IndexAny(model, "[:"); i >= 0 {
		base, suffix = model[:i], model[i:]
	}
	alias := strings.ToLower(strings.TrimSpace(base))
	if alias == "" || strings.ContainsAny(alias, "0123456789-/") {
		return model
	}
	var found string
	for _, id := range at.AgentTypeModels[agentType] {
		if strings.Contains(id, "-"+alias+"-") || strings.HasSuffix(id, "-"+alias) {
			if found != "" {
				return model // two built-in models answer to it: not Coral's to choose
			}
			found = id
		}
	}
	if found == "" {
		return model
	}
	return found + suffix
}
