package routes

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/fsreplace"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/mediatype"
)

const maxAgentArtifactSize = 64 << 20

type agentArtifactMeta struct {
	Name      string `json:"name"`
	MediaType string `json:"media_type"`
	Size      int64  `json:"size"`
	Digest    string `json:"digest"`
}

// agentUploadRecord is a per-session record of an upload, so an agent's
// Artifacts tab lists what it uploaded before (or without) attaching it to a
// task result.
type agentUploadRecord struct {
	agentArtifactMeta
	CreatedAt string `json:"created_at"`
	// UploadedBy is who put it there when it was not the agent: "owner" for an image pasted or attached in the dashboard (#5284). Absent on an agent's own upload.
	UploadedBy string `json:"uploaded_by,omitempty"`
	// Source is "paste" for such an image. It follows the uploads retention, the switch that keeps it from Coral Hub viewers, and is not an upload of the agent (a task result cannot name it).
	Source string `json:"source,omitempty"`
	// Board, Uploader and Role say who made it, as they were at the upload (#5575): the board's id, the agent's name and its role there. Absent on a record made before they were kept
	// (the Operator's Artifacts tab then says "unknown") and on a received file, which no agent here uploaded.
	Board    string `json:"board,omitempty"`
	Uploader string `json:"uploader,omitempty"`
	Role     string `json:"role,omitempty"`
	// Folder is the working folder of an agent on no team, at the upload (#18131): with Uploader it is the owner that survives a restart, which gives the agent a new session id. Absent on a team agent.
	Folder string `json:"folder,omitempty"`
	// OwnerKind and OwnerID say who owns this record (#5577): "operator" (the machine owner) or "hub_user" and its id. Recorded at the upload from authentication (an agent's team's owner;
	// the operator for a dashboard paste). Absent on a record made before they were kept: the machine owner's.
	OwnerKind string `json:"owner_kind,omitempty"`
	OwnerID   string `json:"owner_id,omitempty"`
	// HubUser is the Coral Hub account (hub-user-<8 hex>, never a name or an email) that sent an image through Coral Hub (#6088); UploadedBy stays "owner". Absent on an image from this computer's own dashboard.
	HubUser string `json:"hub_user,omitempty"`
	// SeriesID, Version and Previous say that this upload is a version of an artifact series (#6357): the series' id (32 hex), this version's number and the digest of the one before it. They are
	// here and never in the sidecar, which every upload of the same bytes shares; this record is the authority for what is in a series.
	SeriesID string `json:"series_id,omitempty"`
	Version  int    `json:"version,omitempty"`
	Previous string `json:"previous,omitempty"`
	// TaskID is the task of the uploader's board this upload is linked to (#7739): the agent's one task in progress at the upload, or the one it named. Absent on a person's upload and on one made
	// with no task. It is checked against the board when the list is made (a task that is not on the team's board is not shown).
	TaskID int64 `json:"task_id,omitempty"`
	// DocID is the document this upload is (#14551, Dropbox stage 1): 32 random hex, never a digest, made at the first upload and kept by every re-upload of the same bytes by the same
	// session. A version's document id is its series id. Two uploads of the same bytes are two documents, though they share one object.
	DocID string `json:"doc_id,omitempty"`
	// PromotedBy is "operator" on a version that was an edit made in Dropbox and that the Operator chose to use (Dropbox stage 5a, #14714): the
	// explicit exception to the series' own-uploader rule is this one decision, recorded, never a loosening of the rule.
	// "auto_sync" when the Operator's auto-sync switch promoted it (#14714): UploadedBy is then "dropbox", never the owner.
	PromotedBy string `json:"promoted_by,omitempty"`
	// GoalID is the goal of the team's board a file the Operator added for it belongs to (#15317). It is the uploader's claim at the time, checked against the board's goals when the list is made.
	GoalID int64 `json:"goal_id,omitempty"`
	// ReceivedFrom is the board of the linked team a file came from, when this record is the team adopting a received file to send it for review (#21811). Absent on every upload.
	ReceivedFrom string `json:"received_from,omitempty"`
}

// sourcePaste marks an upload record made from an image pasted or attached in the dashboard.
const sourcePaste = "paste"

