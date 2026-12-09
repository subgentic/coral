package board

import (
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"
)

// The stage list of a Deploys queue (Queues slice 5, task #24839): the places a change can be, in order, each with the check that says it was reached. A queue stored without a list reads as the default
// template, which is exactly the three fixed stages Merges always had (Waiting, Landed, Released). The checks are approved (always first), on_branch, in_tag, marker and url (slice 13).
// A field Coral does not know is refused by name, never dropped.

// MergeStageReached is the check of a stage: exactly one check.
type MergeStageReached struct {
	OnBranch  string `json:"on_branch,omitempty"` // the change is on this branch (an ancestor, or the same patch after a rebase or cherry-pick)
	OnRelease bool   `json:"-"`                   // on_branch: { of: release }: the branch named for the item's release on its batch
	InTag     string `json:"in_tag,omitempty"`    // a tag matching this pattern (git's glob: v*) holds the change; the stage's value is the first such tag
	// URL is the url check (slice 13): Coral reads this https address, at most every 5 minutes, and the answer names the commit or the version (Holds) the service runs. A change at or before it is reached.
	// The address is read only after the Operator approved exactly this text (see URLDecisions).
	URL   string `json:"url,omitempty"`
	Holds string `json:"holds,omitempty"` // commit or version: what the address's answer names
	// A marker is recorded by a mover.
	Marker string `json:"marker,omitempty"`
}

// MarshalJSON writes on_branch as { of: release } for a release-branch check.
func (r MergeStageReached) MarshalJSON() ([]byte, error) {
	type plain struct {
		OnBranch any    `json:"on_branch,omitempty"`
		InTag    string `json:"in_tag,omitempty"`
		Marker   string `json:"marker,omitempty"`
		URL      string `json:"url,omitempty"`
		Holds    string `json:"holds,omitempty"`
	}
	p := plain{InTag: r.InTag, Marker: r.Marker, URL: r.URL, Holds: r.Holds}
	if r.OnRelease {
		p.OnBranch = map[string]string{"of": "release"}
	} else if r.OnBranch != "" {
		p.OnBranch = r.OnBranch
	}
	return json.Marshal(p)
}

