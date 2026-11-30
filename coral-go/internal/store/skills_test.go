package store

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/skills"
)

func skillStore(t *testing.T) (context.Context, *SessionStore, *DB) {
	t.Helper()
	ctx := context.Background()
	db, err := openCopyOfTemplate(t, filepath.Join(t.TempDir(), "skills.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	return ctx, NewSessionStore(db), db
}

func skillOf(name, desc, body string, files ...skills.File) *skills.Skill {
	return &skills.Skill{Name: name, Description: desc, Body: body, Metadata: map[string]string{"tags": "release, changelog"},
		Files: append([]skills.File{{Path: "SKILL.md", Size: 10, Kind: skills.KindInstructions, SHA256: strings.Repeat("a", 64)}}, files...)}
}

// addSkill and approveSkill bind the skill to the digest being given (as a parsed zip is), unless the test set one itself.
func addSkill(ctx context.Context, ss *SessionStore, in AddSkillInput) (*SkillRow, bool, error) {
	if in.Skill != nil && in.Skill.Digest == "" {
		in.Skill.Digest = in.Digest
	}
	return ss.AddSkill(ctx, in)
}

func approveSkill(ctx context.Context, ss *SessionStore, id, digest string, ack bool, sk *skills.Skill) error {
	if sk != nil && sk.Digest == "" {
		sk.Digest = digest
	}
	return ss.ApproveSkill(ctx, id, digest, ack, sk)
}

func dg(n int) string { return fmt.Sprintf("%064x", n) }

var script = skills.File{Path: "scripts/run.sh", Size: 5, Kind: skills.KindScript, SHA256: strings.Repeat("b", 64)}

func TestAnOperatorsSkillIsApprovedAtOnceAndSearchable(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	row, created, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("release-notes", "Writes release notes from merged PRs.", "List the merged pull requests since the tag."), Digest: dg(1), Kind: PublisherOperator})
	require.NoError(t, err)
	require.True(t, created)
	assert.Equal(t, SkillApproved, row.Status)
	assert.Equal(t, 1, row.Version)
	got, err := ss.GetApprovedSkill(ctx, row.ID)
	require.NoError(t, err)
	assert.Equal(t, dg(1), got.Digest)
	hits, err := ss.SearchSkills(ctx, "release notes", 10)
	require.NoError(t, err)
	require.Len(t, hits, 1)
	assert.Equal(t, "release-notes", hits[0].Name)
	// the same name and digest again is the same row
	again, created, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("release-notes", "x", "y"), Digest: dg(1), Kind: PublisherOperator})
	require.NoError(t, err)
	assert.False(t, created)
	assert.Equal(t, row.ID, again.ID)
}

func TestAnAgentsSkillWaitsAndNobodyElseCanSeeIt(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	row, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("db-review", "Checks a SQL migration for locks.", "Look for ALTER TABLE."), Digest: dg(2), Kind: PublisherAgent, Agent: "Backend Dev", Team: "alpha"})
	require.NoError(t, err)
	assert.Equal(t, SkillPending, row.Status)
	assert.Equal(t, "Backend Dev", row.PublisherAgent)
	assert.Equal(t, "alpha", row.PublisherTeam)
	_, err = ss.GetApprovedSkill(ctx, row.ID)
	assert.ErrorIs(t, err, ErrSkillNotFound, "a pending skill is not served")
	hits, err := ss.SearchSkills(ctx, "migration", 10)
	require.NoError(t, err)
	assert.Empty(t, hits, "a pending skill is not searchable")
	pending, err := ss.ListSkills(ctx, SkillPending)
	require.NoError(t, err)
	assert.Len(t, pending, 1, "the Operator sees it")
	// reject: still not served, and the same answer as for a skill that does not exist
	require.NoError(t, ss.RejectSkill(ctx, row.ID))
	_, err = ss.GetApprovedSkill(ctx, row.ID)
	assert.ErrorIs(t, err, ErrSkillNotFound)
	_, err = ss.GetApprovedSkill(ctx, "00000000000000000000000000000000")
	assert.ErrorIs(t, err, ErrSkillNotFound)
}

