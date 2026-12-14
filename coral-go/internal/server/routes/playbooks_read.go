package routes

// The local, read-only Playbooks library (#26302). Files are discovered by the
// intake loader, never by a request path. Nothing here starts a team or edits a file.
import (
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/playbook"
)

type playbookView struct {
	ID        string              `json:"id"`
	Name      string              `json:"name"`
	Group     string              `json:"group"`
	Folder    string              `json:"folder"`
	Path      string              `json:"path"`
	FileLabel string              `json:"file_label"`
	Order     int                 `json:"order"`
	State     string              `json:"state"`
	Reason    string              `json:"reason,omitempty"`
	Source    string              `json:"source"`
	Any       bool                `json:"any"`
	Match     map[string][]string `json:"match"`
	Template  string              `json:"template"`
	Models    map[string]string   `json:"models"`
	Workflow  *playbook.Workflow  `json:"workflow,omitempty"`
	Rules     playbook.Rules      `json:"rules"`
	Notes     []string            `json:"notes"`
	AskCount  *int                `json:"ask_count"`
	LastAsk   string              `json:"last_ask"`
	Hash      string              `json:"hash,omitempty"`
	// WaitingApproval is set when the playbook's team.template is one an agent made that the Operator has not approved yet (task #26535): the playbook loads, but starts nothing until they approve it.
	WaitingApproval *board.AgentTemplate `json:"waiting_approval,omitempty"`
	definition      *playbook.Playbook
}

type playbookMemberView struct {
	Name      string   `json:"name"`
	Model     string   `json:"model"`
	Allow     []string `json:"allow"`
	Deny      []string `json:"deny"`
	Inherited bool     `json:"inherited"`
}

func playbookID(file string) string { return fmt.Sprintf("pb-%x", sha256.Sum256([]byte(file)))[:27] }

func (h *IntakeHandler) playbookRows(r *http.Request) ([]playbookView, int, error) {
	pbs, problems := h.loadPlaybooks(r.Context())
	own := filepath.Join(h.sess.cfg.CoralDir(), "playbooks")
	makeRow := func(file, name string) playbookView {
		folder := filepath.Dir(file)
		group, label := "This Coral", "Coral playbooks folder: "+filepath.Base(file)
		if folder != own {
			group = "Repository " + filepath.Base(filepath.Dir(filepath.Dir(folder)))
			label = playbook.SubDir + "/" + filepath.Base(file)
		}
		return playbookView{ID: playbookID(file), Name: name, Path: file, Folder: folder, Group: group, FileLabel: label, Match: map[string][]string{}, Models: map[string]string{}, Notes: []string{}}
	}
	rows := make([]playbookView, 0, len(pbs)+len(problems))
	for i, p := range pbs {
		v := makeRow(p.File, p.Name)
		v.Order = i + 1
		v.State = "ready"
		v.Source = p.Intake.Source
		v.Any = p.Intake.Any
		v.Match = p.Intake.Match
		v.Template = p.Team.Template
		v.Models = p.Team.Models
		v.Workflow = p.Workflow
		v.Rules = p.Rules
		v.Notes = p.Notes
		v.Hash = p.Hash
		v.definition = p
		if t, ok := h.AgentMadeTemplate(r.Context(), p.Team.Template); ok && !t.Approved {
			v.WaitingApproval = t
		}
		rows = append(rows, v)
	}
	for _, p := range problems {
		v := makeRow(p.File, strings.TrimSuffix(filepath.Base(p.File), ".yaml"))
		v.State = "invalid"
		v.Reason = p.Reason
		rows = append(rows, v)
	}
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.Folder != b.Folder {
			if a.Folder == own {
				return true
			}
			if b.Folder == own {
				return false
			}
			return a.Folder < b.Folder
		}
		return filepath.Base(a.Path) < filepath.Base(b.Path)
	})
	usage, err := h.bs.PlaybookUsage(r.Context())
	if err != nil {
		return nil, 0, err
	}
	labels := map[string]int{}
	for _, v := range rows {
		labels[v.FileLabel]++
	}
	for i := range rows {
		if labels[rows[i].FileLabel] == 1 {
			u := usage[rows[i].FileLabel]
			n := u.Count
			rows[i].AskCount = &n
			rows[i].LastAsk = u.Last
		}
	}
	return rows, len(pbs), nil
}

