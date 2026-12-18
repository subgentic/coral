package routes

import (
	"go/ast"
	"go/parser"
	"go/token"
	"sort"
	"strings"
	"testing"
)

// #3596 (Security's point 5): a route that opens, reads or writes a file by path does it through
// internal/safefs, or it is one of the sites below, each reviewed, with the reason its path can't
// be steered by a request, a hook payload, board text, a transcript or a repository. A new
// os.Open / OpenFile / ReadFile / WriteFile / Create in this package fails until it moves to
// safefs or is reviewed and listed here; a listed site that no longer exists fails too, so the
// list stays true. Keyed file:function:call, never by line.
var reviewedFileOpens = map[string]string{
	"../board_rekeys.go:readNoFollow:OpenNoFollow":                            "a coral-board state file (board_state_<session>.json) in the server's own data folder, found by a glob there (never a request path): Lstat-checked regular file, opened once without following a link, at most 1 MiB, read to point a renamed board's id at the new key",
	"codex_plugin_hooks.go:codexReadSmall:OpenNoFollow":                       "Codex's own config ($CODEX_HOME or ~/.codex/config.toml) and an enabled plugin's cached hooks/codex-hooks.json under that folder (#21209, #21226), read to say which plugin's hook Codex is asking about: the paths are the person's own folder and the plugin names in their config (no \"..\" part), never a request, an agent or a repository; opened once without following a link (secfile.OpenNoFollow), regular file only, read through a limit of 4 MiB / 1 MiB; only names and hashes are used, no content is shown or kept",
	"edit_send.go:SessionsHandler.editSendDiff:Open":                          "the two versions of a saved edit, read for the diff (#13802): objects of the server's artifact store, named by 64-hex digests that the series records give (never a request path), read-only, regular files, at most 2 MiB each (io.LimitReader), nothing written",
	"wake_resume_gone.go:logHasSince:Open":                                    "the agent's own terminal log in the server's log folder (the path is built from the session name, not a request): Lstat-checked regular file first (never a link), read-only, at most the last 64 KiB (#12714)",
	"chatkit/history_resume_cwd.go:TranscriptStart:OpenNoFollow":              "a session's history file (session_index.source_file, written by the indexer from the CLIs' own history folders, not a request path): read-only, never through a link, the first 256 KiB only, to find the folder it ran in (#10291)",
	"artifact_docid.go:stampDocID:OpenNoFollow":                               "the document-id migration (#14551): an upload record or received row in the server's own artifacts folder, named <64 hex>.json from a ReadDir of that folder (never a request path), opened once without following a link, at most 64 KiB, and rewritten only with doc_id added (writeFileAtomic) under the artifact's lock",
	"analyticsroutes/telemetry_install_id.go:telemetryInstallID:OpenNoFollow": "fixed .install_id in the server instance data folder, not a request path; read-only, no-follow, regular file, 128-byte cap and 36-character UUID validation (#6047)",
	"relaunch_fixture.go:readFixture:OpenNoFollow":                            "relaunchfixture builds only: the one fixture file in the owner-only folder named by CORAL_RELAUNCH_FIXTURE_DIR, Lstat-checked regular 0600 own file, 16 KiB cap (#5452)",
	"updates_dir.go:updatesDir.read:OpenNoFollow":                             "<data dir>/updates/ack.key and ack_used.json: fixed names, Lstat-checked plain files only this user can read (#5280)",
	"schedule_init_repo_files.go:takeIndexSnapshot:ReadFile":                  "the folder's own git index, at the path git itself prints (rev-parse --git-path index) in the folder the person chose to put under git (#17487): read once so a failed first-commit staging puts back exactly what was there; nothing from it is sent anywhere",
	"schedule_init_repo_files.go:indexSnapshot.restore:WriteFile":             "writes that same index back (the path git printed, 0644 as git makes it) when staging failed, so the folder is as it was (#17211, #17487); the person's own repository, not a name a request or an agent supplies",
	"hub_dropbox.go:HubDropbox.readFile:OpenNoFollow":                         "the artifact the Hub asked to back up (#16109): <coral dir>/artifacts/objects/<digest>, the digest a 64-hex word checked before the path is made (never a request path), opened once without following a link, regular file, at most 64 MiB, and the bytes must hash to the digest before any is sent",
	"gdoc_sync.go:SessionsHandler.gdocReadVersion:ReadFile":                   "a stored artifact version for the Google Doc sync (#20010): the name is a 64-hex digest the series records give (validArtifactID, never a request path) in the server's objects folder, Lstat-checked regular file, at most 1 MB, Markdown only",
	"artifact_prune_diffs.go:SessionsHandler.shrinkDiffs:ReadFile":            "server data folder; object names match objectNameRe",
	"artifact_prune_scan.go:recordTime:ReadFile":                              "server data folder (a sidecar the server wrote)",
	"artifact_prune_scan.go:scanKnowledgeReferences:Open":                     "server data folder (agent_knowledge), regular files only",
	"skillsroutes/skills_agent.go:SkillsHandler.readSkillZip:OpenNoFollow":    "the stored zip of an APPROVED skill: the name is the row's digest (64 lower-case hex, checked before the path is made) in the Skills Store's own objects folder (skills/objects, not the artifact store), opened once without following a link, regular file, 5 MiB cap, and the bytes must hash to that digest (#12021)",
	"artifacts_read.go:SessionsHandler.openArtifactForRead:ReadFile":          "{id} is 64 lower-case hex (checked), in the server's objects folder",
	"artifact_series.go:readSeriesIndex:OpenNoFollow":                         "artifacts/series/<id>.json in the store: the id is 32 lowercase hex (seriesIDRe) before the path is made, never read through a link, 64 KiB cap, and the records win over it anyway (#6357)",
	"artifacts_read.go:SessionsHandler.openArtifactForRead:OpenNoFollow":      "the same object, opened once without following a link to serve it and stat its size (#4443)",
	"artifacts.go:SessionsHandler.uploadAgentArtifact:ReadFile":               "the server's own temp file and hex digest",
	"artifacts.go:SessionsHandler.uploadAgentArtifact:WriteFile":              "uploads/<uploadsDir(session)>/<server hex>.json",
	"operator_artifacts.go:BoardHandler.UploadOperatorArtifact:ReadFile":      "the server's own temp file (the Operator's upload), read to strip an image's metadata",
	"operator_artifacts.go:BoardHandler.UploadOperatorArtifact:WriteFile":     "the server's own temp file, rewritten without the image's metadata",
	"playbooks_read.go:readPlaybookText:Open":                                 "a playbook file the bounded playbook loader found (Playbooks pick, task #26399): Coral's own playbooks folder or a known repository's playbook folder, selected by an opaque id from that list (never a request path); Lstat-checked regular file at most playbook.MaxFileSize, the opened inode verified to be the same file (os.SameFile), read through a limit, read-only, shown as the playbook text",
	"artifacts_store.go:createSidecarExclusive:OpenFile":                      "O_EXCL in the server's objects folder, server hex name",
	"artifacts.go:readHead:Open":                                              "an object named by its server-computed hex",
	"artifacts.go:storeArtifactFileAs:ReadFile":                               "the upload's own record in uploads/<session>/<server hex>.json, read to keep the task link an earlier upload of the same bytes made (#7739)",
	"artifacts_store.go:readSidecar:ReadFile":                                 "an object's sidecar, hex name",
	"auto_attach.go:NewAutoAttacher:ReadFile":                                 "server data folder (auto-attach-bytes)",
	"board_task_read.go:BoardHandler.taskDiff:ReadFile":                       "the task id is an int64; the server's artifacts folder",
	"changes_diff_filter.go:isBinaryFile:Open":                                "an untracked name git lists, under diffPathHidden and an Lstat regular-file check",
	"file_explorer.go:serveExplorerDirectory:Open":                            "the explorer: no abs or '..', EvalSymlinks + Rel inside the root, strict roots",
	"sessions_changes.go:SessionsHandler.Diff:ReadFile":                       "isPathWithinDir on the resolved path; strict callers get diffPathRefused",
	"sessions_changes.go:SessionsHandler.SessionChanges:ReadFile":             "the session id is safefs.IsSafeID (W4)",
	"sessions_changes.go:SessionsHandler.SessionChangesArtifact:ReadFile":     "the session id is safefs.IsSafeID (W4)",
	"log_tail.go:readLogTail:Open":                                            "a log named from a tmux session matching UUIDSessionRE",
	"sessions_launch_board.go:writeBoardStateFile:WriteFile":                  "server data folder, board_state_<Coral's session name>.json, 0600",
	"sessions_launch_session.go:readOneName:Open":                             "the launch working folder, after launchDirError refused a network path (safefs.RefuseRemote) and checked it is an existing directory: opened read-only to read one name (task #26145, was os.ReadDir), to learn whether the system refuses it; nothing in it is read",
	"system_team_import.go:runTeamGeneration:WriteFile":                       "server data folder, a fixed name",
	"system_bounds.go:readImportFile:OpenNoFollow":                            "#3583: bounded import (no link followed, regular file, size cap)",
	"team_artifacts.go:readArtifactSidecar:ReadFile":                          "a managed artifact's hex name, lower-cased and checked",
	"artifact_comments.go:readSmallFile:Open":                                 "an artifact's sidecar by its 64-hex name (checked lower-case hex before the call), read to a byte cap",
	"team_artifacts.go:readUploadRecordFile:ReadFile":                         "a record named by uploadDirCache.list from the server's uploads folder (only <64 hex>.json), read by the cache's workers",
	"task_artifact_vet.go:BoardHandler.objectSidecar:ReadFile":                "a managed artifact's 64-hex id (managedArtifactID), Lstat'ed as a regular file under the bound first (#4379)",
	"cross_team_attach.go:BoardHandler.crossTeamRecord:ReadFile":              "a 64-hex id under <data>/artifacts/<kind>/<hash of the board>, Lstat'ed as a regular file under the bound first (#4379)",
	"cross_team_pending.go:readPending:ReadFile":                              "a file in <data>/artifacts/pending/<hash of the board>, listed from that folder, Lstat'ed as a regular file under the bound first (#4440)",
	"cross_team_attach.go:BoardHandler.objectMeta:ReadFile":                   "a managed artifact's 64-hex id (managedArtifactID), Lstat'ed as a regular file under the bound first (#4379)",
	"cross_team_attach.go:BoardHandler.writeCrossTeamRecord:OpenFile":         "the received row's fallback where the data folder can't hard-link: the final name is created O_EXCL (never follows a link at it, never replaces), under a bound folder named by a hash, the id a 64-hex string (#4379, Security's C1 INFO 1)",
	"cross_team_attach.go:BoardHandler.readAttachment:OpenNoFollow":           "the attach read: a 64-hex id in the object store, opened once no-follow and checked through the handle (#4379, Security's one-step rule)",
	"cross_team_attach_relay.go:BoardHandler.loadAttachment:OpenNoFollow":     "an object named by its 64-hex id in the server's objects folder, opened once without following a link, checked through the handle and re-checked by name after the read",
	"received_cap.go:receivedUsageScan:ReadFile":                              "<data>/artifacts/received/<hash of a board>/<64-hex id>.json: the file name must be 64 hex and .json (managedArtifactID), Lstat'ed as a regular file under the bound first, nothing from a request (#4441)",
	"uiroutes/themes.go:ThemesHandler.GetTheme:ReadFile":                      "the theme name keeps only [A-Za-z0-9-_ ] (safeNameRE)",
	"uiroutes/themes.go:ThemesHandler.ImportTheme:WriteFile":                  "safeNameRE",
	"uiroutes/themes.go:ThemesHandler.ListThemes:ReadFile":                    "names read from the server's themes folder",
	"uiroutes/themes.go:ThemesHandler.SaveTheme:WriteFile":                    "safeNameRE",
	"uiroutes/themes.go:ThemesHandler.SeedBundledThemes:ReadFile":             "the embedded bundled themes",
	"uiroutes/themes.go:ThemesHandler.SeedBundledThemes:WriteFile":            "the bundled theme names, into the server's themes folder",
	"uploads.go:UploadFile:WriteFile":                                         "a random hex prefix + sanitized basename validated by safefs.CheckName, 0o600, 20 MB cap, eviction; GET /api/upload/{name} serves only sniffed PNG/JPEG/GIF/WebP",
	"workflow.go:stepFileType:Open":                                           "a workflow step file: Clean + prefix check, realPath + within, sensitivePath",
	"shared_images.go:readUploadRecord:ReadFile":                              "uploads/<uploadsDir(session): a safe id>/<64 lower-case hex>.json, a record the server wrote (#5284)",
	"dropbox_backup.go:DropboxBackup.readObject:OpenNoFollow":                 "artifacts/objects/<64-hex digest of an outbox row the server wrote>: opened once without following a link, a regular file, capped, and its SHA-256 checked against the digest (#14655, #14691)",
	"dropbox_backup.go:osPower:ReadFile":                                      "fixed files under /sys/class/power_supply (the OS's own battery state, Linux): no name from a request or a listing",
	"dropbox_edits.go:DropboxBackup.openHeld:OpenNoFollow":                    "artifacts/dropbox-held/<64-hex digest of an open edit>: opened without following a link, a regular file of the edit's size, its SHA-256 checked (#14714, Security's conditions a and b)",
	"dropbox_offload.go:DropboxBackup.offloadOne:OpenNoFollow":                "artifacts/objects/<64-hex digest of an offload candidate>: under the digest lock, without following a link, a regular file, capped, its SHA-256 and Dropbox content hash checked before anything is freed (#14845)",
	"dropbox_autosync.go:DropboxBackup.uploadChecks:OpenNoFollow":             "artifacts/dropbox-held/<64-hex digest of the edit just held>: read without following a link, capped at the edit's maximum, to apply the image metadata rule before an automatic promotion (#14714, Security's SHOULD 3)",
	"skillsroutes/skills_local_menu.go:readSomeEntries:Open":                  "the $ menu (#16015): a skills folder reached by plainSubfolder from the person's home or the agent's folder (a fixed root name such as .claude/skills, Lstat-checked as a folder, never a link at any step); only names are listed (a plain name, a folder, no link, at most 500 entries) and nothing in it is read here. Not opened through a root: a folder swapped for a link between the check and the open is the one gap, and it only lists folder names that must still hold a SKILL.md",
	"skillsroutes/skills_local_menu.go:readFrontMatterFile:OpenNoFollow":      "the $ menu (#16015): <skills folder>/<plain skill name>/SKILL.md, the name matched against plainSkillName; Lstat-checked regular file, then opened without following a link; read-only, the first 16 KiB and 60 lines (front matter only), never the body",
	"liveroutes/live_viewers.go:keptStore.load:ReadFile":                      "Coral Live's kept names (#25883): the fixed name live_kept_viewers.json in the server's own data folder, never a request path; the server wrote it (0600), and it holds only lower-cased email names the person added",
	"dropbox_share_remote.go:remoteStaging.put:OpenFile":                      "the remote share staging copy (task #27545): <coral dir>/dropbox-share-staging/<32 hex the server drew from crypto/rand>, never a request path; the folder is made and narrowed to 0700, the file created O_EXCL 0600 (never follows a link at the name, never replaces), holding at most 65 MiB the pull already capped",
	"dropbox_share_remote.go:remoteStaging.read:ReadFile":                     "that same staged copy, by the path the server kept in memory for the pull id (never a request path), read once for the share: its length must equal the size shown and its SHA-256 the sum shown, or the share is refused (409)",
	"artifacts_list_all.go:listAllArtifactRows:ReadFile":                      "the machine-wide list (#5575): objects/<64 lower-case hex>.json sidecars (size-bounded) and artifacts/received/<32-hex board>/<64-hex>.json rows the server wrote; every name is checked against objectNameRe and boardDirName",
}