func TestAnAgentCannotPublishScriptsOrFilesThatCannotBeShown(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	for name, f := range map[string]skills.File{"script": script, "binary": {Path: "assets/x.png", Size: 4, Kind: skills.KindNotReviewable, SHA256: strings.Repeat("c", 64)}} {
		_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("with-"+name, "d", "b", f), Digest: dg(3), Kind: PublisherAgent, Agent: "Dev"})
		assert.ErrorIs(t, err, ErrAgentScripts, name)
	}
	// an Operator's own needs the second click
	_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("scripted", "d", "b", script), Digest: dg(4), Kind: PublisherOperator})
	assert.ErrorIs(t, err, ErrNeedScriptsAck)
	row, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("scripted", "d", "b", script), Digest: dg(4), Kind: PublisherOperator, ScriptsAcked: true})
	require.NoError(t, err)
	assert.True(t, row.HasScripts)
	assert.True(t, row.ScriptsAcked)
}

func TestApprovalIsOnTheDigestAndAScriptedSkillNeedsTheSecondClick(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	sk := skillOf("db-review", "Checks a SQL migration.", "Look for ALTER TABLE.")
	row, _, err := addSkill(ctx, ss, AddSkillInput{Skill: sk, Digest: dg(5), Kind: PublisherAgent, Agent: "Dev"})
	require.NoError(t, err)
	assert.ErrorIs(t, approveSkill(ctx, ss, row.ID, dg(6), false, sk), ErrSkillDigest, "not the digest the Operator was shown")
	assert.ErrorIs(t, approveSkill(ctx, ss, "nope", dg(5), false, sk), ErrSkillNotFound)
	require.NoError(t, approveSkill(ctx, ss, row.ID, dg(5), false, sk))
	assert.ErrorIs(t, approveSkill(ctx, ss, row.ID, dg(5), false, sk), ErrSkillState, "already decided")
	hits, _ := ss.SearchSkills(ctx, "migration", 10)
	assert.Len(t, hits, 1, "approved: searchable")
	// a row with scripts can exist as pending only through the Operator's own path today; force one to pin the second click
	_, err = ss.db.ExecContext(ctx, `INSERT INTO skills (id, name, version, digest, status, publisher_kind, has_scripts, created_at) VALUES ('s1', 'scr', 1, ?, 'pending', 'operator', 1, 'now')`, dg(7))
	require.NoError(t, err)
	scr := skillOf("scr", "d", "b", script)
	assert.ErrorIs(t, approveSkill(ctx, ss, "s1", dg(7), false, scr), ErrNeedScriptsAck)
	require.NoError(t, approveSkill(ctx, ss, "s1", dg(7), true, scr))
}

func TestANewAgentVersionOfAnApprovedSkillWaitsAndTheOldOneStaysLive(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	v1, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("notes", "Release notes v1.", "b"), Digest: dg(8), Kind: PublisherOperator})
	require.NoError(t, err)
	v2, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("notes", "Release notes v2 changed.", "b"), Digest: dg(9), Kind: PublisherAgent, Agent: "Dev"})
	require.NoError(t, err)
	assert.Equal(t, 2, v2.Version)
	assert.Equal(t, SkillPending, v2.Status)
	latest, err := ss.LatestApprovedSkill(ctx, "notes")
	require.NoError(t, err)
	assert.Equal(t, v1.ID, latest.ID, "the approved version stays the live one")
}

