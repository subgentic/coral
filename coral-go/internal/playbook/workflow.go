package playbook

import (
	"errors"
	"fmt"
	"regexp"
	"strings"

	"gopkg.in/yaml.v3"
)

// workflow: is the playbook's task rules as a list of steps, each one a few primitives the server enforces (design #25133, section 7). Coral does not read a step's name. This slice (5a) parses the list and maps what Coral
// enforces today onto the same Rules that tasks: sets, so a workflow: file and its tasks: spelling behave alike: needs task.evidence.pull_request / task.evidence.commit are tasks.move.evidence, task.approvals.count is
// tasks.move.review.reviewers, and task.goal: set is the board's require-a-goal rule, which a team an ask started already has. Slice 5b adds task.body, task.acceptance and task.worktree (Rules.Needs, checked by the board store). Every other primitive is read, checked and noted as not enforced yet.

// MaxWorkflowSteps is the most steps a workflow can list.
const MaxWorkflowSteps = 20

// The events a step can guard and the actions it can do.
var (
	workflowEvents  = map[string]bool{"task.create": true, "task.submit_review": true, "task.complete": true, "goal.all_tasks_done": true}
	eventShape      = regexp.MustCompile(`^[a-z][a-z_]*\.[a-z][a-z_]*$`)
	needsFieldCheck = map[string][]string{
		"task.goal":                  {"set"},
		"task.body":                  {"non_empty", "min_chars"},
		"task.acceptance":            {"present"},
		"task.worktree":              {"recorded"},
		"task.evidence.pull_request": {"link"},
		"task.evidence.commit":       {"sha"},
	}
)

// Workflow is the parsed workflow: list.
type Workflow struct {
	// Level is the default level of every step ("warn", "require" or "off").
	Level string
	Steps []Step
}

// Step is one entry of workflow.steps.
type Step struct {
	Name string // the author's own name; Coral does not read it
	On   string // <object>.<event>
	// Needs maps a field to its check: "set", "non_empty", "min_chars: 40", "link".
	Needs     map[string]string
	Approvals *Approvals
	Ask       string   // operator.approve
	Do        string   // goal.close
	By        []string // who may do the step: members or roles
	Level     string   // the step's own level, else the workflow's
}

// Approvals is task.approvals: how many distinct approvers, and optionally only from these members or roles.
type Approvals struct {
	Count int
	From  []string
}

type rawWorkflow struct {
	Level string               `yaml:"level"`
	Steps []yaml.Node          `yaml:"steps"`
	Extra map[string]yaml.Node `yaml:",inline"`
}

type rawStep struct {
	Name      string               `yaml:"name"`
	On        string               `yaml:"on"`
	AppliesTo yaml.Node            `yaml:"applies_to"`
	Needs     yaml.Node            `yaml:"needs"`
	Approvals yaml.Node            `yaml:"task.approvals"`
	Ask       string               `yaml:"ask"`
	Do        string               `yaml:"do"`
	By        []string             `yaml:"by"`
	Level     string               `yaml:"level"`
	Extra     map[string]yaml.Node `yaml:",inline"`
}