// RegisterAgentArtifacts adds Coral-managed, durable artifact storage. Uploads
// are authenticated through the calling agent session; downloads use the
// opaque digest ID so task hand-offs remain reachable by other agents/users.
func (h *SessionsHandler) RegisterAgentArtifacts(r chi.Router) {
	// The store's size is measured now, before any upload (#3553), and capped by the setting.
	st := storeFor(h.cfg.CoralDir())
	st.mu.Lock()
	st.maxBytes = h.artifactStoreMaxBytes
	st.receivedMaxBytes = h.receivedArtifactsMaxBytes
	st.owner = h
	st.mu.Unlock()
	docIDMigrationStart(h.cfg.CoralDir()) // in the background: startup never waits for it (#14551)
	r.Post("/api/agent/artifacts", h.uploadAgentArtifact)
	r.With(RefuseSignInLink).Post("/api/agent/artifacts/{id}/review", h.reviewAgentArtifact) // #20401: send the newest version for review without new bytes
	r.Get("/api/artifacts", h.listAllArtifacts)                                              // the machine-wide list, the owner's (#5575)
	r.Get("/api/artifacts/resolve", h.resolveArtifactRefs)                                   // #9841: which artifact a shortened link in an old message means
	r.Get("/api/artifacts/series/{series_id}", h.seriesRedirect)                             // #6357: the newest version the caller can read (a redirect to its digest)
	r.Get("/api/artifacts/series/{series_id}/versions", h.seriesVersions)                    // #6357
	r.Delete("/api/artifacts/series/{series_id}", h.deleteSeries)                            // #6357: the Operator's, every version
	r.Get("/api/artifacts/{id}", h.getAgentArtifact)
	r.Get("/api/artifacts/{id}/thumbnail", h.artifactThumbnail)
	// Task #23285: the words of a Word document, for the preview; the owner's, on this computer (never through the Hub, never an agent).
	r.Get("/api/artifacts/{id}/docx-text", h.artifactDocxText)
	r.Get("/api/artifacts/{id}/reveal", h.artifactReveal)
	r.With(RefuseSignInLink).Post("/api/artifacts/{id}/reveal", h.artifactReveal)
	r.Get("/api/artifacts/{id}/meta", h.getAgentArtifactMeta) // metadata only: do you have it (#5465)
	r.Get("/api/artifacts/{id}/versions", h.artifactVersions) // #6357: the list of its series, found from any version
	r.Get("/api/artifacts/{id}/readers", h.artifactReaders)   // who can read it, for its owner (#5577)
	r.Delete("/api/artifacts/{id}", h.deleteAgentArtifact)
	r.Delete("/api/shared-images/{id}", h.deleteSharedImage)                         // #5284: one session's shared copy of a pasted image
	r.Post("/api/artifacts/received/unlisted/delete", h.deleteUnlistedReceivedRoute) // #4441
	r.Get("/api/system/artifact-store/kept", h.keptListRoute)                        // #3554
	r.Post("/api/artifacts/prune", h.pruneArtifactsRoute)
	r.Post("/api/artifacts/retention/ack", h.retentionAckRoute)     // #3554
	r.Put("/api/artifacts/{id}/keep", h.keepArtifactRoute)          // #3554
	r.Get("/api/artifacts/{id}/trust-preview", h.trustPreviewRoute) // #14730: the owner's trust of one HTML version, to run its scripts in the viewer
	r.Put("/api/artifacts/{id}/trust-preview", h.trustPreviewRoute)
	r.Delete("/api/artifacts/{id}/trust-preview", h.trustPreviewRoute)
	r.Delete("/api/artifacts/{id}/keep", h.keepArtifactRoute)    // #3554
	r.Get("/api/artifacts/{id}/private", h.artifactPrivateRoute) // #11457: the manager's private mark: a guide never reads a private artifact
	r.Put("/api/artifacts/{id}/private", h.artifactPrivateRoute)
	r.Put("/api/artifacts/{id}/star", h.starArtifactRoute)      // #9819
	r.Delete("/api/artifacts/{id}/star", h.starArtifactRoute)   // #9819
	r.Post("/api/artifacts/{id}/opened", h.openedArtifactRoute) // #13910: the Operator opened this version
	r.Get("/api/system/artifact-store", h.getArtifactStore)
}