func (h *IntakeHandler) refusePlaybooks(w http.ResponseWriter, r *http.Request) bool {
	if h.refuseRead(w, r) {
		return true
	}
	if !operatorOrKeyCaller(r) {
		intakeRefuse(w, http.StatusForbidden, "operator_only", "playbook files are read by the local dashboard or this Coral's API key")
		return true
	}
	return false
}

// Playbooks answers GET /api/playbooks. Order is the intake's order, not a sort.
// A nil ask_count means legacy records cannot distinguish equal repository file labels.
func (h *IntakeHandler) Playbooks(w http.ResponseWriter, r *http.Request) {
	if h.refusePlaybooks(w, r) {
		return
	}
	rows, total, err := h.playbookRows(r)
	if err != nil {
		intakeRefuse(w, 500, "store_failed", "the playbooks' asks could not be read")
		return
	}
	writeJSON(w, 200, map[string]any{"playbooks": rows, "matching_total": total, "own_folder": filepath.Join(h.sess.cfg.CoralDir(), "playbooks")})
}

// Playbook answers GET /api/playbooks/{id}. The opaque id selects only a file
// already returned by the bounded loader; query strings cannot choose a path.
func (h *IntakeHandler) Playbook(w http.ResponseWriter, r *http.Request) {
	if h.refusePlaybooks(w, r) {
		return
	}
	rows, total, err := h.playbookRows(r)
	if err != nil {
		intakeRefuse(w, 500, "store_failed", "the playbook could not be read")
		return
	}
	for _, v := range rows {
		if v.ID != chi.URLParam(r, "id") {
			continue
		}
		text, known := readPlaybookText(v.Path)
		members := []playbookMemberView{}
		brief, dir := "", ""
		if p := v.definition; p != nil {
			brief = p.Team.Brief
			dir = p.Team.Dir
			if dir == "" {
				dir = p.Dir
			}
			seats, _ := h.templateAgents(r.Context(), p.Team.Template, "")
			seats = applyPlaybookMembers(p, seats)
			for _, m := range seats {
				_, own := p.Team.Capabilities[m.Name]
				view := playbookMemberView{Name: m.Name, Model: m.Model, Inherited: !own}
				if m.Capabilities != nil {
					view.Allow = m.Capabilities.Allow
					view.Deny = m.Capabilities.Deny
				}
				members = append(members, view)
			}
		}
		writeJSON(w, 200, map[string]any{"playbook": v, "matching_total": total, "text": text, "text_available": known, "members": members, "brief": brief, "working_dir": dir})
		return
	}
	intakeRefuse(w, 404, "not_found", "that playbook is no longer in the library")
}

// Only a discovered regular file is read, capped just like the parser. Verify
// the opened inode too, so a replaced path is never displayed as the old file.
func readPlaybookText(file string) (string, bool) {
	before, err := os.Lstat(file)
	if err != nil || !before.Mode().IsRegular() || before.Size() > playbook.MaxFileSize {
		return "", false
	}
	f, err := os.Open(file)
	if err != nil {
		return "", false
	}
	defer f.Close()
	after, err := f.Stat()
	if err != nil || !after.Mode().IsRegular() || !os.SameFile(before, after) {
		return "", false
	}
	b, err := io.ReadAll(io.LimitReader(f, playbook.MaxFileSize+1))
	if err != nil || len(b) > playbook.MaxFileSize {
		return "", false
	}
	return string(b), true
}