// parseWorkflow reads workflow: and returns it with the Rules it maps onto (as tasks: would give) and the notes for what it reads and does not enforce yet.
func parseWorkflow(n *yaml.Node) (*Workflow, Rules, []string, error) {
	var raw rawWorkflow
	if err := n.Decode(&raw); err != nil {
		return nil, Rules{}, nil, fmt.Errorf("workflow: %s", firstLine(err.Error()))
	}
	if len(raw.Extra) > 0 {
		return nil, Rules{}, nil, fmt.Errorf("workflow has no field %q (it has level and steps)", firstKey(raw.Extra))
	}
	if len(raw.Steps) == 0 {
		return nil, Rules{}, nil, errors.New("workflow.steps is empty: list at least one step")
	}
	if len(raw.Steps) > MaxWorkflowSteps {
		return nil, Rules{}, nil, fmt.Errorf("workflow.steps has %d steps: at most %d", len(raw.Steps), MaxWorkflowSteps)
	}
	lvl := func(field, v string) (string, error) {
		switch l := strings.ToLower(strings.TrimSpace(v)); l {
		case "", LevelWarn, LevelRequire, LevelOff:
			return l, nil
		}
		return "", fmt.Errorf("%s %q is not warn, require or off", field, v)
	}
	wf := &Workflow{}
	var err error
	if wf.Level, err = lvl("workflow.level", raw.Level); err != nil {
		return nil, Rules{}, nil, err
	}
	if wf.Level == "" {
		wf.Level = LevelWarn
	}
	rules := Rules{Level: wf.Level}
	var notes []string
	seenEv := map[string]bool{}
	for i := range raw.Steps {
		where := fmt.Sprintf("workflow.steps[%d]", i+1)
		var rs rawStep
		if err := raw.Steps[i].Decode(&rs); err != nil {
			return nil, Rules{}, nil, fmt.Errorf("%s: %s", where, firstLine(err.Error()))
		}
		if len(rs.Extra) > 0 {
			return nil, Rules{}, nil, fmt.Errorf("%s has no field %q (it has name, on, applies_to, needs, task.approvals, ask, do, by and level)", where, firstKey(rs.Extra))
		}
		st := Step{Name: strings.TrimSpace(rs.Name), On: strings.TrimSpace(rs.On), Ask: strings.TrimSpace(rs.Ask), Do: strings.TrimSpace(rs.Do), By: rs.By}
		if st.On == "" {
			return nil, Rules{}, nil, fmt.Errorf("%s needs on: the event it guards, written <object>.<event> (task.create, task.submit_review, task.complete, goal.all_tasks_done)", where)
		}
		if !eventShape.MatchString(st.On) {
			return nil, Rules{}, nil, fmt.Errorf("%s on %q is not written <object>.<event>, like task.complete", where, st.On)
		}
		if !workflowEvents[st.On] {
			notes = append(notes, fmt.Sprintf("%s on %q is not an event Coral knows, so the step does nothing", where, st.On))
		}
		if !rs.AppliesTo.IsZero() {
			var at map[string]string
			if err := rs.AppliesTo.Decode(&at); err != nil || len(at) != 1 || at["task.scope"] != "shared" {
				return nil, Rules{}, nil, fmt.Errorf("%s applies_to must be { task.scope: shared }: a step governs Coral's shared tasks, never an agent's own to-do", where)
			}
		}
		if st.Level, err = lvl(where+" level", rs.Level); err != nil {
			return nil, Rules{}, nil, err
		}
		if st.Ask != "" && st.Ask != "operator.approve" {
			return nil, Rules{}, nil, fmt.Errorf("%s ask %q is not operator.approve", where, st.Ask)
		}
		if st.Do != "" && st.Do != "goal.close" {
			return nil, Rules{}, nil, fmt.Errorf("%s do %q is not goal.close", where, st.Do)
		}
		if st.Do != "" && st.On != "goal.all_tasks_done" {
			return nil, Rules{}, nil, fmt.Errorf("%s do: %s runs on goal.all_tasks_done, not %s", where, st.Do, st.On)
		}
		if !rs.Needs.IsZero() {
			needs, nnotes, nerr := parseNeeds(where, &rs.Needs)
			if nerr != nil {
				return nil, Rules{}, nil, nerr
			}
			st.Needs = needs
			notes = append(notes, nnotes...)
			for _, field := range sortedStrings(needs) {
				switch field {
				case "task.goal":
					// the board's require-a-goal rule, which a team an ask started already has: nothing to add
				case "task.evidence.pull_request", "task.evidence.commit":
					if st.On != "task.submit_review" && st.On != "task.complete" {
						notes = append(notes, fmt.Sprintf("%s needs %s on %s: evidence is checked when a task goes to review or completes, so this is not enforced", where, field, st.On))
						continue
					}
					kind := strings.TrimPrefix(field, "task.evidence.")
					if !seenEv[kind] {
						seenEv[kind] = true
						rules.Evidence = append(rules.Evidence, kind)
					}
					if st.Level != "" {
						if rules.EvidenceLevels == nil {
							rules.EvidenceLevels = map[string]string{}
						}
						rules.EvidenceLevels[kind] = st.Level
					}
				case "task.body", "task.acceptance", "task.worktree":
					if field == "task.worktree" && st.On == "task.create" {
						notes = append(notes, fmt.Sprintf("%s needs task.worktree on task.create is not enforced: a worktree is recorded when a worker starts, so ask for it on task.submit_review", where))
						continue
					}
					rules.Needs = append(rules.Needs, Need{Field: field, Check: needs[field], On: st.On, Level: st.Level})
				}
			}
		}
		if !rs.Approvals.IsZero() {
			ap, aerr := parseApprovals(where, &rs.Approvals)
			if aerr != nil {
				return nil, Rules{}, nil, aerr
			}
			st.Approvals = ap
			if st.On != "task.complete" && st.On != "task.submit_review" {
				notes = append(notes, fmt.Sprintf("%s task.approvals on %s is not enforced: approvals are counted when a task completes", where, st.On))
			} else {
				if ap.Count > rules.Reviewers {
					rules.Reviewers = ap.Count
					rules.ReviewersLevel = st.Level
					rules.ReviewersFrom = ap.From
				} else if len(ap.From) > 0 && len(rules.ReviewersFrom) == 0 && ap.Count == rules.Reviewers {
					rules.ReviewersFrom = ap.From
				} else if len(ap.From) > 0 {
					notes = append(notes, fmt.Sprintf("%s task.approvals from is not used: another step already sets the approvals", where))
				}
			}
		}
		if len(st.By) > 0 {
			if st.On == "task.submit_review" || st.On == "task.complete" {
				rules.By = append(rules.By, By{On: st.On, Who: st.By, Level: st.Level})
			} else {
				notes = append(notes, fmt.Sprintf("%s by on %s is not enforced: it limits who submits a task for review or completes it", where, st.On))
			}
		}
		if st.Ask != "" {
			if st.On == "task.complete" {
				if rules.AskOperator == nil {
					rules.AskOperator = &AskOperator{Level: st.Level}
				}
			} else {
				notes = append(notes, fmt.Sprintf("%s ask: %s on %s is not enforced: the Operator is asked when a task is about to complete (on: task.complete)", where, st.Ask, st.On))
			}
		}
		if st.Do != "" && st.Level != LevelOff && wf.Level != LevelOff {
			rules.CloseOnDone = true
		}
		if st.Needs == nil && st.Approvals == nil && st.Ask == "" && st.Do == "" {
			notes = append(notes, fmt.Sprintf("%s lists no needs, task.approvals, ask or do, so it does nothing", where))
		}
		wf.Steps = append(wf.Steps, st)
	}
	if seenEv["commit"] && seenEv["pull_request"] {
		rules.Evidence = []string{"pull_request", "commit"} // the order tasks: gives
	}
	return wf, rules, notes, nil
}