// UnmarshalJSON reads on_branch as a branch name or as { of: release }.
func (r *MergeStageReached) UnmarshalJSON(b []byte) error {
	var raw struct {
		OnBranch json.RawMessage `json:"on_branch"`
		InTag    string          `json:"in_tag"`
		Marker   string          `json:"marker"`
		URL      string          `json:"url"`
		Holds    string          `json:"holds"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	*r = MergeStageReached{InTag: raw.InTag, Marker: raw.Marker, URL: raw.URL, Holds: raw.Holds}
	if len(raw.OnBranch) == 0 || string(raw.OnBranch) == "null" {
		return nil
	}
	var name string
	if json.Unmarshal(raw.OnBranch, &name) == nil {
		r.OnBranch = name
		return nil
	}
	var of struct {
		Of string `json:"of"`
	}
	if err := json.Unmarshal(raw.OnBranch, &of); err != nil || of.Of != "release" {
		return errors.New("on_branch is a branch name or { of: release }")
	}
	r.OnRelease = true
	return nil
}

// MergeNeed is a step a move into a stage needs: gate: batch (the item is in a batch whose test record says passed) or ok: operator (the Operator said yes for the batch at this stage). A step moves nothing.
type MergeNeed struct {
	Gate string `json:"gate,omitempty"`
	OK   string `json:"ok,omitempty"`
}

// MergeStage is one place an item can be.
type MergeStage struct {
	Key     string             `json:"key"`
	Word    string             `json:"word,omitempty"`
	Reached *MergeStageReached `json:"reached,omitempty"` // nil only on the first stage (approved)
	Group   bool               `json:"group,omitempty"`   // rows are grouped under this stage's value (the tag)
	Needs   []MergeNeed        `json:"needs,omitempty"`   // what a move into this stage waits on, shown under "Waiting on"
}

// MaxMergeStages bounds a stage list.
const MaxMergeStages = 8

// MergeStageApproved is the key of the first stage of every list.
const MergeStageApproved = "approved"

var (
	stageKeyRe = regexp.MustCompile(`^[a-z][a-z0-9_]{0,23}$`)
	tagGlobRe  = regexp.MustCompile(`^[A-Za-z0-9._*?/-]{1,60}$`)
)

// reservedStageKeys are what a row can be besides a stage.
var reservedStageKeys = []string{"unknown", "sent_back"}

// DefaultMergeStages uses the queue's words; a configured release-branch rule adds a stage before Landed.
func DefaultMergeStages(q MergeQueue) []MergeStage {
	w := func(k, d string) string {
		if v := strings.TrimSpace(q.Definition.Stages[k]); v != "" {
			return v
		}
		return d
	}
	out := []MergeStage{
		{Key: "waiting", Word: w("waiting", "Waiting")},
		{Key: "landed", Word: w("landed", "Landed"), Reached: &MergeStageReached{OnBranch: q.Branch}},
		{Key: "released", Word: w("released", "Released"), Reached: &MergeStageReached{InTag: "v*"}, Group: true},
	}
	if q.Definition.ReleaseBranch != "" {
		out = append(out[:1], append([]MergeStage{{Key: "on_release", Word: "On release branch", Reached: &MergeStageReached{OnRelease: true}}}, out[1:]...)...)
	}
	return out
}

// EffectiveStages is the stage list a queue reads with: its own, or the default template. A stage with no word is shown by its key.
func (q MergeQueue) EffectiveStages() []MergeStage {
	if len(q.Definition.StageList) == 0 {
		return DefaultMergeStages(q)
	}
	out := make([]MergeStage, len(q.Definition.StageList))
	copy(out, q.Definition.StageList)
	for i := range out {
		if strings.TrimSpace(out[i].Word) == "" {
			out[i].Word = strings.ToUpper(out[i].Key[:1]) + strings.ReplaceAll(out[i].Key[1:], "_", " ")
		}
	}
	return out
}

// cleanStageList checks a list a caller sent and returns it trimmed; an empty list means "the default template".
func cleanStageList(in []MergeStage) ([]MergeStage, error) {
	if len(in) == 0 {
		return nil, nil
	}
	if len(in) > MaxMergeStages {
		return nil, invalidQueue("stage_list: at most " + strconv.Itoa(MaxMergeStages) + " stages")
	}
	out := make([]MergeStage, 0, len(in))
	seen := map[string]bool{}
	groups := 0
	for i, s := range in {
		s.Key, s.Word = strings.TrimSpace(s.Key), strings.TrimSpace(s.Word)
		where := "stage_list: stage " + strconv.Itoa(i+1) + " (" + s.Key + ")"
		if !stageKeyRe.MatchString(s.Key) {
			return nil, invalidQueue(where + ": the key is 1 to 24 lowercase letters, digits or _, starting with a letter")
		}
		if seen[s.Key] {
			return nil, invalidQueue(where + ": the key is used twice")
		}
		seen[s.Key] = true
		for _, r := range reservedStageKeys {
			if s.Key == r {
				return nil, invalidQueue(where + ": " + r + " is what a row can be besides a stage, not a stage")
			}
		}
		if s.Word != "" && !ValidLabel(s.Word, 40) {
			return nil, invalidQueue(where + ": the word must be plain text of 1 to 40 characters")
		}
		if i == 0 {
			if s.Key != MergeStageApproved {
				return nil, invalidQueue(where + ": the first stage is always approved")
			}
			if s.Reached != nil && *s.Reached != (MergeStageReached{}) {
				return nil, invalidQueue(where + ": approved has no check; a review round approving the bytes is the check")
			}
			s.Reached = nil
		} else {
			r := s.Reached
			if r == nil {
				return nil, invalidQueue(where + ": name its check, reached: { on_branch: NAME }, { in_tag: PATTERN } or { url: ADDRESS, holds: commit }")
			}
			r.OnBranch, r.InTag, r.Marker, r.URL, r.Holds = strings.TrimSpace(r.OnBranch), strings.TrimSpace(r.InTag), strings.TrimSpace(r.Marker), strings.TrimSpace(r.URL), strings.TrimSpace(r.Holds)
			if r.URL == "" && r.Holds != "" {
				return nil, invalidQueue(where + ": holds goes with url, the address check")
			}
			if r.URL != "" {
				if why := checkStageURL(r.URL); why != "" {
					return nil, invalidQueue(where + ": " + why)
				}
				if r.Holds != URLHoldsCommit && r.Holds != URLHoldsVersion {
					return nil, invalidQueue(where + ": say what the address's answer names, holds: commit or holds: version")
				}
			}
			if r.OnRelease && r.OnBranch != "" {
				return nil, invalidQueue(where + ": on_branch is a branch name or { of: release }, not both")
			}
			checks := 0
			for _, on := range []bool{r.OnBranch != "" || r.OnRelease, r.InTag != "", r.Marker != "", r.URL != ""} {
				if on {
					checks++
				}
			}
			if checks != 1 {
				return nil, invalidQueue(where + ": name exactly one check, on_branch, in_tag, marker or url")
			}
			if r.Marker != "" && !stageKeyRe.MatchString(r.Marker) {
				return nil, invalidQueue(where + ": marker is a lowercase name of 1 to 24 letters, digits or _")
			}
			if r.OnBranch != "" && !ValidBranchName(r.OnBranch) {
				return nil, invalidQueue(where + ": on_branch is not a branch name")
			}
			if r.InTag != "" && (!tagGlobRe.MatchString(r.InTag) || strings.HasPrefix(r.InTag, "-")) {
				return nil, invalidQueue(where + ": in_tag is a tag name or a glob pattern such as v* (letters, digits, . _ - / * ?)")
			}
		}
		if len(s.Needs) > 0 && i == 0 {
			return nil, invalidQueue(where + ": approved needs nothing; a review round approving the bytes is the check")
		}
		if len(s.Needs) > 2 {
			return nil, invalidQueue(where + ": at most a gate and an OK")
		}
		var gate, ok bool
		for _, n := range s.Needs {
			switch {
			case n.Gate == "batch" && n.OK == "" && !gate:
				gate = true
			case n.OK == "operator" && n.Gate == "" && !ok:
				ok = true
			default:
				return nil, invalidQueue(where + ": needs is { gate: batch } or { ok: operator }, each at most once")
			}
		}
		if s.Group {
			groups++
			if i == 0 || s.Reached.InTag != "v*" {
				return nil, invalidQueue(where + ": rows are grouped under a stage that is in_tag: v* (grouping under another pattern comes later)")
			}
		}
		out = append(out, s)
	}
	if groups > 1 {
		return nil, invalidQueue("stage_list: only one stage groups the rows")
	}
	if len(out) < 2 {
		return nil, invalidQueue("stage_list: a list has approved and at least one more stage")
	}
	return out, nil
}