func TestFileOpensInRoutesAreReviewed(t *testing.T) {
	files, err := serverTreeGoFiles()
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		fset := token.NewFileSet()
		af, err := parser.ParseFile(fset, f, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range af.Decls {
			fd, ok := d.(*ast.FuncDecl)
			if !ok || fd.Body == nil {
				continue
			}
			name := fd.Name.Name
			if fd.Recv != nil && len(fd.Recv.List) > 0 {
				typ := fd.Recv.List[0].Type
				if st, ok := typ.(*ast.StarExpr); ok {
					typ = st.X
				}
				if id, ok := typ.(*ast.Ident); ok {
					name = id.Name + "." + name
				}
			}
			ast.Inspect(fd.Body, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if !ok {
					return true
				}
				sel, ok := call.Fun.(*ast.SelectorExpr)
				if !ok {
					return true
				}
				if pkg, ok := sel.X.(*ast.Ident); ok && pkg.Name == "os" {
					switch sel.Sel.Name {
					case "Open", "OpenFile", "ReadFile", "WriteFile", "Create":
						found[f+":"+name+":"+sel.Sel.Name] = true
					}
				}
				// secfile.OpenNoFollow follows no link (#3920), but its path can still be steered,
				// so it is reviewed like os.OpenFile.
				if pkg, ok := sel.X.(*ast.Ident); ok && pkg.Name == "secfile" && sel.Sel.Name == "OpenNoFollow" {
					found[f+":"+name+":"+sel.Sel.Name] = true
				}
				return true
			})
		}
	}
	var unreviewed, stale []string
	for k := range found {
		if _, ok := reviewedFileOpens[k]; !ok {
			unreviewed = append(unreviewed, k)
		}
	}
	for k := range reviewedFileOpens {
		if !found[k] {
			stale = append(stale, k)
		}
	}
	sort.Strings(unreviewed)
	sort.Strings(stale)
	if len(unreviewed) > 0 {
		t.Errorf("file opened by path outside internal/safefs and not reviewed (use safefs, or review it and add it to reviewedFileOpens with the reason):\n%s", strings.Join(unreviewed, "\n"))
	}
	if len(stale) > 0 {
		t.Errorf("reviewedFileOpens lists sites that no longer exist (remove them):\n%s", strings.Join(stale, "\n"))
	}
}