// parseNeeds reads a step's needs: { field: check }. A check is a word ("set") or one { min_chars: N }. An unknown field, or a check the field does not take, is a note, never an error (an upgrade must not refuse a file).
func parseNeeds(where string, n *yaml.Node) (map[string]string, []string, error) {
	var raw map[string]yaml.Node
	if err := n.Decode(&raw); err != nil {
		return nil, nil, fmt.Errorf("%s needs must be a map of field: check", where)
	}
	out := map[string]string{}
	var notes []string
	for _, field := range sortedKeys(raw) {
		v := raw[field]
		var check string
		switch v.Kind {
		case yaml.ScalarNode:
			check = strings.TrimSpace(v.Value)
		case yaml.MappingNode:
			var m map[string]int
			if err := v.Decode(&m); err != nil || len(m) != 1 {
				return nil, nil, fmt.Errorf("%s needs %s: a check is a word or { min_chars: N }", where, field)
			}
			for k, num := range m {
				if k != "min_chars" || num < 1 || num > 100000 {
					return nil, nil, fmt.Errorf("%s needs %s: min_chars is a number from 1 to 100000", where, field)
				}
				check = fmt.Sprintf("min_chars: %d", num)
			}
		default:
			return nil, nil, fmt.Errorf("%s needs %s: a check is a word or { min_chars: N }", where, field)
		}
		checks, known := needsFieldCheck[field]
		if !known {
			notes = append(notes, fmt.Sprintf("%s needs %q is not a field Coral knows, so it is not checked", where, field))
			continue
		}
		word := strings.SplitN(check, ":", 2)[0]
		ok := false
		for _, c := range checks {
			ok = ok || c == word
		}
		if !ok {
			notes = append(notes, fmt.Sprintf("%s needs %s: %q is not a check it takes (%s), so it is not checked", where, field, check, strings.Join(checks, ", ")))
			continue
		}
		out[field] = check
	}
	return out, notes, nil
}

// parseApprovals reads task.approvals: { count: N, from: [names] }.
func parseApprovals(where string, n *yaml.Node) (*Approvals, error) {
	var raw struct {
		Count int                  `yaml:"count"`
		From  []string             `yaml:"from"`
		Extra map[string]yaml.Node `yaml:",inline"`
	}
	if err := n.Decode(&raw); err != nil {
		return nil, fmt.Errorf("%s task.approvals must be { count: N, from: [names] }", where)
	}
	if len(raw.Extra) > 0 {
		return nil, fmt.Errorf("%s task.approvals has no field %q (it has count and from)", where, firstKey(raw.Extra))
	}
	if raw.Count < 1 || raw.Count > MaxReviewers {
		return nil, fmt.Errorf("%s task.approvals count must be 1 to %d, not %d", where, MaxReviewers, raw.Count)
	}
	return &Approvals{Count: raw.Count, From: raw.From}, nil
}

