package routes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/fsreplace"
)

// A file that arrives from another Coral is held as pending until the message that names it arrives
// (#4440, Security's #4438 SHOULD 3). The sender pushes every file before the message, so a failure
// partway (a quota, a switch turned off, a dropped link, a refused message) used to leave the earlier
// files stored and listed as Received with no message. Now the receipt is a pending record, kept apart
// from the board's Received rows: the message (the same relay message id, from the same source server)
// lists it, and one that no message claims within receivedPendingFor is never listed. Nothing stored is
// deleted: the object stays in the store, only its row is not shown.

const receivedPendingFor = 30 * time.Minute

// pendingReceipt is the record of a file waiting for its message.
type pendingReceipt struct {
	Rec     crossTeamArtifactRecord `json:"rec"`
	Source  string                  `json:"source"`
	RelayID string                  `json:"relay_id"`
	// Arrived is when the file came (Unix nanoseconds): the order the sender attached them in, since it pushes them in order (#5506).
	Arrived int64 `json:"arrived,omitempty"`
}

func pendingKey(src, relayID string) string {
	sum := sha256.Sum256([]byte(src + "\x00" + relayID))
	return hex.EncodeToString(sum[:16])
}

func (h *BoardHandler) pendingNow() time.Time {
	if h.received.now != nil {
		return h.received.now()
	}
	return time.Now()
}

// writePendingReceipt records a receipt of rec.ID for the message relayID from src, replacing an earlier
// receipt of the same file for the same message (a retry), and drops this board's expired ones.
func (h *BoardHandler) writePendingReceipt(src, relayID string, rec crossTeamArtifactRecord) error {
	if !objectNameRe.MatchString(rec.ID) { // an id read from a file or a message is a 64-digit hex name before it is joined onto a folder (#5305)
		return errors.New("not an artifact id")
	}
	dir := h.boardRecordDir("pending", rec.Board)
	if dir == "" {
		return os.ErrInvalid
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	h.sweepPending(dir)
	data, err := json.Marshal(pendingReceipt{Rec: rec, Source: src, RelayID: relayID, Arrived: h.pendingNow().UnixNano()})
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".pend-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := fsreplace.Rename(tmp.Name(), filepath.Join(dir, pendingKey(src, relayID)+"-"+rec.ID+".json")); err != nil {
		return err
	}
	storeFor(h.coralDir).noteReceived(rec.ID, rec.Size)
	return nil
}

// readPending reads one pending record; ok is false for anything that is not a well-formed one.
func readPending(path string) (pendingReceipt, bool) {
	var p pendingReceipt
	st, err := os.Lstat(path)
	if err != nil || !st.Mode().IsRegular() || st.Size() > maxArtifactMetaBytes {
		return p, false
	}
	data, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(data, &p) != nil || !objectNameRe.MatchString(p.Rec.ID) || p.Source == "" || p.RelayID == "" {
		return pendingReceipt{}, false // the id is a name joined onto the objects folder: a pending record that names anything else is not one (#5305)
	}
	return p, true
}

// sweepPending removes this folder's pending records that are unreadable or whose stored object is gone. They
// are this feature's own bookkeeping; the stored files are never touched, and an expired record stays (#4441).
func (h *BoardHandler) sweepPending(dir string) {
	changed := map[string]bool{}
	defer func() { storeFor(h.coralDir).refreshReceivedIDs(changed) }()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		path := filepath.Join(dir, e.Name())
		p, ok := readPending(path)
		// An expired receipt stays: it is the memory of a stored file no board lists, which counts toward the received-files cap and which the
		// Operator can delete in Settings (#4441). Only a record that is unreadable, or whose object is gone, is removed.
		if !ok || !objectHereOrOffloaded(h.coralDir, p.Rec.ID) { // an object kept only in Dropbox is not gone (stage 6b, Security's 3e)
			h.removePendingReceipt(path, changed)
		}
	}
}

