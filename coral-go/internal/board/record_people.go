package board

import (
	"context"
	"strconv"

	"github.com/subgentic/coral/internal/sqlmarks"
)

// Who made a record, for the lists the Inbox draws (task #25367, slice (c) of who-sent-what, #25340). A task, goal or file row says who created it and who acted on it last, as opaque keys (PersonKey, PersonLocal),
// never names: the dashboard joins a key to a name on GET /api/people. One batched read of record_actors serves a whole page (ActorsOfMany), never one query per row. An agent, Coral and a record made before
// the table have no person and leave the fields empty.

// ActorsOfMany reads who made the records of the given kinds and refs of the given boards, oldest first, from as few queries as the SQLite variable limit allows. The map key is ActorKey(board, kind, ref).
func (s *Store) ActorsOfMany(ctx context.Context, boards, kinds, refs []string) (map[string][]RecordActor, error) {
	out := map[string][]RecordActor{}
	if len(refs) == 0 || len(kinds) == 0 {
		return out, nil
	}
	if len(boards) == 0 {
		return out, nil
	}
	wantBoard := map[string]bool{}
	for _, b := range boards {
		wantBoard[b] = true
	}
	// The board is in the query so it seeks idx_record_actors_ref (board_id, kind, ref, id) instead of scanning every record (task #28921). A key belongs to one board, so chunking the boards keeps each list oldest first.
	for bs := 0; bs < len(boards); bs += 100 {
		bchunk := boards[bs:min(bs+100, len(boards))]
		for start := 0; start < len(refs); start += 300 {
			chunk := refs[start:min(start+300, len(refs))]
			args := make([]any, 0, len(bchunk)+len(kinds)+len(chunk))
			for _, b := range bchunk {
				args = append(args, b)
			}
			for _, k := range kinds {
				args = append(args, k)
			}
			for _, r := range chunk {
				args = append(args, r)
			}
			var rows []struct {
				Board  string  `db:"board_id"`
				Kind   string  `db:"kind"`
				Ref    string  `db:"ref"`
				Detail string  `db:"detail"`
				At     string  `db:"at"`
				Link   *string `db:"via_link"`
				User   *string `db:"via_hub_user"`
				Local  int     `db:"local"`
			}
			q := actorsOfManySQL(len(bchunk), len(kinds), len(chunk))
			if err := s.reader().SelectContext(ctx, &rows, q, args...); err != nil {
				return nil, err
			}
			keys := map[string]string{} // a Hub pair's key once per pair, not once per row
			for _, r := range rows {
				if !wantBoard[r.Board] {
					continue
				}
				a := RecordActor{Kind: r.Kind, Ref: r.Ref, Detail: r.Detail, At: r.At}
				switch {
				case r.Link != nil && *r.Link != "":
					user := ""
					if r.User != nil {
						user = *r.User
					}
					pair := *r.Link + "|" + user
					k, ok := keys[pair]
					if !ok {
						var err error
						if k, err = s.PersonKey(ctx, *r.Link, user); err != nil {
							return nil, err
						}
						keys[pair] = k
					}
					a.Person = k
				case r.Local == 1:
					a.Person = PersonLocal
				}
				out[ActorKey(r.Board, r.Kind, r.Ref)] = append(out[ActorKey(r.Board, r.Kind, r.Ref)], a)
			}
		}
	}
	return out, nil
}

// actorsOfManySQL is ActorsOfMany's statement for that many boards, kinds and refs.
func actorsOfManySQL(boards, kinds, refs int) string {
	return `SELECT board_id, kind, ref, detail, at, via_link, via_hub_user, local FROM record_actors WHERE board_id IN (` + sqlmarks.Marks(boards) + `) AND kind IN (` + sqlmarks.Marks(kinds) + `) AND ref IN (` + sqlmarks.Marks(refs) + `) ORDER BY id`
}

// ActorKey is the key of ActorsOfMany's map.
func ActorKey(board, kind, ref string) string { return board + "\x00" + kind + "\x00" + ref }

// lastPerson is the newest maker among the given lists (each oldest first) by time, and the verb of what they did. verbOf names one record's act.
func lastPerson(lists [][]RecordActor, verbOf func(RecordActor) string) (person, verb string) {
	best := ""
	for _, l := range lists {
		for _, a := range l {
			if a.Person != "" && a.At >= best { // RFC 3339 in UTC sorts as time
				best, person, verb = a.At, a.Person, verbOf(a)
			}
		}
	}
	return person, verb
}

// taskVerb is what a task record's maker did, in the word a row says: "created", "edited", "approved", "rejected".
func taskVerb(a RecordActor) string {
	switch a.Kind {
	case ActorTaskCreate:
		return "created"
	case ActorTaskEdit:
		return "edited"
	case ActorTaskVerdict:
		if a.Detail == "reject" {
			return "rejected"
		}
		return "approved"
	}
	return ""
}

