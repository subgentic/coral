package queueroutes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Queues, slice 8 (task #24849, spec sections 5 and 8): make a queue from a template or a file, in the shared shape. The definition document is turned into the calls of the type's own store, through
// the type's own route, so who may and what is valid stay exactly what they are for coral-board resource and coral-board merges. Nothing here stores anything itself.
//
//	GET /api/queues/templates            the starter templates (coral-board queues templates lists them)
//	PUT /api/queues/{name}[?check=1]     create or change a queue from its definition document; check=1 says what the document means and changes nothing (any agent may check; a deploys queue's folder is named to the Operator only)
//
// A field this Coral does not know is refused by its name, and so is one a later slice brings: a queue is never made from a document Coral half understood.

// QueueDef is a queue's definition document as apply and check read it: the top level every type shares, then the fields of one type.
type QueueDef struct {
	Name        string             `json:"name"`
	Type        string             `json:"type"`
	Description string             `json:"description,omitempty"`
	Teams       []string           `json:"teams,omitempty"`
	Movers      []string           `json:"movers,omitempty"`
	Words       map[string]string  `json:"words,omitempty"`
	Limits      *QueueDefLimits    `json:"limits,omitempty"`
	Stages      []board.MergeStage `json:"stages,omitempty"`
	Done        map[string]string  `json:"done,omitempty"`
	// Resources
	Where    string                     `json:"where,omitempty"`
	Machine  string                     `json:"machine,omitempty"`
	Members  []string                   `json:"members,omitempty"`
	Match    []string                   `json:"match,omitempty"`
	Allowed  []string                   `json:"allowed,omitempty"`
	Handouts map[string]QueueDefHandout `json:"handouts,omitempty"`
	// Deploys
	Repo   string `json:"repo,omitempty"`
	Branch string `json:"branch,omitempty"`
}

// QueueDefLimits is the capacity: slots and a lease for a resource, batches in flight for a deploys queue.
type QueueDefLimits struct {
	Slots           *int   `json:"slots,omitempty"`
	Lease           string `json:"lease,omitempty"` // a length of time: 30m, 2h
	BatchesInFlight *int   `json:"batches_in_flight,omitempty"`
}

// QueueDefHandout is one value a resource's slot gives its holder: exactly one of range (with each), template or list.
type QueueDefHandout struct {
	Range    string   `json:"range,omitempty"` // from-to: 8450-8489
	Each     int      `json:"each,omitempty"`
	Template string   `json:"template,omitempty"`
	List     []string `json:"list,omitempty"`
}

// QueueTemplate is a starting point. Ready is false for one whose parts come with a later Coral: the picker shows it and says so.
type QueueTemplate struct {
	ID    string   `json:"id"`
	Type  string   `json:"type"` // resources | deploys | spend
	Title string   `json:"title"`
	Line  string   `json:"line"`
	Ready bool     `json:"ready"`
	Later string   `json:"later,omitempty"` // why it is not ready yet
	Needs []string `json:"needs,omitempty"` // the fields create must be given (--set)
	Doc   QueueDef `json:"doc"`
}

// BranchOfQueue in a stage's on_branch is the queue's own branch: a template's Landed stage follows the branch it is given.
const BranchOfQueue = "{branch}"

func slotsOf(n int) *int { return &n }

// QueueTemplates are the starter templates, in the picker's order (spec section 5: the same nine, plus the blank stage list of open question 2).
func QueueTemplates() []QueueTemplate {
	later := func(id, typ, title, line, why string) QueueTemplate {
		return QueueTemplate{ID: id, Type: typ, Title: title, Line: line, Later: why, Doc: QueueDef{Name: id, Type: typ}}
	}
	return []QueueTemplate{
		{ID: "computer", Type: "resources", Title: "One computer", Line: "One computer agents take turns on: one run at a time.", Ready: true, Doc: QueueDef{Name: "computer", Type: "resources",
			Description: "One computer agents take turns on. Claim it, run, and it goes back when your command ends.", Limits: &QueueDefLimits{Slots: slotsOf(1), Lease: "1h"}, Where: "here"}},
		{ID: "pool", Type: "resources", Title: "A pool of computers", Line: "Several computers that run the same work: a run goes to the least busy one.", Ready: true, Needs: []string{"members"}, Doc: QueueDef{Name: "pool", Type: "resources",
			Description: "Computers that run the same work. Claim the pool and Coral picks the least busy member."}},
		{ID: "test-servers", Type: "resources", Title: "Test servers: ports and a folder", Line: "Four slots, each with its own port range and data folder.", Ready: true, Doc: QueueDef{Name: "test-servers", Type: "resources",
			Description: "A port range and a data folder for one test server. Claim it, start your server on the ports you are given, and use the folder for its data.",
			Limits:      &QueueDefLimits{Slots: slotsOf(4), Lease: "30m"}, Where: "here",
			Handouts: map[string]QueueDefHandout{"port": {Range: "8450-8489", Each: 10}, "folder": {Template: "/tmp/ts-{slot}"}}}},
		{ID: "merges", Type: "deploys", Title: "Merges: Approved, On main, Tagged", Line: "Approved changes, then on the branch, then in a release tag.", Ready: true, Needs: []string{"repo"}, Doc: QueueDef{Name: "merges", Type: "deploys", Branch: "main",
			Description: "Approved changes on their way to main and into a release.",
			Stages: []board.MergeStage{{Key: "approved", Word: "Approved"}, {Key: "landed", Word: "On main", Reached: &board.MergeStageReached{OnBranch: BranchOfQueue}},
				{Key: "released", Word: "Tagged", Reached: &board.MergeStageReached{InTag: "v*"}, Group: true}}}},
		later("release-branch", "deploys", "Release branch, then main, then tagged", "A change lands on its release's branch first.", "a stage on each release's own branch comes with a later Coral"),
		later("staging-production", "deploys", "Staging and production", "Stages your deploy script records.", "stages a deploy script records come with a later Coral"),
		{ID: "blank", Type: "deploys", Title: "Blank stage list", Line: "Approved, then one stage you name: add your own.", Ready: true, Needs: []string{"repo"}, Doc: QueueDef{Name: "blank", Type: "deploys", Branch: "main",
			Stages: []board.MergeStage{{Key: "approved", Word: "Approved"}, {Key: "done", Word: "Done", Reached: &board.MergeStageReached{OnBranch: BranchOfQueue}}}}},
		later("daily-tokens", "spend", "Daily token budget", "Tokens per day for everything.", "Spend comes with a later Coral"),
		later("team-budget", "spend", "Budget per team", "Tokens per day for one team.", "Spend comes with a later Coral"),
		later("paid-api", "spend", "Paid API budget", "Money for paid calls such as an image API.", "Spend comes with a later Coral"),
	}
}

// Templates answers GET /api/queues/templates.
func (h *QueuesHandler) Templates(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"templates": QueueTemplates()})
}

