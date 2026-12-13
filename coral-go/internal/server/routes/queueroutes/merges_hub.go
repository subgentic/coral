package queueroutes

import (
	"strings"

	"github.com/subgentic/coral/internal/landedcommits"
)

// The Merges read through Coral Hub (task #26297, coral-hub's #334994): the account this computer is linked to may read it, and only that account (the route is owner-only in the tunnel table and RefuseNonOwner is its first line).
// What leaves is the view without what only this computer should hold:
//   - the queue's repository folder (a path on this computer; the repository's name stays, and so does the branch),
//   - git's own error text and a probe's network error text (they name folders, hosts and ports): the few fixed sentences the view knows stay, any other becomes one general sentence,
//   - every line an agent or a person wrote (a task and goal title, a hold's or a send-back's reason, a batch's note and run, what a row waits on) goes through the secret rules, and is dropped when they cannot run,
//   - the Approve and Hold button ids of the OK banner (the buttons are claimed on this computer's board; no claim route is open through the Hub).
//
// Nothing here writes, and a request from this computer is answered as before.

// hubGitError is what a row says through the Hub when git could not answer in a way the view has a sentence for.
const hubGitError = "git could not answer for this row on the computer"

// hubFixedErrors are the error sentences the view itself writes (and git's one error the view names): they carry no path and stay as they are.
var hubFixedErrors = map[string]bool{
	landedcommits.CheckingText:                                        true,
	landedcommits.ErrNoCommit.Error():                                 true,
	"the queue's folder is not in a git repository":                   true,
	"the repository has no main branch (origin/HEAD, main or master)": true,
}

func hubError(s string) string {
	if s == "" || hubFixedErrors[s] {
		return s
	}
	return hubGitError
}

// hubClean puts one free-text line through the secret rules; a line they cannot check is dropped, never sent as it was.
func hubClean(s string) string {
	if s == "" {
		return ""
	}
	if hooks.RedactComment != nil {
		if red, ok := hooks.RedactComment(s); ok {
			return red
		}
	}
	return ""
}

// hubURLError keeps the sentences the Operator's address check writes and cuts a probe's own error text (a host, a port, a certificate) off the one that carries it.
func hubURLError(s string) string {
	const couldNot = "the address could not be read"
	if strings.HasPrefix(s, couldNot) {
		return couldNot
	}
	return hubClean(s)
}

// forHub makes the answer's rows, queue and OK banner what a Hub reader may see. rows and asks are changed in place.
func (h *MergesHandler) forHub(q *mergesQueue, rows []mergesRow, asks []mergesOKAsk) {
	q.Repo = ""
	for i := range q.Batches {
		q.Batches[i].Note = hubClean(q.Batches[i].Note)
		q.Batches[i].Run = hubClean(q.Batches[i].Run)
	}
	for _, c := range q.URLChecks {
		if c != nil {
			c.Error = hubURLError(c.Error)
			c.Value = hubClean(c.Value)
		}
	}
	for i := range rows {
		r := &rows[i]
		r.Title = hubClean(r.Title)
		if r.Goal != nil {
			g := *r.Goal
			g.Title = hubClean(g.Title)
			r.Goal = &g
		}
		r.Landed.Error = hubError(r.Landed.Error)
		r.StageError = hubError(r.StageError)
		if r.Batch != nil {
			b := *r.Batch
			b.Note, b.Run = hubClean(b.Note), hubClean(b.Run)
			r.Batch = &b
		}
		if r.SentBack != nil {
			s := *r.SentBack
			s.Reason = hubClean(s.Reason)
			r.SentBack = &s
		}
		if r.Hold != nil {
			hd := *r.Hold
			hd.Reason = hubClean(hd.Reason)
			r.Hold = &hd
		}
		if r.Waiting != nil {
			w := *r.Waiting
			w.Text, w.Detail = hubClean(w.Text), hubClean(w.Detail)
			r.Waiting = &w
		}
		r.StageNote = hubClean(r.StageNote)
	}
	for i := range asks {
		asks[i].Approve, asks[i].Deny = 0, 0
	}
}

// cloneChecks copies the address checks so that cleaning them leaves the probe's cached answers as they were.
func cloneChecks(in []*mergesURLCheck) []*mergesURLCheck {
	out := make([]*mergesURLCheck, len(in))
	for i, c := range in {
		if c != nil {
			cp := *c
			out[i] = &cp
		}
	}
	return out
}