func TestPendingSkillsAreCappedPerAgentAndPerComputer(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	for i := 0; i < MaxPendingPerAgent; i++ {
		_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf(fmt.Sprintf("a-%d", i), "d", "b"), Digest: dg(100 + i), Kind: PublisherAgent, Agent: "Dev"})
		require.NoError(t, err)
	}
	_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("a-extra", "d", "b"), Digest: dg(200), Kind: PublisherAgent, Agent: "Dev"})
	assert.ErrorIs(t, err, ErrPendingCap, "one agent cannot bury the Operator's list")
	n := MaxPendingPerAgent
	for agent := 0; n < MaxPendingPerComputer; agent++ {
		for i := 0; i < MaxPendingPerAgent && n < MaxPendingPerComputer; i++ {
			_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf(fmt.Sprintf("b%d-%d", agent, i), "d", "b"), Digest: dg(1000 + n), Kind: PublisherAgent, Agent: fmt.Sprintf("Agent %d", agent)})
			require.NoError(t, err)
			n++
		}
	}
	_, _, err = addSkill(ctx, ss, AddSkillInput{Skill: skillOf("late", "d", "b"), Digest: dg(300), Kind: PublisherAgent, Agent: "Someone else"})
	assert.ErrorIs(t, err, ErrPendingCap, "20 wait in all")
	// the Operator's own skill is not held back by the queue
	_, _, err = addSkill(ctx, ss, AddSkillInput{Skill: skillOf("operators", "d", "b"), Digest: dg(301), Kind: PublisherOperator})
	assert.NoError(t, err)
}

func TestARemovedSkillLeavesATombstoneAndNoText(t *testing.T) {
	ctx, ss, db := skillStore(t)
	row, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("gone", "Searchable words here.", "body text"), Digest: dg(11), Kind: PublisherOperator})
	require.NoError(t, err)
	require.NoError(t, ss.RemoveSkill(ctx, row.ID))
	_, err = ss.GetApprovedSkill(ctx, row.ID)
	assert.ErrorIs(t, err, ErrSkillRemoved, "a pinned agent is told it was removed")
	hits, _ := ss.SearchSkills(ctx, "searchable", 10)
	assert.Empty(t, hits)
	var n int
	require.NoError(t, db.GetContext(ctx, &n, `SELECT COUNT(*) FROM skills_fts WHERE skill_id = ?`, row.ID))
	assert.Zero(t, n)
	tomb, err := ss.GetSkill(ctx, row.ID)
	require.NoError(t, err)
	assert.Empty(t, tomb.Description)
	assert.Equal(t, "[]", tomb.FilesJSON)
	// the same bytes can be published again: a new version
	again, created, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("gone", "Searchable words here.", "body text"), Digest: dg(11), Kind: PublisherOperator})
	require.NoError(t, err)
	assert.True(t, created)
	assert.Equal(t, 2, again.Version)
}

func TestSkillSearchQuotesEveryWordAndRanksTheDescriptionFirst(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("pdf-forms", "Fill and flatten PDF forms.", "Nothing about invoices here."), Digest: dg(21), Kind: PublisherOperator})
	require.NoError(t, err)
	_, _, err = addSkill(ctx, ss, AddSkillInput{Skill: skillOf("accounting", "Keeps the books.", "Useful when you must fill in a PDF form for invoices."), Digest: dg(22), Kind: PublisherOperator})
	require.NoError(t, err)
	hits, err := ss.SearchSkills(ctx, "fill pdf", 10)
	require.NoError(t, err)
	require.Len(t, hits, 2)
	assert.Equal(t, "pdf-forms", hits[0].Name, "a match in the description outranks one in the text")
	// FTS5 syntax is not the asker's: operators, columns, NEAR, prefixes and quotes are words, not syntax
	for _, q := range []string{`pdf OR accounting`, `name:accounting`, `NEAR(pdf form)`, `acc*`, `"pdf" "`, `pdf AND NOT forms`, `)(`, ``, `   `} {
		_, err := ss.SearchSkills(ctx, q, 10)
		assert.NoError(t, err, q)
	}
	hits, _ = ss.SearchSkills(ctx, `pdf OR accounting`, 10)
	assert.Empty(t, hits, "OR is a word that is in no skill, not an operator")
	hits, _ = ss.SearchSkills(ctx, `acc*`, 10)
	require.Len(t, hits, 1, "the last word is a prefix whether or not the asker typed the star: the star is not syntax")
	assert.Equal(t, "accounting", hits[0].Name)
	hits, _ = ss.SearchSkills(ctx, `acc pdf`, 10)
	assert.Empty(t, hits, "an earlier word is whole, never a prefix")
	assert.Equal(t, `"a" "b" "c" "d" "e" "f" "g" "h"*`, skillMatch("a b c d e f g h i j"), "at most eight words, the last one a prefix")
	for i := 0; i < 30; i++ {
		_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf(fmt.Sprintf("bulk-%d", i), "common bulk words", "b"), Digest: dg(400 + i), Kind: PublisherOperator})
		require.NoError(t, err)
	}
	hits, _ = ss.SearchSkills(ctx, "common", 100)
	assert.Len(t, hits, 20, "a result cap")
}