func (h *SessionsHandler) uploadAgentArtifact(w http.ResponseWriter, r *http.Request) {
	sid := r.URL.Query().Get("session_id")
	if _, ok := h.agentFromRequest(w, r, &sid, false); !ok {
		return
	}
	name := strings.TrimSpace(r.Header.Get("X-Artifact-Name"))
	if name == "" || !board.ValidLabel(name, 160) { // plain text: the name goes into cross-team messages typed into agents' terminals (#4901)
		errBadRequest(w, "X-Artifact-Name must be 1–160 characters of plain text, with no control or formatting characters")
		return
	}
	// The name is shown to other people (the artifact list, cross-team messages); the file's contents are the person's to share (#232 warns of
	// them on the client and does not refuse).
	if hasSignInLink(name) {
		writeError(w, http.StatusBadRequest, "sign_in_link", signInLinkRefusal)
		return
	}
	if !board.ValidLabel(strings.TrimSpace(r.Header.Get("X-Artifact-Media-Type")), 127) {
		errBadRequest(w, "X-Artifact-Media-Type must be at most 127 characters of plain text, with no control or formatting characters")
		return
	}
	mediaType := mediatype.Resolve(r.Header.Get("X-Artifact-Media-Type"), name)
	if mediaType == "" {
		mediaType = mediatype.Generic
	}
	taskID, refused, linkNote := h.artifactTaskLink(r.Context(), r) // before a byte is read: a task that cannot be named stores nothing (#7739)
	if refused != "" {
		errNotFound(w, refused)
		return
	}
	if refuseIfDiskLow(w) {
		return
	}
	coralDir := h.cfg.CoralDir()
	st := storeFor(coralDir)
	// The hourly cap is per agent session (its verified token); token-less uploads, possible
	// only in default mode, share one bucket rather than having none (#3553).
	key := sharedUploadBucket
	if owner, ok := VerifiedSession(r.Context()); ok && owner.SessionID != "" {
		key = "session:" + owner.SessionID
	}
	if ok, retry := st.admitUpload(key); !ok {
		artifactHourlyLimited(w, retry,
			fmt.Sprintf("this agent's upload limit for the hour is used up (%d uploads or %d MiB); try again in %s", uploadWindowCount, uploadWindowBytes>>20, retry.Round(time.Minute)))
		return
	}

	// Streamed into a temp file next to the objects while hashing (no io.ReadAll, #3553).
	dir := filepath.Join(coralDir, "artifacts", "objects")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		errInternalServer(w, "could not store the artifact")
		return
	}
	tmp, err := os.CreateTemp(dir, artifactUploadTempP+"*")
	if err != nil {
		errInternalServer(w, "could not store the artifact")
		return
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath) // a no-op once it has been renamed into the store
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, hash), http.MaxBytesReader(w, r.Body, maxAgentArtifactSize+1))
	closeErr := tmp.Close()
	withinWindow := st.chargeUpload(key, n) // what was read counts, stored or refused
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) || n > maxAgentArtifactSize {
		artifactRefusal(w, http.StatusRequestEntityTooLarge, "artifact_too_large", "", "artifact exceeds 64 MiB")
		return
	}
	if err != nil || closeErr != nil {
		errBadRequest(w, "the upload was cut short")
		return
	}
	if !withinWindow {
		artifactHourlyLimited(w, 0, // the byte window's reset time isn't tracked here; no Retry-After.
			fmt.Sprintf("this agent's upload limit for the hour is used up (%d MiB); try again later", uploadWindowBytes>>20))
		return
	}
	hexID, size := hex.EncodeToString(hash.Sum(nil)), n

	// An image is recognised by its bytes, whatever its declared type, and stored without its
	// metadata, or refused when its format can't be stripped (finding 5). Its id is then the
	// hash of the stored bytes.
	stripped := false
	sniffedImage := false
	if head, herr := readHead(tmpPath, 16); herr == nil && sniffImageFamily(head) != "" {
		sniffedImage = true
		data, rerr := os.ReadFile(tmpPath)
		if rerr != nil {
			errInternalServer(w, "could not store the artifact")
			return
		}
		clean, changed, cerr := cleanUploadedImage(data)
		if cerr != nil {
			artifactRefusal(w, http.StatusBadRequest, "image_metadata", "", cerr.Error())
			return
		}
		if changed {
			if werr := os.WriteFile(tmpPath, clean, 0o600); werr != nil {
				errInternalServer(w, "could not store the artifact")
				return
			}
			sum := sha256.Sum256(clean)
			hexID, size, stripped = hex.EncodeToString(sum[:]), int64(len(clean)), true
		}
	}

	// "for review" puts the file in the Operator's Needs you, which can only show what the dashboard shows inline: a patch, a log or a binary stored as octet-stream is refused with the tag, before it is stored (#11553).
	if hasTag(board.CleanArtifactTags(r.URL.Query()["tag"]), tagForReview) && !sniffedImage && !mediatype.Viewable(mediaType, name) {
		writeError(w, http.StatusBadRequest, "not_viewable", notViewableForReview(name, mediaType))
		return
	}

	// The note of this version (#17119): one cleaned line, cut at 140; empty is no note, a link that signs someone in is refused as in a name.
	var uploadNote string
	if raw := r.URL.Query().Get("note"); strings.TrimSpace(raw) != "" {
		if hasSignInLink(raw) {
			writeError(w, http.StatusBadRequest, "sign_in_link", signInLinkRefusal)
			return
		}
		uploadNote, _ = board.CleanArtifactNote(raw)
	}

	// A file for review says what the Operator is to decide (#11555): one cleaned line, cut at 140, refused when there is none; a link that signs someone in is refused as in a name.
	var reviewQuestion string
	if hasTag(board.CleanArtifactTags(r.URL.Query()["tag"]), tagForReview) {
		raw := r.URL.Query().Get("question")
		if hasSignInLink(raw) {
			writeError(w, http.StatusBadRequest, "sign_in_link", signInLinkRefusal)
			return
		}
		q, ok := board.CleanReviewQuestion(raw)
		if !ok {
			writeError(w, http.StatusBadRequest, "question_required", questionRequiredText)
			return
		}
		reviewQuestion = q
	}

	// The board a file for review is kept under (#13527): the uploader's team, or the reserved key for an agent on none. It is told from the CHECKED lookup, so a store that cannot answer is a 500 and never a "no team"
	// that files the review under the wrong key (Security's INFO on #13524).
	uploadForReview := hasTag(board.CleanArtifactTags(r.URL.Query()["tag"]), tagForReview)
	reviewBoard := ""
	if uploadForReview {
		team, terr := uploaderTeamChecked(sid)
		if terr != nil {
			slog.Warn("[artifacts] the team of an upload for review could not be checked", "error", terr)
			errInternalServer(w, "could not check the agent's team")
			return
		}
		if reviewBoard = team; reviewBoard == "" {
			reviewBoard = noTeamBoardID
		}
	}
	boardOfUpload := func() string { // what the upload's tags, question and kind are kept under
		if reviewBoard != "" {
			return reviewBoard
		}
		b, _, _ := uploaderOf(sid)
		return b
	}
	// The kind of a file for review (#12144): checked against the task rows and the roster before a byte is stored; no --kind is a plain file.
	kind, kindRefused := h.uploadKindFor(r.Context(), r, taskID, hasTag(board.CleanArtifactTags(r.URL.Query()["tag"]), tagForReview))
	if kindRefused != "" {
		writeError(w, http.StatusBadRequest, "kind_refused", kindRefused)
		return
	}

	// The goal the file is tied to (task #22824): --goal N, else the one active goal the agent drives when no task of its own carries one. Nothing is refused for lacking a goal.
	uploadGoalID, goalRefused := h.uploadGoalFor(r.Context(), r, taskID)
	if goalRefused != "" {
		writeError(w, http.StatusBadRequest, "goal_refused", goalRefused)
		return
	}

	// A new version of an artifact (#6357): worked out under the series lock, which is held until the object, its record and the index are written (the series lock first, the digest's after).
	var plan *seriesPlan
	var stamp *seriesStamp
	ref := strings.TrimSpace(r.Header.Get(seriesHeader))
	var chainRoot int64     // the root of this upload's task chain, when it is for review (#12144)
	var chainJoined []int64 // the task the joined file was remembered under, so it follows the file to its new version
	legacyJoin := false     // the join was by a file remembered before names were (#15159): it joins only with this name
	autoChain := false      // the version was joined by the server, not asked for: anything that stops the join starts a new series instead of refusing the upload
	chainBoard, chainUploader, _ := uploaderOf(sid)
	if forReviewUpload := hasTag(board.CleanArtifactTags(r.URL.Query()["tag"]), tagForReview); forReviewUpload && taskID > 0 && h.bs != nil && chainBoard != "" {
		chainRoot = taskID // a file is remembered under the task that made it (#13908), not under the chain's root: two follow-ups of one parent are different deliverables
		if ref == "" {     // one file per line of tasks: the nearest file of this task's line (itself, its parent, ...) that is still open for review gets this one as its next version, with no --new-version-of from the agent
			// One open file per NAME per task line (#15159): the file of this name first; a file remembered before names were (no named entry) is the line's newest, and joins only when it has this name (checked below).
			near := h.bs.ChainNamedFilesNear(r.Context(), chainBoard, taskID, name)
			if len(near) == 0 {
				near, legacyJoin = h.bs.ChainFilesNear(r.Context(), chainBoard, taskID), true
			}
			for _, e := range near {
				if h.chainFileOpen(r.Context(), chainBoard, e.Hex) {
					// A plain upload joins the nearest open file of its line only when the SAME uploader made its newest version (QA and Security, #13908): another agent's follow-up, or a version the Operator made, is not
					// joined, and the upload starts a series of its own (an agent that means another's series says so with --new-version-of). The uploader is the server's own record of the version, never a flag.
					if chainFileIsTheUploaders(coralDir, chainBoard, e.Hex, chainUploader) {
						ref, autoChain = "coral://artifacts/"+e.Hex, true
						chainJoined = append(chainJoined, e.Task)
					}
					break
				}
			}
		}
	}
	if forReviewUpload := hasTag(board.CleanArtifactTags(r.URL.Query()["tag"]), tagForReview); forReviewUpload && ref == "" && h.bs != nil && chainBoard != "" {
		// A revision of a file the Operator asked changes on (#15115): with no task to join it by (an agent with none, two, or only finished tasks), it is still the file's next version, by the same uploader and the
		// same name, never a new 'version 1' that leaves the thread behind. Only a file waiting on its uploader counts; one that was decided or replaced is done.
		if hex := h.changesRequestedFileNamed(r.Context(), coralDir, chainBoard, chainUploader, name); hex != "" {
			ref, autoChain = "coral://artifacts/"+hex, true
		}
	}
	if ref != "" {
		callerBoard, _, _ := uploaderOf(sid)
		var perr error
		plan, perr = planNewVersion(coralDir, ref, callerBoard, hexID, sid)
		if plan != nil {
			plan.caller = chainUploader
			// A new version keeps its file's name (#14145): a different name is a different file unless the agent says it is a rename. Only an upload that NAMED its file is checked: the server's own join of a task chain
			// is one file per chain, not per file name (#12144), and never refuses on a name.
			if cur := plan.currentName(); autoChain && legacyJoin && plan.same == nil && cur != "" && cur != name && r.Header.Get("X-Artifact-Rename") != "1" {
				plan.unlock() // the server's own join is for the file of the SAME name (#15159, walk 5: index.html became README's 'version 1 of 8'); a renamed file joins only with --new-version-of
				plan, perr, chainJoined = nil, nil, nil
			} else if cur != "" && !autoChain && plan.same == nil && cur != name && r.Header.Get("X-Artifact-Rename") != "1" {
				plan.unlock()
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": nameDiffersSentence(plan.id, cur, name), "code": "name_differs", "file_id": plan.id, "current_name": cur})
				return
			}
		}
		switch {
		case plan == nil && perr == nil: // the join was dropped above: a new series
		case perr != nil && autoChain:
			plan = nil // the chain's file cannot take it (another team's, an older bytes match, ...): a new series, never a refused upload
		case perr != nil:
			h.answerSeriesRefusal(w, coralDir, hexID, perr)
			return
		case h.bs != nil: // the kind belongs to the series (#12144): a version carries the series' kind or none, never a new one
			seriesKind := ""
			if kinds, kerr := h.bs.ArtifactKindsOf(r.Context(), callerBoard); kerr == nil {
				for _, m := range plan.rows {
					if k := kinds[m.Digest]; m.Board == callerBoard && k != "" {
						seriesKind = k
						break
					}
				}
			}
			k2, refusedKind := seriesKindFor(seriesKind, kind)
			switch {
			case refusedKind == "":
				kind = k2
			case autoChain:
				plan.unlock()
				plan = nil // the chain's file is another kind: this one is its own series
			default:
				plan.unlock()
				writeError(w, http.StatusBadRequest, "kind_refused", refusedKind)
				return
			}
		}
		if plan != nil && autoChain && plan.same == nil { // the server joined this upload to the chain's file (#13792, the Operator: refuse right away, same behaviour regardless): when that file is no longer the newest of its series (a person or another agent saved after it) the upload is REFUSED, before the object, its record, its for-review tag, its task link or any Needs you row is written, so nothing is left half done. Only a stale base refuses: the other reasons a join stops (another team's file, an older version's bytes, another kind) still start a new series.
			if sb, stale := plan.staleBase(); stale {
				sb.chain = true
				staleBaseRefusal(w, plan, sb)
				plan.unlock()
				return
			}
		}
		if plan != nil {
			defer plan.unlock()
			if plan.same != nil { // the bytes are the newest version: nothing is added, and that version is the answer (exit 0)
				h.answerExistingVersion(w, coralDir, plan, *plan.same)
				return
			}
			stamp = &plan.stamp
			if sb, stale := plan.staleBase(); stale { // the base the upload names must be the newest, whoever made the newer version (#13792); nothing is stored, and the series lock is let go by the defer
				staleBaseRefusal(w, plan, sb)
				return
			}
		}
	}
	keptFrom := 0                          // the version whose task this upload kept (#24932): said in the reply
	if plan != nil && len(plan.rows) > 0 { // a new version keeps its file's task link, and so its Goal link (#15156, walk 5 L16; #24932): an upload that names no task is still the same deliverable, even when its agent has another task in progress now
		newest := plan.rows[0]
		for _, m := range plan.rows {
			if m.N > newest.N {
				newest = m
			}
		}
		if rec, ok := readUploadRecord(coralDir, newest.Session, newest.Digest); ok {
			namedTask := strings.TrimSpace(r.Header.Get(taskHeader)) != "" // --task N or --no-task always wins
			switch {
			case taskID == 0 && rec.TaskID > 0:
				taskID, keptFrom = rec.TaskID, newest.N
			case !namedTask && rec.TaskID > 0 && rec.TaskID != taskID && taskID != taskLinkNone:
				if h.taskStillMine(r.Context(), rec.TaskID) { // the earlier version's task, whatever its state (pending, in progress, sent back, in review), while it is still the uploader's
					taskID, keptFrom = rec.TaskID, newest.N
					if g, gref := h.uploadGoalFor(r.Context(), r, taskID); gref == "" {
						uploadGoalID = g
					}
				} else {
					linkNote = "the earlier version's task #" + strconv.FormatInt(rec.TaskID, 10) + " is no longer yours, so this version is linked by the usual rule (your task in progress, or none)"
				}
			case !namedTask && rec.TaskID > 0 && rec.TaskID == taskID:
				keptFrom = newest.N
			}
			if uploadGoalID == 0 && rec.GoalID > 0 && taskID != taskLinkNone && strings.TrimSpace(r.URL.Query().Get("goal")) == "" {
				uploadGoalID = rec.GoalID // the goal of the earlier version, when nothing names another
			}
		}
	}
	meta, fresh, err := storeArtifactFileAs(coralDir, sid, name, mediaType, tmpPath, hexID, size, stamp, taskID, func(ur *agentUploadRecord) {
		if uploadGoalID > 0 {
			ur.GoalID = uploadGoalID
		}
	})
	if errors.Is(err, errStoreFull) {
		b, _, max := st.size()
		artifactRefusal(w, http.StatusRequestEntityTooLarge, "artifact_quota", "store",
			fmt.Sprintf("the artifact store is full (%s of %s): ask the Operator to delete old artifacts or raise the limit (Settings > Storage and backup; artifact_store_max_bytes, 0 for none)", humanBytes(b), humanBytes(max)))
		return
	}
	if err != nil {
		errInternalServer(w, "could not store the artifact")
		return
	}
	// Metadata and series membership may be committed after the upload record.
	// A scan in between must become stale again when this handler finishes.
	if h.bs != nil {
		b, _, _ := uploaderOf(sid)
		defer h.bs.NoteArtifactsChanged(b)
	}
	_ = fresh
	// a task's artifact count is kept for a few seconds: an upload just changed it (#12855)
	noteArtifactsChanged()
	if h.boardHandler != nil {
		h.boardHandler.forgetTaskCounts() // the board's kept lists are one upload short now (#12755)
	}
	h.noteOffBooksUpload(r.Context(), taskID, hexID) // an agent with no task in progress: a line of the orchestrator's check (#7793)
	// The kind is written only for a file that is NEW on this team's list (#12144, Security's MUST): the same bytes another agent already put there keep what they are, so an agent cannot quiet someone
	// else's plain file for review by uploading the identical bytes with --kind. The asked kind is then ignored, and the reply says so.
	kindIgnored := false
	if kind != "" && h.bs != nil {
		if teamBoard := boardOfUpload(); teamBoard != "" {
			onList := false
			if pre, perr := h.bs.ArtifactTags(r.Context(), teamBoard); perr != nil || len(pre[hexID]) > 0 {
				onList = true // already tagged on this board, or not readable: never written on a guess
			}
			if k, kerr := h.bs.ArtifactKind(r.Context(), teamBoard, hexID); kerr != nil || k != board.KindFile {
				onList = true
			}
			if onList {
				kind, kindIgnored = "", true
			}
		}
	}
	var tags []string
	if asked := board.CleanArtifactTags(r.URL.Query()["tag"]); len(asked) > 0 { // --tag (#8583): the team's tags of this object, added to what it already has
		if teamBoard := boardOfUpload(); teamBoard != "" && h.bs != nil {
			var terr error
			if tags, terr = h.bs.AddArtifactTags(r.Context(), teamBoard, hexID, asked); terr != nil {
				slog.Warn("[artifacts] the tags of an upload were not recorded", "digest", hexID, "error", terr)
			}
		}
	}
	if chainRoot > 0 && h.bs != nil && hasTag(tags, tagForReview) { // the chain's latest file for review: the next upload for the chain becomes its next version while it is still open
		for _, key := range append([]int64{chainRoot}, chainJoined...) { // this task's own entry, and the entry of the line's task whose file this is the next version of: that task's next upload continues THIS file
			if err := h.bs.SetChainFile(r.Context(), chainBoard, key, hexID, time.Now()); err != nil {
				slog.Warn("[artifacts] the task chain's file was not recorded", "digest", hexID, "error", err)
			}
			if err := h.bs.SetChainNamedFile(r.Context(), chainBoard, key, name, hexID, time.Now()); err != nil {
				slog.Warn("[artifacts] the task's named file was not recorded", "digest", hexID, "error", err)
			}
		}
	}
	if kind != "" && h.bs != nil { // the checked kind of this file, written once (the same bytes uploaded again cannot change it)
		if teamBoard := boardOfUpload(); teamBoard != "" {
			if _, kerr := h.bs.SetArtifactKind(r.Context(), teamBoard, hexID, kind, sid, time.Now()); kerr != nil {
				slog.Warn("[artifacts] the kind of an upload for review was not recorded", "digest", hexID, "error", kerr)
			}
		}
	}
	if uploadNote != "" && h.bs != nil {
		if nerr := h.bs.SetArtifactNote(r.Context(), hexID, uploadNote, sid, time.Now()); nerr != nil {
			slog.Warn("[artifacts] the note of an upload was not recorded", "digest", hexID, "error", nerr)
		}
	}
	if reviewQuestion != "" && h.bs != nil && hasTag(tags, tagForReview) { // kept with the upload's own session: no other agent's tag or question changes it, and a person's edit of the tags does not drop it
		if teamBoard := boardOfUpload(); teamBoard != "" {
			if _, qerr := h.bs.SetArtifactQuestion(r.Context(), teamBoard, hexID, reviewQuestion, sid, time.Now()); qerr != nil {
				slog.Warn("[artifacts] the question of an upload for review was not recorded", "digest", hexID, "error", qerr)
			}
		}
	}
	if plan != nil && h.bs != nil && !hasTag(tags, tagForReview) && r.URL.Query().Get("no_review") != "1" { // a version of a file still waiting for review, or whose changes the Operator asked for, is for review even when the agent forgot --tag (#14964: version 1 stayed the row to approve, and versions 2 to 4 were nowhere); under the rule that such a file leaves Needs you, it would otherwise vanish without a trace (#11985)
		if teamBoard, _, _ := uploaderOf(sid); teamBoard != "" && teamBoard == plan.board {
			if byTag, terr := h.bs.ArtifactTags(r.Context(), teamBoard); terr == nil {
				for _, m := range plan.rows {
					if m.Digest != hexID && m.Board == teamBoard && (hasTag(byTag[m.Digest], board.ReviewChangesRequested) || hasTag(byTag[m.Digest], board.ReviewApproved) || hasTag(byTag[m.Digest], tagForReview)) {
						if added, aerr := h.bs.AddArtifactTags(r.Context(), teamBoard, hexID, []string{tagForReview}); aerr == nil {
							tags = added
							if reviewQuestion == "" { // the question is read only with --tag, so here there is none of its own: the earlier version's still stands (#14969)
								if qs, qerr := h.bs.ArtifactQuestions(r.Context(), teamBoard); qerr == nil {
									carried := false
									for i := len(plan.rows) - 1; i >= 0; i-- {
										if q, ok := qs[plan.rows[i].Digest]; ok && plan.rows[i].Digest != hexID && q.Question != "" {
											if _, qerr := h.bs.SetArtifactQuestion(r.Context(), teamBoard, hexID, q.Question, sid, time.Now()); qerr != nil {
												slog.Warn("[artifacts] the question of the earlier version was not carried", "digest", hexID, "error", qerr)
											}
											carried = true
											break
										}
									}
									if !carried { // a decision clears the question: the new version asks with its own note, else with the plain ask (#20401)
										ask := uploadNote
										if ask == "" {
											ask = "Look at the new version of " + meta.Name + "?"
										}
										if q, ok := board.CleanReviewQuestion(ask); ok {
											if _, qerr := h.bs.SetArtifactQuestion(r.Context(), teamBoard, hexID, q, sid, time.Now()); qerr != nil {
												slog.Warn("[artifacts] the question of a returning version was not recorded", "digest", hexID, "error", qerr)
											}
										}
									}
								}
							}
						} else {
							slog.Warn("[artifacts] the next version of a file with changes requested was not tagged for review", "digest", hexID, "error", aerr)
						}
						break
					}
				}
			}
		}
	}
	earlierWaiting := "" // --no-review on a file whose older version is still waiting: that row stays in Needs you, and the answer says so (#20401, QA2)
	if plan != nil && h.bs != nil && !hasTag(tags, tagForReview) && r.URL.Query().Get("no_review") == "1" {
		if teamBoard, _, _ := uploaderOf(sid); teamBoard != "" && teamBoard == plan.board {
			if byTag, terr := h.bs.ArtifactTags(r.Context(), teamBoard); terr == nil {
				for _, m := range plan.rows {
					if m.Digest != hexID && m.Board == teamBoard && hasTag(byTag[m.Digest], tagForReview) {
						earlierWaiting = m.Digest
					}
				}
			}
		}
	}
	if plan != nil && h.bs != nil && hasTag(tags, "for review") { // a new version of the series for review: the older versions' reviews are closed, this one is the pending one (#136588)
		if teamBoard, _, _ := uploaderOf(sid); teamBoard != "" && teamBoard == plan.board {
			for _, m := range plan.rows { // the versions before this one, read under the series lock (a new series: the artifact it is a version of); the series index does not hold them yet
				if m.Digest != hexID && m.Board == teamBoard {
					if _, err := h.bs.SupersedeArtifactReview(r.Context(), teamBoard, m.Digest, time.Now()); err != nil {
						slog.Warn("[artifacts] an older version's review was not closed", "digest", m.Digest, "error", err)
					}
				}
			}
		}
	}
	// The name and type viewers get: the first upload's, when these bytes were stored before.
	reply := map[string]any{
		"uri":        "coral://artifacts/" + hexID,
		"url":        artifactURL(hexID),
		"name":       meta.Name,
		"media_type": meta.MediaType,
		"size":       meta.Size, // the stored size: smaller than the file when metadata was removed
		"digest":     meta.Digest,
		"stripped":   stripped, // image metadata was removed: the id is the hash of the stored bytes
	}
	reply["for_review"] = hasTag(tags, tagForReview) // says whether the upload reached the Operator's Inbox (#20401): an agent that forgot the tag, or opted out, is told, not left to find out from the Operator
	if hasTag(tags, tagForReview) {
		reply["inbox"] = "In the Operator's Inbox (Needs you) for review."
	} else {
		reply["inbox"] = "Not in the Operator's Inbox: it is not tagged for review (upload it with --tag \"for review\" --question \"...\", or send it with coral-agent artifact review <uri>)."
		if earlierWaiting != "" {
			reply["inbox"] = "Not in the Operator's Inbox, but the earlier version coral://artifacts/" + earlierWaiting + " is STILL there waiting for review: send this one with coral-agent artifact review <uri> to replace it."
			reply["earlier_version_waiting"] = "coral://artifacts/" + earlierWaiting
		}
	}
	fileID, fileVersion := "", 0 // the file's stable id and this version's number (#14145), told the same way everywhere by versionLine
	if linkNote != "" {
		reply["task_note"] = linkNote // why the upload is linked to no task, when it could have been (#12755)
	}
	if taskID > 0 {
		reply["task_id"] = taskID // the task the upload is linked to (#7739)
		if keptFrom > 0 {
			reply["task_kept_from"] = keptFrom // "kept from version N": the new version stayed with its file's task (#24932)
		}
		if title := h.linkedTaskTitle(r.Context(), taskID); title != "" {
			reply["task_title"] = title // so the line the agent reads names where it went (#16139)
		}
	}
	if len(tags) > 0 {
		reply["tags"] = tags
	}
	if kind != "" {
		reply["kind"] = kind
	}
	if kindIgnored {
		reply["kind_ignored"] = "this file is already on the team's list: it keeps what it is"
	}
	if plan == nil {
		// Bytes that are already a version of their own board's series say so (#6495): a script that uploaded v1 again needs not read the series back. Only the uploading board's own series
		// (the first version's board is the caller's): another team's series id never leaves this computer for a caller who merely holds the same bytes.
		if callerBoard, _, _ := uploaderOf(sid); callerBoard != "" {
			if sidOf, n, in := digestSeriesOnBoard(coralDir, hexID, callerBoard); in {
				if ms := seriesMembers(coralDir, sidOf); len(ms) > 0 && ms[0].Board == callerBoard {
					reply["series_id"], reply["version"], reply["versions"] = sidOf, n, len(ms)
					fileID, fileVersion = sidOf, n
				}
			} else {
				reply["version"] = 1
				fileID, fileVersion = virtualFileID(callerBoard, hexID), 1 // never versioned: its id is derived, and it is version 1
			}
		}
	}
	if plan != nil {
		versions, cerr := plan.commit(coralDir, hexID, sid)
		if cerr != nil {
			slog.Warn("[artifacts] a new version was stored but its series could not be recorded", "series", plan.id, "error", cerr)
			errInternalServer(w, "the artifact was stored but its series could not be recorded")
			return
		}
		reply["series_id"], reply["version"], reply["versions"] = plan.id, plan.stamp.Version, versions
		if h.ss != nil && plan.board != "" { // someone on the team answered by uploading the next version: the team's asks on the older versions are done (#17361)
			old := make([]string, 0, len(plan.rows))
			for _, m := range plan.rows {
				old = append(old, m.Digest)
			}
			if aerr := h.ss.CloseOpenAsksOfVersions(r.Context(), old, plan.board, time.Now()); aerr != nil {
				slog.Warn("[artifacts] the asks on the older versions could not be closed", "series", plan.id, "error", aerr)
			}
		}
		fileID, fileVersion = plan.id, plan.stamp.Version
		slog.Info("[artifacts] a new version", "series", plan.id, "version", plan.stamp.Version, "digest", hexID, "session", sid) // one audit line per version: who, which series, which digest, no content
		if team, who, _ := uploaderOf(sid); who != "" {
			h.recordFileActivity(r, board.ActFileVersion, team, plan.id, meta.Name, who, fmt.Sprintf("version %d", plan.stamp.Version))
		}
	}
	if hasTag(tags, tagForReview) { // the file is now in Needs you: the record says so, with the question it asks (#17174)
		if team, who, _ := uploaderOf(sid); who != "" {
			rid := fileID
			if rid == "" {
				rid = hexID
			}
			h.recordFileActivity(r, board.ActFileReview, team, rid, meta.Name, who, reviewQuestion)
		}
	}
	if fileID != "" {
		reply["file_id"], reply["version_line"] = fileID, versionLine(fileVersion, meta.Name, fileID)
	}
	writeJSON(w, http.StatusCreated, reply)
}