// promotePending lists the files waiting for the message relayID from src as Received rows of the board,
// each naming the board's message inboundID, and removes their pending records. A record past its time,
// or whose stored object is gone, is not listed.
func (h *BoardHandler) promotePending(target, src, relayID string, inboundID int64) {
	changed := map[string]bool{}
	defer func() { storeFor(h.coralDir).refreshReceivedIDs(changed) }()
	dir := h.boardRecordDir("pending", target)
	if dir == "" {
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	prefix := pendingKey(src, relayID) + "-"
	now := h.pendingNow()
	type listed struct {
		arrived int64
		rec     crossTeamArtifactRecord
	}
	var files []listed
	for _, e := range entries {
		if e.IsDir() || !strings.HasPrefix(e.Name(), prefix) || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		path := filepath.Join(dir, e.Name())
		p, ok := readPending(path)
		if !ok || p.Source != src || p.RelayID != relayID || p.Rec.Board != target {
			continue
		}
		at, err := time.Parse(time.RFC3339, p.Rec.At)
		if err != nil || now.Sub(at) > receivedPendingFor {
			continue
		}
		if !objectHereOrOffloaded(h.coralDir, p.Rec.ID) { // kept only in Dropbox still lists (stage 6b)
			continue
		}
		p.Rec.MessageID = inboundID
		if first, have := h.crossTeamRecord("received", target, p.Rec.ID); have {
			h.noteAlsoReceived(first, p.Rec)
			h.removePendingReceipt(path, changed)
			files = append(files, listed{p.Arrived, p.Rec}) // stored here already, and it came with this message too
			continue
		}
		if err := h.writeCrossTeamRecord("received", p.Rec); err != nil {
			slog.Warn("cross-team artifact: could not record the received row", "board", target, "id", p.Rec.ID, "error", err)
			continue
		}
		h.removePendingReceipt(path, changed)
		files = append(files, listed{p.Arrived, p.Rec})
	}
	// The message's own envelope lists them, in the order they arrived (the sender pushes them in the order it attached them), so the dashboard can show each (#5506).
	sort.SliceStable(files, func(i, j int) bool {
		if files[i].arrived != files[j].arrived {
			return files[i].arrived < files[j].arrived
		}
		return files[i].rec.At < files[j].rec.At
	})
	atts := make([]board.MessageAttachment, 0, len(files))
	for _, f := range files {
		atts = append(atts, board.MessageAttachment{ID: f.rec.ID, Name: f.rec.Name, MediaType: f.rec.MediaType, Size: f.rec.Size})
	}
	h.listAttachmentsOnMessage(target, inboundID, atts)
}

// listAttachmentsOnMessage puts atts in the envelope of the inbound message id on board (#5506); a failure is logged, the files are still listed as Received rows.
func (h *BoardHandler) listAttachmentsOnMessage(project string, id int64, atts []board.MessageAttachment) {
	if len(atts) == 0 || h.bs == nil {
		return
	}
	// The name is text another party chose (a received file's name, or an upload's on this Coral): no control or format character and at most 200 bytes reach the envelope, the dashboard and
	// Coral Hub, the same cleaning the message text's own file lines get (#5507 review).
	atts = append([]board.MessageAttachment(nil), atts...)
	for i := range atts {
		atts[i].Name = relayFileName(atts[i].Name)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := h.bs.SetInboundAttachments(ctx, project, id, atts); err != nil {
		slog.Warn("cross-team artifact: could not list the files on the message", "board", project, "message", id, "error", err)
	}
}

// maxAlsoReceipts bounds the later receipts kept on one row.
const maxAlsoReceipts = 20

// noteAlsoReceived adds a later receipt of the same bytes from another server or board to the row, once
// per (server, board). The first receipt's fields are never changed.
func (h *BoardHandler) noteAlsoReceived(first, later crossTeamArtifactRecord) {
	h.alsoMu.Lock()
	defer h.alsoMu.Unlock()
	receivedRowMu.Lock() // the document-id migration rewrites rows too (#14551): neither loses the other's change
	defer receivedRowMu.Unlock()
	// Read again under the lock: a row may have gained an entry since it was read.
	if cur, ok := h.crossTeamRecord("received", first.Board, first.ID); ok {
		first = cur
	}
	if first.Server == later.Server && first.OtherBoard == later.OtherBoard || len(first.Also) >= maxAlsoReceipts {
		return
	}
	for _, a := range first.Also {
		if a.Server == later.Server && a.OtherBoard == later.OtherBoard {
			return
		}
	}
	first.Also = append(first.Also, crossTeamAlso{Server: later.Server, OtherBoard: later.OtherBoard, MessageID: later.MessageID, At: later.At})
	dir := h.boardRecordDir("received", first.Board)
	data, err := json.Marshal(first)
	if dir == "" || err != nil {
		return
	}
	tmp, err := os.CreateTemp(dir, ".rec-*")
	if err != nil {
		return
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return
	}
	if tmp.Close() != nil {
		return
	}
	if err := fsreplace.Rename(tmp.Name(), filepath.Join(dir, first.ID+".json")); err != nil {
		slog.Warn("cross-team artifact: could not record a later receipt", "board", first.Board, "id", first.ID, "error", err)
		return
	}
	if h.bs != nil {
		h.bs.NoteArtifactsChanged(first.Board) // the row shows where else the file came from (#13522: the kept list is built again when the revision moves)
	}
}

// The filename retains the digest even when a corrupt record cannot be decoded.
func (h *BoardHandler) removePendingReceipt(path string, changed map[string]bool) {
	if os.Remove(path) != nil {
		return
	}
	name := filepath.Base(path)
	if len(name) < 69 {
		return
	}
	id := name[len(name)-69 : len(name)-5]
	changed[id] = true
}