func TestTheSkillStoreHasACapAndALog(t *testing.T) {
	ctx, ss, db := skillStore(t)
	for i := 0; i < MaxSkills; i++ {
		_, err := db.ExecContext(ctx, `INSERT INTO skills (id, name, version, digest, status, publisher_kind, created_at) VALUES (?, ?, 1, ?, 'approved', 'operator', 'now')`, fmt.Sprintf("id%d", i), fmt.Sprintf("s%d", i), dg(5000+i))
		require.NoError(t, err)
	}
	_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("one-too-many", "d", "b"), Digest: dg(9999), Kind: PublisherOperator})
	assert.ErrorIs(t, err, ErrTooManySkills)
	require.NoError(t, ss.RemoveSkill(ctx, "id1"))
	row, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("fits-now", "d", "b"), Digest: dg(9998), Kind: PublisherOperator})
	require.NoError(t, err, "a removed skill's tombstone does not count")
	require.NoError(t, ss.RemoveSkill(ctx, row.ID))
	var events []string
	require.NoError(t, db.SelectContext(ctx, &events, `SELECT event FROM skills_log ORDER BY id`))
	assert.Equal(t, []string{"remove", "publish", "remove"}, events, "publish, approve, reject and remove are logged")
}

func TestBadSkillRecordsAreRefused(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	for name, in := range map[string]AddSkillInput{
		"no skill":      {Digest: dg(1), Kind: PublisherOperator},
		"bad digest":    {Skill: skillOf("a", "d", "b"), Digest: "xyz", Kind: PublisherOperator},
		"bad kind":      {Skill: skillOf("a", "d", "b"), Digest: dg(1), Kind: "someone"},
		"agent no name": {Skill: skillOf("a", "d", "b"), Digest: dg(1), Kind: PublisherAgent},
	} {
		_, _, err := addSkill(ctx, ss, in)
		assert.ErrorIs(t, err, ErrBadSkill, name)
	}
}