// laterFields are the spec's fields a later slice brings: named, so the answer says when rather than "no such field".
var laterFields = map[string]string{
	"setup": "setup and cleanup come with a later Coral (a resource's setup line is set with coral-board resource define --prelude, by the Operator)", "cleanup": "setup and cleanup come with a later Coral",
	"per_agent": "a limit per agent comes with a later Coral", "release_branch": "a branch per release comes with a later Coral", "match_trailer": "matching by a trailer comes with a later Coral",
	"needs": "the steps a move needs come with a later Coral", "holds": "an address check comes with a later Coral", "budgets": "Spend comes with a later Coral", "stuck_after": "stuck_after comes with a later Coral",
}

var unknownFieldRe = regexp.MustCompile(`unknown field "([^"]+)"`)

// ParseQueueDef reads a definition document: the queue itself, or the same under a top-level "queue". Strict: an unknown field is an error that names it.
func ParseQueueDef(raw []byte) (QueueDef, error) {
	var d QueueDef
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		return d, errors.New("the document is not a queue definition: " + err.Error())
	}
	if inner, ok := top["queue"]; ok {
		if len(top) != 1 {
			for k := range top {
				if k != "queue" {
					return d, fmt.Errorf("%s: the document has queue: and nothing else at its top", k)
				}
			}
		}
		raw = inner
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&d); err != nil {
		if m := unknownFieldRe.FindStringSubmatch(err.Error()); m != nil {
			if why, ok := laterFields[m[1]]; ok {
				return d, fmt.Errorf("%s: %s; leave it out", m[1], why)
			}
			if why, ok := laterFields[m[1][strings.LastIndex(m[1], ".")+1:]]; ok {
				return d, fmt.Errorf("%s: %s; leave it out", m[1], why)
			}
			return d, fmt.Errorf("%s: no such field in a queue definition", m[1])
		}
		return d, errors.New("the document is not a queue definition: " + err.Error())
	}
	return d, nil
}