// answerSeriesRefusal writes a refused new version's answer: the refusal's own code and words (all of them generic where they would otherwise name another team's series); a 200 "refusal" is the
// bytes being the artifact the upload is a version of, answered as that artifact.
func (h *SessionsHandler) answerSeriesRefusal(w http.ResponseWriter, coralDir, hexID string, err error) {
	ref, ok := err.(*seriesRefusal)
	if !ok {
		errInternalServer(w, "could not store the artifact")
		return
	}
	if ref.status == http.StatusOK {
		body := map[string]any{"uri": "coral://artifacts/" + hexID, "url": artifactURL(hexID), "digest": "sha256:" + hexID, "message": ref.msg, "same": true}
		if m, found := readSidecar(filepath.Join(coralDir, "artifacts", "objects", hexID+".json")); found {
			body["name"], body["media_type"], body["size"] = m.Name, m.MediaType, m.Size
		}
		writeJSON(w, http.StatusOK, body)
		return
	}
	artifactRefusal(w, ref.status, ref.code, "", ref.msg)
}

// answerExistingVersion answers an upload whose bytes are the newest version of its series: that version, as stored, with the series' numbers.
func (h *SessionsHandler) answerExistingVersion(w http.ResponseWriter, coralDir string, plan *seriesPlan, latest seriesMember) {
	body := map[string]any{"uri": "coral://artifacts/" + latest.Digest, "url": artifactURL(latest.Digest), "digest": "sha256:" + latest.Digest, "series_id": plan.id, "file_id": plan.id, "version": latest.N, "versions": len(plan.rows), "same": true,
		"message": "these bytes are the newest version: nothing was added"}
	if m, found := readSidecar(filepath.Join(coralDir, "artifacts", "objects", latest.Digest+".json")); found {
		body["name"], body["media_type"], body["size"] = m.Name, m.MediaType, m.Size
		body["version_line"] = versionLine(latest.N, m.Name, plan.id)
	}
	writeJSON(w, http.StatusOK, body)
}