// IsWorkflowOpen says whether the team's Orchestrator may add and remove steps of this playbook's workflow (task #25149, design #25133 section 7): what workflow_open says, else yes for a playbook in Coral's own
// folder and no for a file in a repository (a repository's file can lock its steps).
func (p *Playbook) IsWorkflowOpen() bool {
	if p.Workflow == nil {
		return false
	}
	if p.WorkflowOpenSet != nil {
		return *p.WorkflowOpenSet
	}
	return p.Dir == ""
}

// ParseWorkflowText reads a workflow: list kept as YAML text (Playbook.WorkflowText) and returns it with the Rules it maps onto, as the playbook gave them when it was read.
func ParseWorkflowText(text string) (*Workflow, Rules, []string, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(text), &doc); err != nil {
		return nil, Rules{}, nil, fmt.Errorf("workflow: %s", firstLine(err.Error()))
	}
	if doc.Kind != yaml.DocumentNode || len(doc.Content) != 1 {
		return nil, Rules{}, nil, errors.New("workflow: is empty")
	}
	return parseWorkflow(doc.Content[0])
}

// EditWorkflow changes the steps of a workflow kept as YAML text and returns the new text with the Rules it maps onto. op is "add" (stepText is one step written as YAML, like
// "{ on: task.complete, ask: operator.approve }"; at is the 1-based place it takes, 0 for the end) or "remove" (at is the 1-based step). The result is read again whole, so a step that does not parse, a
// workflow left with no steps or more than MaxWorkflowSteps is refused and nothing changes. The workflow's own level and the file's other fields are never edited.
func EditWorkflow(text, op, stepText string, at int) (string, Rules, []string, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(text), &doc); err != nil || doc.Kind != yaml.DocumentNode || len(doc.Content) != 1 || doc.Content[0].Kind != yaml.MappingNode {
		return "", Rules{}, nil, errors.New("this team's workflow could not be read")
	}
	m := doc.Content[0]
	var steps *yaml.Node
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == "steps" {
			steps = m.Content[i+1]
		}
	}
	if steps == nil || steps.Kind != yaml.SequenceNode {
		return "", Rules{}, nil, errors.New("this team's workflow has no steps list")
	}
	switch op {
	case "add":
		var sd yaml.Node
		if err := yaml.Unmarshal([]byte(stepText), &sd); err != nil || sd.Kind != yaml.DocumentNode || len(sd.Content) != 1 || sd.Content[0].Kind != yaml.MappingNode {
			return "", Rules{}, nil, errors.New("the step must be one YAML mapping, like '{ on: task.complete, ask: operator.approve }'")
		}
		if at < 0 || at > len(steps.Content)+1 {
			return "", Rules{}, nil, fmt.Errorf("place %d is outside the %d steps (1 to %d, or leave it out to add at the end)", at, len(steps.Content), len(steps.Content)+1)
		}
		if at == 0 {
			at = len(steps.Content) + 1
		}
		steps.Content = append(steps.Content[:at-1], append([]*yaml.Node{sd.Content[0]}, steps.Content[at-1:]...)...)
	case "remove":
		if at < 1 || at > len(steps.Content) {
			return "", Rules{}, nil, fmt.Errorf("there is no step %d: the workflow has %d (coral-board playbook step list)", at, len(steps.Content))
		}
		steps.Content = append(steps.Content[:at-1], steps.Content[at:]...)
	default:
		return "", Rules{}, nil, fmt.Errorf("unknown step change %q (add or remove)", op)
	}
	out, err := yaml.Marshal(&doc)
	if err != nil {
		return "", Rules{}, nil, errors.New("the new workflow could not be written")
	}
	wf, rules, notes, err := ParseWorkflowText(string(out))
	if err != nil {
		return "", Rules{}, nil, err
	}
	_ = wf
	return string(out), rules, notes, nil
}

// StepTexts lists a workflow kept as YAML text one step per line, each written the way it is added (a one-line YAML mapping), for coral-board playbook step list.
func StepTexts(text string) ([]string, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(text), &doc); err != nil || doc.Kind != yaml.DocumentNode || len(doc.Content) != 1 {
		return nil, errors.New("this team's workflow could not be read")
	}
	var out []string
	for i := 0; i+1 < len(doc.Content[0].Content); i += 2 {
		if doc.Content[0].Content[i].Value != "steps" {
			continue
		}
		for _, n := range doc.Content[0].Content[i+1].Content {
			flow(n)
			b, err := yaml.Marshal(n)
			if err != nil {
				return nil, err
			}
			out = append(out, strings.Join(strings.Fields(string(b)), " "))
		}
	}
	return out, nil
}

func flow(n *yaml.Node) {
	if n.Kind == yaml.MappingNode || n.Kind == yaml.SequenceNode {
		n.Style = yaml.FlowStyle
	}
	for _, c := range n.Content {
		flow(c)
	}
}