// QueueApplied is the answer to a check or an apply: what the document means, and what changed (nothing, for a check).
type QueueApplied struct {
	Name    string   `json:"name"`
	Type    string   `json:"type"`
	Exists  bool     `json:"exists"`  // a queue of this name was there before
	Applied bool     `json:"applied"` // false for a check
	Changes []string `json:"changes"` // "created", or the fields that changed; empty when nothing would
	Meaning string   `json:"meaning"`
	Source  string   `json:"source,omitempty"` // the type's own route that holds it now
}

// Apply answers PUT /api/queues/{name}.
func (h *QueuesHandler) Apply(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32768))
	if err != nil {
		routekit.ErrBadRequest(w, "the document is larger than 32 KB")
		return
	}
	d, err := ParseQueueDef(raw)
	if err != nil {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	name := chi.URLParam(r, "name")
	if d.Name == "" {
		d.Name = name
	}
	if d.Name != name {
		routekit.ErrBadRequest(w, "name: the document names "+strconv.Quote(d.Name)+" and the address "+strconv.Quote(name)+"; they must be the same")
		return
	}
	check := r.URL.Query().Get("check") == "1"
	switch d.Type {
	case "resources":
		h.applyResource(w, r, d, check)
	case "deploys":
		h.applyDeploys(w, r, d, check)
	case "spend":
		routekit.ErrBadRequest(w, "type: Spend comes with a later Coral; resources and deploys queues can be made now")
	case "":
		routekit.ErrBadRequest(w, "type: resources or deploys")
	default:
		routekit.ErrBadRequest(w, "type: "+strconv.Quote(d.Type)+" is not a queue type; resources or deploys")
	}
}

// --- resources ---

type resourceBody struct {
	Slots       int                     `json:"slots"`
	Machine     string                  `json:"machine"`
	Where       string                  `json:"where,omitempty"`
	MaxLeaseS   int                     `json:"max_lease_seconds"`
	Allowed     []string                `json:"allowed,omitempty"`
	Match       []string                `json:"match,omitempty"`
	Members     []string                `json:"members,omitempty"`
	Description string                  `json:"description,omitempty"`
	Handouts    []resourcequeue.Handout `json:"handouts"`
}

var rangeRe = regexp.MustCompile(`^\s*(\d{1,5})\s*-\s*(\d{1,5})\s*$`)