var errStoreFull = errors.New("artifact store is full")

// storeArtifactFile moves an already hashed temp file (in the objects folder) into the store as
// hexID, with its sidecar and the session's upload record (#3553: the streamed counterpart of
// storeArtifact). An object that is already stored makes it a free duplicate. It refuses a new
// object that would take the store past its cap. fresh reports whether the object is new.
func storeArtifactFile(coralDir, sessionID, name, mediaType, tmpPath, hexID string, size int64, stamp *seriesStamp, taskID int64) (agentArtifactMeta, bool, error) {
	return storeArtifactFileAs(coralDir, sessionID, name, mediaType, tmpPath, hexID, size, stamp, taskID, nil)
}

// storeArtifactFileAs is storeArtifactFile with a say in the upload record: `shape` (nil for an agent's own upload) changes it before it is written (the Operator's share, which names the Operator as its uploader).
func storeArtifactFileAs(coralDir, sessionID, name, mediaType, tmpPath, hexID string, size int64, stamp *seriesStamp, taskID int64, shape func(*agentUploadRecord)) (agentArtifactMeta, bool, error) {
	unlock := lockArtifact(hexID)
	queued := false
	defer func() {
		unlock()
		if queued {
			noteDropboxUpload(coralDir, sessionID, hexID) // the Dropbox backup queues it, outside the artifact's lock (#14655)
		}
	}()
	mine := agentArtifactMeta{Name: name, MediaType: mediaType, Size: size, Digest: "sha256:" + hexID}
	st := storeFor(coralDir)
	objectPath := filepath.Join(coralDir, "artifacts", "objects", hexID)
	fresh := false
	if _, err := os.Stat(objectPath); os.IsNotExist(err) {
		if !st.fits(size) {
			return mine, false, errStoreFull
		}
		if err := os.Chmod(tmpPath, 0o600); err != nil {
			return mine, false, err
		}
		if err := fsreplace.Rename(tmpPath, objectPath); err != nil {
			return mine, false, err
		}
		st.added(size)
		fresh = true
	}
	// As storeArtifact (#3552): the first writer's sidecar stays; this uploader's name is kept
	// in its own upload record.
	stored, err := createSidecarOnce(objectPath+".json", mine)
	if err != nil {
		// An object without a sidecar can't be served (GET is 404) but would still count
		// against the store: remove the one just added (Security's #3553 review).
		if fresh && os.Remove(objectPath) == nil {
			st.removed(size)
		}
		return mine, false, err
	}
	if up := uploadsDir(coralDir, sessionID); up != "" {
		if os.MkdirAll(up, 0o700) == nil {
			ur := newUploadRecord(mine, sessionID, "", "")
			if shape != nil {
				shape(&ur)
			}
			if stamp != nil { // a version of a series: the record says which (#6357)
				ur.SeriesID, ur.Version, ur.Previous = stamp.ID, stamp.Version, stamp.Previous
			}
			prev, _ := readUploadRecord(coralDir, sessionID, hexID) // a re-upload keeps its document id; a version's is its series id (#14551)
			ur.DocID = docIDFor(docIDOf(prev), stamp)
			recPath := filepath.Join(up, hexID+".json")
			switch {
			case taskID > 0:
				ur.TaskID = taskID
			case taskID == 0: // no task this time: the link an earlier upload of the same bytes made stays
				if old, err := os.ReadFile(recPath); err == nil {
					var prev agentUploadRecord
					if json.Unmarshal(old, &prev) == nil {
						ur.TaskID = prev.TaskID
					}
				}
			}
			rec, _ := json.Marshal(ur)
			if err := writeFileAtomic(recPath, rec, 0o600); err == nil {
				noteArtifactRecordChanged(coralDir, ur.Board)
				queued = true
			}
		}
	}
	return stored, fresh, nil
}

