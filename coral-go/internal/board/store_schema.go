// The board database's schema and its migrations (moved out of store.go, #4998; no behaviour change).

package board

import (
	"context"
	"log"
	"log/slog"
	"time"
)

func (s *Store) ensureSchema(ctx context.Context) error {
	if err := s.createBoardCoreTables(ctx); err != nil {
		return err
	}
	if err := s.createBoardTaskTables(ctx); err != nil {
		return err
	}
	if err := s.createBoardTaskDependencies(ctx); err != nil {
		return err
	}
	s.migrateBoardColumns(ctx)
	s.backfillBoardSubscriberIDs(ctx)
	s.createBoardLookupIndexes(ctx)
	if err := s.ensureMessageCounts(ctx); err != nil {
		return err
	}

	// Migrate CHECK constraint to include 'blocked' status for existing databases.
	// SQLite doesn't support ALTER CONSTRAINT, so we recreate the table.
	if err := s.migrateTasksCheckConstraint(ctx); err != nil {
		return err
	}

	if err := s.ensureWaitsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureBoardSettingsSchema(ctx); err != nil {
		return err
	}
	if err := s.migrateHealthDefaultOff(ctx); err != nil {
		return err
	}
	if err := s.migrateHealthDefaultOn(ctx); err != nil {
		return err
	}
	if err := s.ensureHubOperatorActionsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureHubPeopleSchema(ctx); err != nil { // who sent what (#25340)
		return err
	}
	if err := s.ensureRecordActorsSchema(ctx); err != nil { // who made each task edit, verdict and file decision (#25364)
		return err
	}
	if err := s.ensureTaskStepsSchema(ctx); err != nil { // each task's steps: created, assigned, claimed, reviewed, finished (#25366)
		return err
	}
	if err := s.ensureMemberGrantSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureOperatorActionsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureSwitchLogSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureTeamLinksSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureHealthSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureHealthChecksSchema(ctx); err != nil {
		return err
	}

	if err := s.initMergeQueues(ctx); err != nil {
		return err
	}
	if err := s.initMergeBatches(ctx); err != nil {
		return err
	}
	if err := s.initSpendQueues(ctx); err != nil {
		return err
	}
	if err := s.initGlossary(ctx); err != nil {
		return err
	}
	if err := s.initIntakes(ctx); err != nil {
		return err
	}
	if err := s.initTaskWorkflows(ctx); err != nil {
		return err
	}
	if err := s.ensureBoardsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureCrossTeamIDSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureGoalsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensurePoolsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureGoalImagesSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureFieldUploadsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureFieldImagesSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureGoalRequestsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureProposalsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureOperatorDecisionsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureAsksSchema(ctx); err != nil {
		return err
	}
	// Buttons of questions the Operator already answered, or that went stale, are resolved once at start; a failure only leaves them to be resolved when their asker next asks (#12610).
	if err := s.ResolveAskButtons(ctx, time.Now()); err != nil {
		slog.Warn("board: could not resolve the buttons of answered questions", "err", err)
	}
	if err := s.ensureOrchSchema(ctx); err != nil { // the grant to a board's orchestrator and the log of agents' launches, wakes and sleeps (#11432)
		return err
	}
	if err := s.ensureOperatorTouchSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureArtifactTagsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureArtifactReviewsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureArtifactReviewSentSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureArtifactSavedSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureArtifactQuestionsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureArtifactDecidedQuestionsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureArtifactNotesSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureArtifactKindsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureWorkersSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureArtifactChainsSchema(ctx); err != nil {
		return err
	}
	if err := s.ensureTaskVersions(ctx); err != nil {
		return err
	}
	// The mention index and its backfill (#4465). A failure here only means ReadMessages reads as it did.
	if err := s.ensureMentionIndexSchema(ctx); err != nil {
		log.Printf("[board] mention index: %v", err)
	}
	if err := s.ensureTaskChangeSeqSchema(ctx); err != nil { // after every table it watches; the board status read keeps a board's tasks until it moves (#25662)
		return err
	}
	return nil
}
