package board

import (
	"regexp"
	"strconv"
	"strings"
)

// The stage list of a Deploys queue (Queues slice 5, task #24839): the places a change can be, in order, each with the check that says it was reached. A queue stored without a list reads as the default
// template, which is exactly the three fixed stages Merges always had (Waiting, Landed, Released). The checks are approved (always first), on_branch, in_tag and url (slice 13). A marker, a step a move needs
// and a release branch are later slices; naming one is refused by name, never dropped.

// MergeStageReached is the check of a stage: exactly one of the two git checks or the address check.
type MergeStageReached struct {
	OnBranch string `json:"on_branch,omitempty"` // the change is on this branch (an ancestor, or the same patch after a rebase or cherry-pick)
	InTag    string `json:"in_tag,omitempty"`    // a tag matching this pattern (git's glob: v*) holds the change; the stage's value is the first such tag
	// URL is the url check (slice 13): Coral reads this https address, at most every 5 minutes, and the answer names the commit or the version (Holds) the service runs. A change at or before it is reached.
	// The address is read only after the Operator approved exactly this text (see URLDecisions).
	URL   string `json:"url,omitempty"`
	Holds string `json:"holds,omitempty"` // commit or version: what the address's answer names
	// A field of a later slice: read so that naming it is refused by name.
	Marker string `json:"marker,omitempty"`
}

// MergeStage is one place an item can be.
type MergeStage struct {
	Key     string             `json:"key"`
	Word    string             `json:"word,omitempty"`
	Reached *MergeStageReached `json:"reached,omitempty"` // nil only on the first stage (approved)
	Group   bool               `json:"group,omitempty"`   // rows are grouped under this stage's value (the tag)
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

// DefaultMergeStages is the list a queue with none stored reads as: today's three stages, in the words the queue already has.
func DefaultMergeStages(q MergeQueue) []MergeStage {
	w := func(k, d string) string {
		if v := strings.TrimSpace(q.Definition.Stages[k]); v != "" {
			return v
		}
		return d
	}
	return []MergeStage{
		{Key: "waiting", Word: w("waiting", "Waiting")},
		{Key: "landed", Word: w("landed", "Landed"), Reached: &MergeStageReached{OnBranch: q.Branch}},
		{Key: "released", Word: w("released", "Released"), Reached: &MergeStageReached{InTag: "v*"}, Group: true},
	}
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
			if r.Marker != "" {
				return nil, invalidQueue(where + ": a marker check comes in a later slice; use on_branch, in_tag or url")
			}
			r.OnBranch, r.InTag, r.URL, r.Holds = strings.TrimSpace(r.OnBranch), strings.TrimSpace(r.InTag), strings.TrimSpace(r.URL), strings.TrimSpace(r.Holds)
			named := 0
			for _, c := range []string{r.OnBranch, r.InTag, r.URL} {
				if c != "" {
					named++
				}
			}
			if named != 1 {
				return nil, invalidQueue(where + ": name exactly one check, on_branch, in_tag or url")
			}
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
			if r.OnBranch != "" && (!ValidLabel(r.OnBranch, 120) || strings.HasPrefix(r.OnBranch, "-") || strings.ContainsAny(r.OnBranch, " ~^:?*[\\")) {
				return nil, invalidQueue(where + ": on_branch is not a branch name")
			}
			if r.InTag != "" && (!tagGlobRe.MatchString(r.InTag) || strings.HasPrefix(r.InTag, "-")) {
				return nil, invalidQueue(where + ": in_tag is a tag name or a glob pattern such as v* (letters, digits, . _ - / * ?)")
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