func (d QueueDef) resourceBody() (resourceBody, error) {
	b := resourceBody{Machine: d.Machine, Where: d.Where, Allowed: d.Allowed, Match: d.Match, Members: d.Members, Description: d.Description, Handouts: []resourcequeue.Handout{}}
	if len(d.Stages) > 0 {
		return b, errors.New("stages: a resources queue's stages are fixed (waiting, holding, done); leave them out")
	}
	if len(d.Words) > 0 {
		return b, errors.New("words: a resources queue has no words of its own yet; leave them out")
	}
	if len(d.Teams) > 0 {
		return b, errors.New("teams: a resource serves every team; name agents with allowed (teams on a resource come with a later Coral)")
	}
	if len(d.Movers) > 0 && !slices.Equal(d.Movers, []string{"operator", "orchestrator"}) {
		return b, errors.New("movers: a resource's movers are the Operator and Orchestrators (others come with a later Coral); leave it out")
	}
	if len(d.Done) > 0 {
		return b, errors.New("done: a resource's slot goes back when its holder is done; leave it out")
	}
	if d.Repo != "" || d.Branch != "" {
		return b, errors.New("repo and branch belong to a deploys queue")
	}
	if d.Limits != nil {
		if d.Limits.BatchesInFlight != nil {
			return b, errors.New("limits.batches_in_flight belongs to a deploys queue")
		}
		if d.Limits.Slots != nil {
			b.Slots = *d.Limits.Slots
		}
		if d.Limits.Lease != "" {
			lease, err := time.ParseDuration(d.Limits.Lease)
			if err != nil || lease <= 0 || lease > 24*time.Hour || lease%time.Second != 0 {
				return b, errors.New("limits.lease: a length of time such as 30m or 2h, at most 24h")
			}
			b.MaxLeaseS = int(lease / time.Second)
		}
	}
	if len(d.Members) > 0 && b.Slots != 0 {
		return b, errors.New("limits.slots: a pool has none of its own; its members have the slots")
	}
	if len(d.Members) == 0 && b.Slots < 1 {
		return b, errors.New("limits.slots: how many may hold it at once, 1 to 100 (or members, for a pool)")
	}
	names := make([]string, 0, len(d.Handouts))
	for n := range d.Handouts {
		names = append(names, n)
	}
	kindRank := func(ho QueueDefHandout) int { // ranges, then templates, then lists, each by name: the order a map does not keep, made the same every time
		switch {
		case ho.Range != "":
			return 0
		case ho.Template != "":
			return 1
		}
		return 2
	}
	sort.Slice(names, func(i, j int) bool {
		a, b := kindRank(d.Handouts[names[i]]), kindRank(d.Handouts[names[j]])
		return a < b || (a == b && names[i] < names[j])
	})
	for _, n := range names {
		ho, at := d.Handouts[n], "handouts."+n
		kinds := 0
		for _, set := range []bool{ho.Range != "", ho.Template != "", len(ho.List) > 0} {
			if set {
				kinds++
			}
		}
		if kinds != 1 {
			return b, errors.New(at + ": give exactly one of range (with each), template or list")
		}
		switch {
		case ho.Range != "":
			m := rangeRe.FindStringSubmatch(ho.Range)
			if m == nil || ho.Each < 1 {
				return b, errors.New(at + ": a range is from-to, such as 8450-8489, with each: how many numbers one slot gets")
			}
			from, _ := strconv.Atoi(m[1])
			to, _ := strconv.Atoi(m[2])
			b.Handouts = append(b.Handouts, resourcequeue.Handout{Name: n, Kind: resourcequeue.HandoutRange, From: from, To: to, Each: ho.Each})
		case ho.Each != 0:
			return b, errors.New(at + ": each goes with a range")
		case ho.Template != "":
			b.Handouts = append(b.Handouts, resourcequeue.Handout{Name: n, Kind: resourcequeue.HandoutTemplate, Template: ho.Template})
		default:
			b.Handouts = append(b.Handouts, resourcequeue.Handout{Name: n, Kind: resourcequeue.HandoutList, List: ho.List})
		}
	}
	return b, nil
}

// checkResource makes the checks PUT /api/resources/{name} and the queue's Define make, and stores nothing.
func checkResource(name string, b resourceBody, isNew bool) error {
	if !resourceNameRe.MatchString(name) {
		return errors.New("name: letters, digits, dot, dash and underscore, up to 64")
	}
	if b.Slots > 100 {
		return errors.New("limits.slots: 1 to 100")
	}
	if len(b.Members) > resourcequeue.MaxMembers {
		return fmt.Errorf("members: a pool has at most %d", resourcequeue.MaxMembers)
	}
	if len(b.Allowed) > 100 {
		return errors.New("allowed: at most 100 agents")
	}
	if b.Where != "" && b.Where != resourcequeue.WhereHere && b.Where != resourcequeue.WhereRemote {
		return errors.New("where: here (this computer) or remote (another one, through the Operator's ssh alias for it)")
	}
	if err := resourcequeue.ValidMatch(b.Match); err != nil {
		return errors.New("match: " + strings.TrimPrefix(err.Error(), "resourcequeue: "))
	}
	if len(b.Members) > 0 && len(b.Handouts) > 0 {
		return errors.New("handouts: a pool's handouts are its members'; give them to each member")
	}
	if err := resourcequeue.ValidHandouts(b.Handouts, b.Slots); err != nil {
		return errors.New("handouts: " + strings.TrimPrefix(err.Error(), "resourcequeue: "))
	}
	if isNew && cleanDescription(b.Description) == "" {
		return errors.New("description: a new resource needs one: what it is for and how to use it, in a few lines of plain text")
	}
	return nil
}

func resourceMeaning(b resourceBody) string {
	if len(b.Members) > 0 {
		return fmt.Sprintf("a pool of %d computers: %s; a run goes to the least busy member", len(b.Members), strings.Join(b.Members, ", "))
	}
	s := strconv.Itoa(b.Slots) + " " + routekit.Plural(b.Slots, "slot", "slots")
	if len(b.Handouts) > 0 {
		parts := []string{}
		for _, ho := range b.Handouts {
			switch ho.Kind {
			case resourcequeue.HandoutRange:
				parts = append(parts, fmt.Sprintf("%d %ss from %d", ho.Each, strings.TrimSuffix(ho.Name, "s"), ho.From))
			case resourcequeue.HandoutTemplate:
				parts = append(parts, fmt.Sprintf("a %s (%s)", ho.Name, ho.Template))
			default:
				parts = append(parts, fmt.Sprintf("a %s from a list of %d", ho.Name, len(ho.List)))
			}
		}
		s += ", each with " + joinAnd(parts)
	}
	if b.MaxLeaseS > 0 {
		s += "; a lease of " + leaseWords(b.MaxLeaseS)
	}
	if b.Where == resourcequeue.WhereRemote {
		s += "; runs on another computer"
	}
	if len(b.Allowed) > 0 {
		s += "; only " + joinAnd(b.Allowed) + " may claim it"
	}
	return s
}