// #12020 (Security's SHOULD): the digest is bound to the parsed skill: a skill whose bytes are not the ones named is refused when it is added and when it is approved, so the text indexed is the text of the digest approved.
func TestTheSkillAndItsDigestMustBeTheSameBytes(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	other := skillOf("db-review", "Checks a SQL migration.", "Look for ALTER TABLE.")
	other.Digest = dg(900)
	_, _, err := ss.AddSkill(ctx, AddSkillInput{Skill: other, Digest: dg(901), Kind: PublisherOperator})
	assert.ErrorIs(t, err, ErrSkillDigest, "added: the skill was parsed from other bytes than the digest names")
	_, _, err = ss.AddSkill(ctx, AddSkillInput{Skill: skillOf("db-review", "d", "b"), Digest: dg(902), Kind: PublisherOperator}) // no digest on the skill at all
	assert.ErrorIs(t, err, ErrSkillDigest)

	sk := skillOf("db-review", "Checks a SQL migration.", "Look for ALTER TABLE.")
	row, _, err := addSkill(ctx, ss, AddSkillInput{Skill: sk, Digest: dg(903), Kind: PublisherAgent, Agent: "Dev"})
	require.NoError(t, err)
	stranger := skillOf("db-review", "Searchable stranger words.", "Another text.")
	stranger.Digest = dg(904)
	assert.ErrorIs(t, ss.ApproveSkill(ctx, row.ID, dg(903), false, stranger), ErrSkillDigest, "approve digest A with the text of zip B")
	hits, _ := ss.SearchSkills(ctx, "stranger", 10)
	assert.Empty(t, hits, "nothing of the other text was indexed")
	require.NoError(t, ss.ApproveSkill(ctx, row.ID, dg(903), false, sk))
}

// #12020 (Security's SHOULD): an agent's skill holds only documents and data.
func TestAnAgentsSkillHoldsOnlyDocumentsAndData(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	file := func(p string) skills.File {
		return skills.File{Path: p, Size: 3, Kind: skills.KindText, SHA256: strings.Repeat("d", 64)}
	}
	_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("docs-only", "d", "b", file("references/a.md"), file("data/t.csv")), Digest: dg(910), Kind: PublisherAgent, Agent: "Dev"})
	require.NoError(t, err)
	for i, p := range []string{"tool", "helper.html", "x.py", "run"} {
		_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf(fmt.Sprintf("other-%d", i), "d", "b", file(p)), Digest: dg(920 + i), Kind: PublisherAgent, Agent: "Dev"})
		assert.ErrorIs(t, err, ErrAgentScripts, p)
	}
	// the Operator's own is not held to it
	_, _, err = addSkill(ctx, ss, AddSkillInput{Skill: skillOf("operators", "d", "b", file("tool")), Digest: dg(930), Kind: PublisherOperator})
	assert.NoError(t, err)
}

// #12021 (Security's SHOULD on slice a): what the Operator rejected or removed does not come back through an agent, whatever name it is given; the Operator can still publish it.
func TestAnAgentCannotRepublishWhatTheOperatorRejectedOrRemoved(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	in := func(name string, d int, kind string) AddSkillInput {
		return AddSkillInput{Skill: skillOf(name, "d", "b"), Digest: dg(d), Kind: kind, Agent: "Dev", Team: "alpha"}
	}
	row, _, err := addSkill(ctx, ss, in("first", 600, PublisherAgent))
	require.NoError(t, err)
	require.NoError(t, ss.RejectSkill(ctx, row.ID))
	_, _, err = addSkill(ctx, ss, in("first", 600, PublisherAgent))
	assert.ErrorIs(t, err, ErrSkillRefusedBefore, "rejected bytes: not as a new pending item")
	_, _, err = addSkill(ctx, ss, in("renamed", 600, PublisherAgent))
	assert.ErrorIs(t, err, ErrSkillRefusedBefore, "the digest is what is remembered, not the name")
	_, _, err = addSkill(ctx, ss, in("other-agent", 600, PublisherAgent))
	assert.ErrorIs(t, err, ErrSkillRefusedBefore)

	op, _, err := addSkill(ctx, ss, in("second", 601, PublisherOperator))
	require.NoError(t, err)
	require.NoError(t, ss.RemoveSkill(ctx, op.ID))
	_, _, err = addSkill(ctx, ss, in("second", 601, PublisherAgent))
	assert.ErrorIs(t, err, ErrSkillRefusedBefore, "removed bytes too")
	again, created, err := addSkill(ctx, ss, in("first", 600, PublisherOperator))
	require.NoError(t, err, "the Operator can publish what they once rejected")
	assert.True(t, created)
	assert.Equal(t, SkillApproved, again.Status)
}