// readHead reads up to n bytes from the start of path.
func readHead(path string, n int) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	buf := make([]byte, n)
	k, err := io.ReadFull(f, buf)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return nil, err
	}
	return buf[:k], nil
}

// artifactRefusal answers an upload Coral won't store, with a code the CLI can tell apart:
// artifact_too_large, artifact_quota (limit "hourly" or "store") or image_metadata.
func artifactRefusal(w http.ResponseWriter, status int, code, limit, msg string) {
	body := map[string]string{"error": msg, "code": code, "message": msg}
	if limit != "" {
		body["limit"] = limit
	}
	writeJSON(w, status, body)
}

// artifactHourlyLimited refuses an upload that hit an hourly rate cap with 429 Too Many Requests
// (#4007: a count/byte window is a rate limit, not a too-large file; 413 stays for one oversized
// file and for the store cap). Retry-After (whole seconds) is set when the reset time is known.
func artifactHourlyLimited(w http.ResponseWriter, retryIn time.Duration, msg string) {
	secs := 0
	if retryIn > 0 {
		secs = int((retryIn + time.Second - 1) / time.Second)
	}
	// A per-action limit (X-Coral-Limit: action), so a dashboard never takes it for an overloaded server.
	httputil.WriteActionLimitBody(w, secs, map[string]string{"error": msg, "code": "artifact_quota", "message": msg, "limit": "hourly"})
}