func (h *QueuesHandler) applyResource(w http.ResponseWriter, r *http.Request, d QueueDef, check bool) {
	b, err := d.resourceBody()
	if err != nil {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	if h.deployNamed(r, d.Name) {
		routekit.ErrBadRequest(w, "name: a deploys queue is named "+strconv.Quote(d.Name)+"; a queue's name is unique across types")
		return
	}
	old, missing := h.R.M.Queue().Status(d.Name)
	exists := missing == nil
	if err := checkResource(d.Name, b, !exists); err != nil {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	ans := QueueApplied{Name: d.Name, Type: "resources", Exists: exists, Applied: !check, Meaning: resourceMeaning(b), Changes: []string{}}
	if !exists {
		ans.Changes = []string{"created"}
	} else {
		o := old.Resource
		ch := func(field string, same bool) {
			if !same {
				ans.Changes = append(ans.Changes, field)
			}
		}
		ch("description", b.Description == "" || cleanDescription(b.Description) == o.Description)
		ch("limits.slots", b.Slots == o.Slots)
		ch("limits.lease", time.Duration(b.MaxLeaseS)*time.Second == o.MaxLease)
		ch("where", b.Where == o.Where)
		ch("machine", cleanText(b.Machine, 128) == o.Machine)
		ch("members", slices.Equal(cleanMembers(b.Members), o.Members))
		ch("match", slices.Equal(b.Match, o.Match))
		ch("allowed", slices.Equal(b.Allowed, o.Allowed) || (len(b.Allowed) == 0 && len(o.Allowed) == 0))
		ch("handouts", sameHandouts(b.Handouts, o.Handouts))
	}
	if check {
		routekit.WriteJSON(w, http.StatusOK, ans)
		return
	}
	if code, body := subCall(r, http.MethodPut, "/api/resources/"+d.Name, map[string]string{"name": d.Name}, b, h.R.Define); code >= 300 {
		forward(w, code, body)
		return
	}
	ans.Source = "/api/resources/" + d.Name
	routekit.WriteJSON(w, http.StatusOK, ans)
}

func sameHandouts(a, b []resourcequeue.Handout) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return (len(a) == 0 && len(b) == 0) || bytes.Equal(x, y)
}

// --- deploys ---

func (h *QueuesHandler) deployNamed(r *http.Request, name string) bool {
	qs, err := h.B.ListMergeQueues(r.Context())
	if err != nil {
		return false
	}
	return slices.ContainsFunc(qs, func(q board.MergeQueue) bool { return q.Name == name })
}

func (d QueueDef) deploysBody() (queueBody, error) {
	b := queueBody{}
	if d.Where != "" || d.Machine != "" || len(d.Members) > 0 || len(d.Match) > 0 || len(d.Allowed) > 0 || len(d.Handouts) > 0 {
		return b, errors.New("where, machine, members, match, allowed and handouts belong to a resources queue")
	}
	if d.Limits != nil {
		if d.Limits.Slots != nil || d.Limits.Lease != "" {
			return b, errors.New("limits.slots and limits.lease belong to a resources queue")
		}
		if d.Limits.BatchesInFlight != nil && *d.Limits.BatchesInFlight != 1 {
			return b, errors.New("limits.batches_in_flight: one batch at a time is what Coral does now; leave it out or say 1")
		}
	}
	for k, v := range d.Done {
		if k != "post" || v != "teams" {
			return b, errors.New("done: a deploys queue posts one line to its teams (post: teams); leave it out")
		}
	}
	branch := d.Branch
	if branch == "" {
		branch = "main"
	}
	b.Name, b.Repo, b.Branch, b.Description = &d.Name, &d.Repo, &branch, &d.Description
	if len(d.Teams) > 0 {
		b.Teams = &d.Teams
	}
	if len(d.Movers) > 0 {
		b.Movers = &d.Movers
	}
	stages := slices.Clone(d.Stages)
	for i := range stages {
		if stages[i].Reached != nil && stages[i].Reached.OnBranch == BranchOfQueue {
			rc := *stages[i].Reached
			rc.OnBranch = branch
			stages[i].Reached = &rc
		}
	}
	for k, v := range d.Words {
		switch {
		case strings.HasPrefix(k, "column."):
			if b.Columns == nil {
				b.Columns = map[string]string{}
			}
			b.Columns[strings.TrimPrefix(k, "column.")] = v
		case strings.HasPrefix(k, "stage."):
			at := slices.IndexFunc(stages, func(s board.MergeStage) bool { return s.Key == strings.TrimPrefix(k, "stage.") })
			if at < 0 {
				return b, errors.New("words." + k + ": no stage of that key; a stage's word goes on the stage")
			}
			if stages[at].Word == "" {
				stages[at].Word = v
			}
		default:
			return b, errors.New("words." + k + ": a word is column.task, column.change, column.stage or stage.<key>")
		}
	}
	if len(stages) > 0 {
		b.StageList = &stages
	}
	return b, nil
}

func deploysMeaning(q board.MergeQueue) string {
	stages := q.EffectiveStages()
	parts := make([]string, 0, len(stages))
	for _, s := range stages {
		w := s.Word
		if w == "" {
			w = s.Key
		}
		switch {
		case s.Reached == nil:
			parts = append(parts, w+" (a review approved it)")
		case s.Reached.InTag != "":
			parts = append(parts, w+" (a tag matching "+s.Reached.InTag+" holds it)")
		default:
			parts = append(parts, w+" (on "+s.Reached.OnBranch+")")
		}
	}
	teams := "every team"
	if len(q.Teams) > 0 {
		teams = joinAnd(q.Teams)
	}
	return fmt.Sprintf("%s: %s; watches %s; takes the approved tasks of %s", strconv.Itoa(len(stages))+" "+routekit.Plural(len(stages), "stage", "stages"), strings.Join(parts, ", "), q.Repo, teams)
}

func (h *QueuesHandler) applyDeploys(w http.ResponseWriter, r *http.Request, d QueueDef, check bool) {
	b, err := d.deploysBody()
	if err != nil {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	if d.Repo == "" {
		routekit.ErrBadRequest(w, "repo: the folder of the repository this queue watches")
		return
	}
	if _, missing := h.R.M.Queue().Status(d.Name); missing == nil {
		routekit.ErrBadRequest(w, "name: a resource is named "+strconv.Quote(d.Name)+"; a queue's name is unique across types")
		return
	}
	qs, err := h.B.ListMergeQueues(r.Context())
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the deploys queues")
		return
	}
	var cur *board.MergeQueue
	for i := range qs {
		if qs[i].Name == d.Name {
			cur = &qs[i]
			break
		}
	}
	// What would be stored: the current queue with the document over it, or a new one.
	next := board.MergeQueue{}
	if cur != nil {
		next = *cur
	}
	next.Name, next.Repo, next.Branch, next.Definition.Description = *b.Name, *b.Repo, *b.Branch, *b.Description
	if root, ok := h.M.KnownRepo(r.Context(), d.Repo); ok {
		next.Repo = root
	} else {
		routekit.ErrBadRequest(w, "repo: that folder is not in a repository a team's agents work in; name a folder of one of them")
		return
	}
	if b.Teams != nil {
		next.Teams = *b.Teams
	}
	if b.Movers != nil {
		next.Movers = *b.Movers
	}
	if b.StageList != nil {
		next.Definition.StageList = *b.StageList
	} else if cur == nil {
		next.Definition.StageList = nil
	}
	if b.Columns != nil {
		cols := map[string]string{}
		for k, v := range next.Definition.Columns {
			cols[k] = v
		}
		for k, v := range b.Columns {
			cols[k] = v
		}
		next.Definition.Columns = cols
	}
	if err := board.CheckMergeQueue(next); err != nil {
		routekit.ErrBadRequest(w, strings.TrimPrefix(err.Error(), "board: "))
		return
	}
	// A deploys queue's folder is the Operator's at this computer to read (GET /api/queues shows it to them only): anyone else's answer names no path, not even the root its own
	// folder resolves to, and its Changes never say whether that folder matches the stored one (task #24916, QA's SHOULD on #24849).
	operator := operatorAtThisComputer(r)
	shown := next
	if !operator {
		shown.Repo = "the repository named in the document"
	}
	ans := QueueApplied{Name: d.Name, Type: "deploys", Exists: cur != nil, Applied: !check, Meaning: deploysMeaning(shown), Changes: []string{}}
	if cur == nil {
		ans.Changes = []string{"created"}
	} else {
		ch := func(field string, same bool) {
			if !same {
				ans.Changes = append(ans.Changes, field)
			}
		}
		ch("description", cur.Definition.Description == next.Definition.Description)
		ch("repo", !operator || cur.Repo == next.Repo)
		ch("branch", cur.Branch == next.Branch)
		ch("teams", slices.Equal(cur.Teams, next.Teams))
		ch("movers", slices.Equal(cur.Movers, next.Movers))
		x, _ := json.Marshal(cur.EffectiveStages())
		y, _ := json.Marshal(next.EffectiveStages())
		ch("stages", bytes.Equal(x, y))
		x, _ = json.Marshal(cur.Definition.Columns)
		y, _ = json.Marshal(next.Definition.Columns)
		ch("words", bytes.Equal(x, y) || (len(cur.Definition.Columns) == 0 && len(next.Definition.Columns) == 0))
	}
	if check {
		routekit.WriteJSON(w, http.StatusOK, ans)
		return
	}
	var code int
	var body []byte
	if cur == nil {
		code, body = subCall(r, http.MethodPost, "/api/merges/queues", nil, b, h.M.CreateQueue)
	} else {
		id := strconv.FormatInt(cur.ID, 10)
		code, body = subCall(r, http.MethodPatch, "/api/merges/queues/"+id, map[string]string{"id": id}, b, h.M.EditQueue)
	}
	if code >= 300 {
		forward(w, code, body)
		return
	}
	var stored board.MergeQueue
	if json.Unmarshal(body, &stored) == nil && stored.ID > 0 {
		ans.Source = "/api/merges/queues/" + strconv.FormatInt(stored.ID, 10)
	}
	routekit.WriteJSON(w, http.StatusOK, ans)
}

// KnownRepo is knownRepo for the queues route: the root of a repository a team's agents work in.
func (h *MergesHandler) KnownRepo(ctx context.Context, dir string) (string, bool) {
	return h.knownRepo(ctx, dir)
}

// --- the call into a type's own route ---

type captured struct {
	h    http.Header
	code int
	buf  bytes.Buffer
}

func (c *captured) Header() http.Header { return c.h }
func (c *captured) WriteHeader(code int) {
	if c.code == 0 {
		c.code = code
	}
}
func (c *captured) Write(b []byte) (int, error) {
	if c.code == 0 {
		c.code = http.StatusOK
	}
	return c.buf.Write(b)
}

// subCall runs a type's own handler for this request's caller: the same actor, so its own rules for who may stay the rules.
func subCall(r *http.Request, method, path string, params map[string]string, body any, fn http.HandlerFunc) (int, []byte) {
	raw, _ := json.Marshal(body)
	rc := chi.NewRouteContext()
	for k, v := range params {
		rc.URLParams.Add(k, v)
	}
	r2 := r.Clone(context.WithValue(r.Context(), chi.RouteCtxKey, rc))
	r2.Method = method
	r2.URL = &url.URL{Path: path}
	r2.Body = io.NopCloser(bytes.NewReader(raw))
	r2.ContentLength = int64(len(raw))
	r2.Header.Set("Content-Type", "application/json")
	c := &captured{h: http.Header{}}
	fn(c, r2)
	return c.code, c.buf.Bytes()
}

func forward(w http.ResponseWriter, code int, body []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_, _ = w.Write(body)
}

// --- words ---

func joinAnd(xs []string) string {
	switch len(xs) {
	case 0:
		return ""
	case 1:
		return xs[0]
	}
	return strings.Join(xs[:len(xs)-1], ", ") + " and " + xs[len(xs)-1]
}

func leaseWords(s int) string {
	d := time.Duration(s) * time.Second
	switch {
	case d%time.Hour == 0:
		return strconv.Itoa(int(d/time.Hour)) + " " + routekit.Plural(int(d/time.Hour), "hour", "hours")
	case d%time.Minute == 0:
		return strconv.Itoa(int(d/time.Minute)) + " min"
	}
	return d.String()
}