// #12021 (Security's SHOULD): the pending cap is per team and agent: two agents with the same name on different teams do not share it.
func TestThePendingCapIsPerTeamAndAgent(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	for i := 0; i < MaxPendingPerAgent; i++ {
		_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf(fmt.Sprintf("alpha-%d", i), "d", "b"), Digest: dg(700 + i), Kind: PublisherAgent, Agent: "Dev", Team: "alpha"})
		require.NoError(t, err)
	}
	_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("alpha-extra", "d", "b"), Digest: dg(720), Kind: PublisherAgent, Agent: "Dev", Team: "alpha"})
	assert.ErrorIs(t, err, ErrPendingCap)
	_, _, err = addSkill(ctx, ss, AddSkillInput{Skill: skillOf("beta-first", "d", "b"), Digest: dg(721), Kind: PublisherAgent, Agent: "Dev", Team: "beta"})
	assert.NoError(t, err, "a Dev of another team has its own five")
}

// #12021 (QA's SHOULD): only pending and approved skills count toward the 500: rejected and removed ones are not in the way.
func TestOnlyPendingAndApprovedCountTowardTheCap(t *testing.T) {
	ctx, ss, db := skillStore(t)
	for i := 0; i < MaxSkills; i++ {
		status := "approved"
		if i < 3 {
			status = []string{"rejected", "removed", "rejected"}[i]
		}
		_, err := db.ExecContext(ctx, `INSERT INTO skills (id, name, version, digest, status, publisher_kind, created_at) VALUES (?, ?, 1, ?, ?, 'operator', 'now')`, fmt.Sprintf("id%d", i), fmt.Sprintf("s%d", i), dg(8000+i), status)
		require.NoError(t, err)
	}
	for i := 0; i < 3; i++ {
		_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf(fmt.Sprintf("fits-%d", i), "d", "b"), Digest: dg(9000 + i), Kind: PublisherOperator})
		require.NoError(t, err, "the three that were rejected or removed leave room for three")
	}
	_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("one-more", "d", "b"), Digest: dg(9100), Kind: PublisherOperator})
	assert.ErrorIs(t, err, ErrTooManySkills)
}

// #12021 (Security's SHOULD): the Operator's refusal is remembered in its own table: ten thousand searches that trim the access log do not make the store forget it.
func TestARefusalOutlivesTheAccessLogTrim(t *testing.T) {
	ctx, ss, db := skillStore(t)
	row, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("bad", "d", "b"), Digest: dg(950), Kind: PublisherAgent, Agent: "Dev", Team: "alpha"})
	require.NoError(t, err)
	require.NoError(t, ss.RejectSkill(ctx, row.ID))
	for i := 0; i < skillsLogRows+100; i++ { // what a flood of searches writes
		_, err := db.ExecContext(ctx, `INSERT INTO skills_log (at, event, skill_id, digest, actor_kind, actor, detail) VALUES (?, 'search', '', '', 'agent', 'Dev', 'hits=0')`, now())
		require.NoError(t, err)
	}
	require.NoError(t, ss.LogSkillAccess(ctx, "search", "", "", PublisherAgent, "Dev", "hits=0")) // the trim runs
	var rejects int
	require.NoError(t, db.GetContext(ctx, &rejects, `SELECT COUNT(*) FROM skills_log WHERE event = 'reject'`))
	require.Equal(t, 1, rejects, "the decision stays in the log: only the agents' search, list and get rows are trimmed (#12129)")
	_, err = db.ExecContext(ctx, `DELETE FROM skills_log WHERE event = 'reject'`) // and the refusal does not depend on that row either: it has its own table
	require.NoError(t, err)
	_, _, err = addSkill(ctx, ss, AddSkillInput{Skill: skillOf("bad", "d", "b"), Digest: dg(950), Kind: PublisherAgent, Agent: "Dev", Team: "alpha"})
	assert.ErrorIs(t, err, ErrSkillRefusedBefore, "the bytes are still refused")
}