// fillTaskPersons is FillTaskPersons for any list of tasks: at(i) names the board and id of the i-th, set(i, ...) stores what was found.
func (s *Store) fillTaskPersons(ctx context.Context, n int, at func(i int) (string, int64), set func(i int, created, last, verb string)) error {
	boards, refs := []string{}, []string{}
	seenB, seenR := map[string]bool{}, map[string]bool{}
	for i := 0; i < n; i++ {
		b, id := at(i)
		if !seenB[b] {
			seenB[b] = true
			boards = append(boards, b)
		}
		if r := strconv.FormatInt(id, 10); !seenR[r] {
			seenR[r] = true
			refs = append(refs, r)
		}
	}
	got, err := s.ActorsOfMany(ctx, boards, []string{ActorTaskCreate, ActorTaskEdit, ActorTaskVerdict}, refs)
	if err != nil {
		return err
	}
	for i := 0; i < n; i++ {
		b, id := at(i)
		r := strconv.FormatInt(id, 10)
		created := ""
		if c := got[ActorKey(b, ActorTaskCreate, r)]; len(c) > 0 {
			created = c[0].Person
		}
		last, verb := lastPerson([][]RecordActor{got[ActorKey(b, ActorTaskCreate, r)], got[ActorKey(b, ActorTaskEdit, r)], got[ActorKey(b, ActorTaskVerdict, r)]}, taskVerb)
		set(i, created, last, verb)
	}
	return nil
}

// FillTaskPersons sets CreatedPerson, LastPerson and LastVerb on a page of tasks, from one batched read.
func (s *Store) FillTaskPersons(ctx context.Context, tasks []Task) error {
	return s.fillTaskPersons(ctx, len(tasks), func(i int) (string, int64) { return tasks[i].BoardID, tasks[i].ID },
		func(i int, c, l, v string) { tasks[i].CreatedPerson, tasks[i].LastPerson, tasks[i].LastVerb = c, l, v })
}

// FillTaskListPersons is FillTaskPersons for the board's task list page (TaskListItem).
func (s *Store) FillTaskListPersons(ctx context.Context, items []TaskListItem) error {
	return s.fillTaskPersons(ctx, len(items), func(i int) (string, int64) { return items[i].BoardID, items[i].ID },
		func(i int, c, l, v string) { items[i].CreatedPerson, items[i].LastPerson, items[i].LastVerb = c, l, v })
}

// FillGoalPersons sets CreatedPerson and LastPerson on a page of goals (a goal's maker is its creator: goal edits are not kept).
func (s *Store) FillGoalPersons(ctx context.Context, goals []Goal) error {
	boards, refs := []string{}, []string{}
	seenB, seenR := map[string]bool{}, map[string]bool{}
	for i := range goals {
		if !seenB[goals[i].BoardID] {
			seenB[goals[i].BoardID] = true
			boards = append(boards, goals[i].BoardID)
		}
		r := strconv.FormatInt(goals[i].ID, 10)
		if !seenR[r] {
			seenR[r] = true
			refs = append(refs, r)
		}
	}
	got, err := s.ActorsOfMany(ctx, boards, []string{ActorGoalCreate}, refs)
	if err != nil {
		return err
	}
	for i := range goals {
		if c := got[ActorKey(goals[i].BoardID, ActorGoalCreate, strconv.FormatInt(goals[i].ID, 10))]; len(c) > 0 {
			goals[i].CreatedPerson, goals[i].LastPerson, goals[i].LastVerb = c[0].Person, c[0].Person, "created"
		}
	}
	return nil
}

// ArtifactDecisionPeople is who decided each file (by digest) on a board: the newest decision's maker and the state decided.
func (s *Store) ArtifactDecisionPeople(ctx context.Context, board string, digests []string) (map[string][2]string, error) {
	got, err := s.ActorsOfMany(ctx, []string{board}, []string{ActorArtifactDecision}, digests)
	if err != nil {
		return nil, err
	}
	out := map[string][2]string{}
	for _, d := range digests {
		if p, v := lastPerson([][]RecordActor{got[ActorKey(board, ActorArtifactDecision, d)]}, func(a RecordActor) string { return a.Detail }); p != "" {
			out[d] = [2]string{p, v}
		}
	}
	return out, nil
}

// AskPeople is who asked a question and who answered it, as opaque person keys ("" for an agent or no one).
type AskPeople struct {
	Asked    string
	Answered string
}

// AskPeopleOf reads, for each question id of a board, the person who asked it and the person whose post answered it (task #25389: the Inbox Done rows say "asked by X, answered by Y"). An id that is not on the board is left out.
func (s *Store) AskPeopleOf(ctx context.Context, project string, ids []int64) map[int64]AskPeople {
	out := map[int64]AskPeople{}
	for _, id := range ids {
		m, err := s.GetMessageByID(ctx, project, id)
		if err != nil || m == nil {
			continue
		}
		p := AskPeople{Asked: m.Person}
		if m.Ask != nil && m.Ask.Answer != nil {
			p.Answered = m.Ask.Answer.Person
		}
		out[id] = p
	}
	return out
}