// humanBytes shows a size rounded down (so a store just under its cap never reads as full):
// bytes under 1 KiB, else KiB, MiB or GiB to one decimal.
func humanBytes(n int64) string {
	unit := func(div float64, name string) string {
		return fmt.Sprintf("%.1f %s", math.Floor(float64(n)/div*10)/10, name)
	}
	switch {
	case n >= 1<<30:
		return unit(1<<30, "GiB")
	case n >= 1<<20:
		return unit(1<<20, "MiB")
	case n >= 1<<10:
		return unit(1<<10, "KiB")
	}
	return fmt.Sprintf("%d B", n)
}

// artifactIDRe is the whole of an artifact id: exactly 64 lower-case hexadecimal digits, the SHA-256 of its bytes (#5465). Upper case, another length, a prefix such as
// "sha256:", a path or anything else is not an id: on a file system that ignores case an upper-case spelling would otherwise name the same object under another name.
var artifactIDRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

// validArtifactID reports whether id is an artifact id (artifactIDRe).
func validArtifactID(id string) bool { return artifactIDRe.MatchString(id) }

// hasTag reports whether tags holds tag.
func hasTag(tags []string, tag string) bool {
	for _, t := range tags {
		if t == tag {
			return true
		}
	}
	return false
}

// tagForReview is the tag that puts an artifact in Needs you.
const tagForReview = "for review"

// notViewableForReview is the refusal of the "for review" tag on a file Needs you cannot show.
func notViewableForReview(name, mediaType string) string {
	return fmt.Sprintf("%q (%s) cannot be tagged \"for review\": Needs you can only show Markdown, HTML, an image, a PDF, a table (CSV or TSV) or other text inline. Upload it without --tag \"for review\" and link it on the board; tag a Markdown or HTML summary for review if the Operator must read something.", name, mediaType)
}

// questionRequiredText is the refusal of the "for review" tag on an upload with no question.
const questionRequiredText = "a file tagged \"for review\" needs --question \"<what the Operator is to decide, one line, at most 140 characters>\" (for example --question \"Approve this phone layout for the Goals list?\"): the review row shows it above the file. Test screenshots and logs are not for review: upload them without the tag and link them in your post."

// noTeamBoardID is the reserved key a no-team agent's files for review are kept under (#13527): an agent that belongs to no team has no board, and everything a file for review keeps (its tags, its question, its kind) is
// keyed by a board. It is not a board anyone can have (a team's id is a name; this starts with a tilde) and no team route is ever given it; the Inbox's list of the files of agents with no team reads it, and nothing else does.
const noTeamBoardID = "~no-team"