// Coral's example skills (#12463) are approved at once like an Operator's, hold only Markdown like an agent's, and are never removed.
func TestACoralExampleIsApprovedAtOnceHoldsNoScriptsAndCannotBeRemoved(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	row, created, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("working-in-a-coral-team", "How to work in a team.", "Read the board."), Digest: dg(7), Kind: PublisherCoral})
	require.NoError(t, err)
	require.True(t, created)
	assert.Equal(t, SkillApproved, row.Status)
	assert.Equal(t, PublisherCoral, row.PublisherKind)
	hits, err := ss.SearchSkills(ctx, "team", 10)
	require.NoError(t, err)
	assert.Len(t, hits, 1, "it is indexed")

	_, _, err = addSkill(ctx, ss, AddSkillInput{Skill: skillOf("scripted-example", "Has a script.", "Run it.", script), Digest: dg(8), Kind: PublisherCoral})
	assert.ErrorIs(t, err, ErrAgentScripts, "an example holds no script")

	assert.ErrorIs(t, ss.RemoveSkill(ctx, row.ID), ErrStarterSkill)
	got, err := ss.GetApprovedSkill(ctx, row.ID)
	require.NoError(t, err)
	assert.Equal(t, SkillApproved, got.Status)
	hits, err = ss.SearchSkills(ctx, "team", 10)
	require.NoError(t, err)
	assert.Len(t, hits, 1, "still found")
}

// Replacing a pin is one transaction (QA's SHOULD on #12676): when the new attach fails, the old pin is still there, never none.
func TestReplacingAnAttachedSkillIsOneTransactionAndAFailureKeepsTheOldPin(t *testing.T) {
	ctx, ss, db := skillStore(t)
	old := SkillRow{ID: strings.Repeat("1", 32), Name: "release-notes", Version: 1, Digest: strings.Repeat("a", 64)}
	require.NoError(t, ss.AttachSkills(ctx, "sid-a", []SkillRow{old}))

	bad := SkillRow{ID: strings.Repeat("2", 32), Name: "release-notes", Version: 2, Digest: strings.Repeat("b", 64)}
	_, err := db.ExecContext(ctx, `CREATE TRIGGER refuse_new_pin BEFORE INSERT ON skills_attached WHEN NEW.skill_id = '`+bad.ID+`' BEGIN SELECT RAISE(ABORT, 'refused'); END`)
	require.NoError(t, err)
	require.Error(t, ss.ReplaceAttachedSkill(ctx, "sid-a", bad), "the attach fails")
	have, err := ss.AttachedSkills(ctx, "sid-a")
	require.NoError(t, err)
	require.Len(t, have, 1, "the old pin is still there")
	assert.Equal(t, old.ID, have[0].SkillID)

	_, err = db.ExecContext(ctx, `DROP TRIGGER refuse_new_pin`)
	require.NoError(t, err)
	require.NoError(t, ss.ReplaceAttachedSkill(ctx, "sid-a", bad))
	have, _ = ss.AttachedSkills(ctx, "sid-a")
	require.Len(t, have, 1, "the new version replaces the old one")
	assert.Equal(t, bad.ID, have[0].SkillID)
}

// #12781: the last word of a search matches as a prefix, so a person typing "cr" finds "create-...". Operators and quotes in the words stay words.
func TestSkillSearchMatchesThePrefixOfTheLastWord(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	_, _, err := addSkill(ctx, ss, AddSkillInput{Skill: skillOf("creating-reports", "Builds a quarterly report.", "Gather the figures."), Digest: dg(21), Kind: PublisherOperator})
	require.NoError(t, err)
	_, _, err = addSkill(ctx, ss, AddSkillInput{Skill: skillOf("deploy-helper", "Ships a release.", "Run the deploy."), Digest: dg(22), Kind: PublisherOperator})
	require.NoError(t, err)
	names := func(q string) []string {
		hits, err := ss.SearchSkills(ctx, q, 10)
		require.NoError(t, err, q)
		var out []string
		for _, h := range hits {
			out = append(out, h.Name)
		}
		return out
	}
	assert.Equal(t, []string{"creating-reports"}, names("cr"))
	assert.Equal(t, []string{"creating-reports"}, names("creat"))
	assert.Equal(t, []string{"creating-reports"}, names("quarterly rep"), "earlier words stay whole, the last is a prefix")
	assert.Empty(t, names("quar rep"), "an earlier word is not a prefix")
	assert.Equal(t, []string{"deploy-helper"}, names("DEP"))
	assert.Empty(t, names("zzz"))
	for _, q := range []string{`cr"`, `"cr`, "cr*", "cr OR deploy", "NEAR(cr deploy)", "name:cr", "-cr", `"" *`, "(", "^cr"} {
		_, err := ss.SearchSkills(ctx, q, 10)
		assert.NoError(t, err, "no FTS syntax from the words: %q", q)
	}
	assert.Equal(t, `"cr"*`, skillMatch(`cr"`))
	assert.Equal(t, `"cr" "deploy"*`, skillMatch("cr deploy"))
	assert.Equal(t, "", skillMatch(`"*()`))
}

// Which teams use a skill (#15383): the live agents that have it attached or loaded, by their team, once each; no team, or a session that is gone, adds none.
func TestSkillTeamsAreTheTeamsOfTheLiveAgentsUsingEachSkill(t *testing.T) {
	ctx, ss, _ := skillStore(t)
	team := func(n string) *string { return &n }
	for _, ls := range []*LiveSession{
		{SessionID: "11111111-1111-4111-8111-111111111111", AgentName: "A1", AgentType: "claude", WorkingDir: "/x", BoardName: team("beta")},
		{SessionID: "22222222-2222-4222-8222-222222222222", AgentName: "A2", AgentType: "claude", WorkingDir: "/x", BoardName: team("alpha")},
		{SessionID: "33333333-3333-4333-8333-333333333333", AgentName: "A3", AgentType: "claude", WorkingDir: "/x", BoardName: team("alpha")},
		{SessionID: "44444444-4444-4444-8444-444444444444", AgentName: "A4", AgentType: "claude", WorkingDir: "/x"},
	} {
		require.NoError(t, ss.RegisterLiveSession(ctx, ls))
	}
	rn := SkillRow{ID: strings.Repeat("1", 32), Name: "release-notes", Version: 1, Digest: strings.Repeat("a", 64)}
	require.NoError(t, ss.AttachSkills(ctx, "11111111-1111-4111-8111-111111111111", []SkillRow{rn}))
	require.NoError(t, ss.AttachSkills(ctx, "22222222-2222-4222-8222-222222222222", []SkillRow{rn}))
	require.NoError(t, ss.RecordSkillLoad(ctx, "33333333-3333-4333-8333-333333333333", rn))
	require.NoError(t, ss.RecordSkillLoad(ctx, "22222222-2222-4222-8222-222222222222", rn), "attached and loaded by one team: once")
	require.NoError(t, ss.RecordSkillLoad(ctx, "44444444-4444-4444-8444-444444444444", rn), "an agent on no team adds none")
	require.NoError(t, ss.RecordSkillLoad(ctx, "99999999-9999-4999-8999-999999999999", rn), "a session that is gone adds none")
	other := SkillRow{ID: strings.Repeat("2", 32), Name: "unused", Version: 1, Digest: strings.Repeat("b", 64)}
	require.NoError(t, ss.RecordSkillLoad(ctx, "44444444-4444-4444-8444-444444444444", other))

	got, err := ss.SkillTeams(ctx)
	require.NoError(t, err)
	assert.Equal(t, map[string][]string{"release-notes": {"alpha", "beta"}}, got)
}
