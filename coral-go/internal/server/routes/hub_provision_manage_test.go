package routes

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/sshprov"
	"github.com/subgentic/coral/internal/store"
	terms "github.com/subgentic/coral/pkg/license"
)

type manageEnv struct {
	*provEnv
	home     string
	tmuxLog  string
	removed  []string
	mu       sync.Mutex
	version  string // what the new server's health says
	installs int
}

// newManageEnv is a registered ssh server and a far computer that runs the real sh in a temp HOME, with a fake tmux that logs.
func newManageEnv(t *testing.T) *manageEnv {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("fake ssh is a shell script")
	}
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	home := filepath.Join(pe.dir, "far")
	bin := filepath.Join(pe.dir, "farbin")
	tmuxLog := filepath.Join(pe.dir, "tmux.log")
	for _, d := range []string{filepath.Join(home, ".coral-server", "2.0.9", "root"), filepath.Join(home, ".coral-server", "data"), bin} {
		require.NoError(t, os.MkdirAll(d, 0o755))
	}
	require.NoError(t, os.WriteFile(filepath.Join(home, ".coral-server", "instance-id"), []byte(provInstance+"\n"), 0o600))
	require.NoError(t, os.WriteFile(filepath.Join(home, ".coral-server", "data", "api_key"), []byte(provKey+"\n"), 0o600))
	// the daemon start (#12217) goes through nohup: it is answered here by a note in the same log, "new-session", and starts nothing (the stand-in for a start the test asks about)
	require.NoError(t, os.WriteFile(filepath.Join(bin, "nohup"), []byte("#!/bin/sh\necho \"new-session daemon\" >> '"+tmuxLog+"'\nexit 0\n"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(bin, "tmux"), []byte("#!/bin/sh\necho \"$@\" >> '"+tmuxLog+"'\n[ \"$1\" = has-session ] && exit 1\nexit 0\n"), 0o755))
	// the checks read ps and /proc/net/tcp, which a Mac has not or answers otherwise: they are answered here (a file named stuck means Coral will not stop; nothing holds 8420)
	script := "#!/bin/sh\nfor a in \"$@\"; do last=\"$a\"; done\ncase \"$last\" in *\"uname -sm\"*) echo 'Linux x86_64'; exit 0;; \"command -v tmux >/dev/null 2>&1\") exit 0;; *\"rel %s\"*) cat '" + filepath.Join(pe.dir, "runninghome") + "' 2>/dev/null; exit 0;; *\"ps -u\"*) if [ -e '" + filepath.Join(pe.dir, "stuck") + "' ]; then c=$(cat '" + filepath.Join(pe.dir, "stuck") + "'); exit \"${c:-1}\"; fi; exit 0;; *\"lsof -nP\"*) cat '" + filepath.Join(pe.dir, "portholder") + "' 2>/dev/null; exit 0;; *\"/proc/net/tcp\"*) [ -e '" + filepath.Join(pe.dir, "portheld") + "' ] && exit 2; exit 0;; *\"nohup \"*) printf %s \"$last\" >> '" + filepath.Join(pe.dir, "startline") + "'; c=$(cat '" + filepath.Join(pe.dir, "startexit") + "' 2>/dev/null); [ -n \"$c\" ] && exit \"$c\";; esac\nHOME='" + home + "'; export HOME\nPATH='" + bin + ":'\"$PATH\"; export PATH\neval \"$last\"\n"
	require.NoError(t, os.WriteFile(filepath.Join(pe.dir, "ssh"), []byte(script), 0o700))
	pe.p.runner = sshprov.Runner{SSH: filepath.Join(pe.dir, "ssh")}
	pe.p.version = "2.0.10"
	farCoral := filepath.Join(home, ".coral-server", "2.0.10", "root")
	require.NoError(t, os.MkdirAll(farCoral, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(farCoral, "coral"), []byte("#!/bin/sh\ncat >/dev/null\nexit 0\n"), 0o755)) // accept-terms reads its stdin

	me := &manageEnv{provEnv: pe, home: home, tmuxLog: tmuxLog, version: "0.0.0-a"}
	_, err := pe.e.h.store.AddSSH(context.Background(), "ssh-box", "Build box", "user@box.example.com:22", 8420, provInstance, provKey)
	require.NoError(t, err)
	pe.p.install = func(_ context.Context, p *provisionPlan, _ sshprov.Arch) error {
		me.mu.Lock()
		me.installs++
		me.mu.Unlock()
		p.setStep("install", stepOK, "Installed.")
		return nil
	}
	pe.p.checkHealth = func(context.Context, *store.RemoteServer, string) RemoteHealth {
		me.mu.Lock()
		defer me.mu.Unlock()
		return RemoteHealth{Status: store.RemoteStatusOnline, Version: me.version}
	}
	pe.p.SetOnRemoved(func(id string) { me.mu.Lock(); me.removed = append(me.removed, id); me.mu.Unlock() })
	return me
}

// sawStart is whether the daemon start has been seen in the log: the start is a background process (#12217), so its note in the log may land a moment after the command returned.
func (me *manageEnv) sawStart() bool {
	if b, _ := os.ReadFile(me.tmuxLog); !strings.Contains(string(b), "kill-session") {
		return false // nothing was stopped yet, so no start is coming: no waiting
	}
	for i := 0; i < 60; i++ {
		if b, _ := os.ReadFile(me.tmuxLog); strings.Contains(string(b), "new-session") {
			return true
		}
		time.Sleep(50 * time.Millisecond)
	}
	return false
}

func (me *manageEnv) plan(t *testing.T, action string, extra map[string]any) (int, map[string]any) {
	body := map[string]any{"server_id": "ssh-box", "action": action}
	for k, v := range extra {
		body[k] = v
	}
	return me.do("POST", "/api/servers/provision/plan", body)
}

func (me *manageEnv) connectAndRun(t *testing.T, plan string, run map[string]any, wantRun int) map[string]any {
	_, v := me.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, "connected", v["phase"], "%v", v)
	code, v := me.do("POST", "/api/servers/provision/"+plan+"/run", run)
	require.Equal(t, wantRun, code, "%v", v)
	return v
}

func TestManagePlanValidation(t *testing.T) {
	me := newManageEnv(t)
	_, err := me.e.h.store.Add(context.Background(), "web", "By URL", "http://10.0.0.5:8420", routeSecret, true)
	require.NoError(t, err)
	for name, c := range map[string]struct {
		body map[string]any
		code int
	}{
		"unknown server":    {map[string]any{"server_id": "nope", "action": "stop"}, 404},
		"a url server":      {map[string]any{"server_id": "web", "action": "stop"}, 400},
		"no action":         {map[string]any{"server_id": "ssh-box"}, 400},
		"another action":    {map[string]any{"server_id": "ssh-box", "action": "format"}, 400},
		"a target too":      {map[string]any{"server_id": "ssh-box", "action": "stop", "target": "evil@elsewhere.example.com"}, 400},
		"an alias too":      {map[string]any{"server_id": "ssh-box", "action": "stop", "alias": "x"}, 400},
		"delete with stop":  {map[string]any{"server_id": "ssh-box", "action": "stop", "delete_data": true}, 400},
		"action alone":      {map[string]any{"action": "remove"}, 400},
		"delete_data alone": {map[string]any{"delete_data": true, "target": "user@box.example.com"}, 400},
	} {
		code, v := me.do("POST", "/api/servers/provision/plan", c.body)
		assert.Equal(t, c.code, code, "%s: %v", name, v)
	}
	code, v := me.plan(t, "stop", nil)
	require.Equal(t, 201, code, "%v", v)
	assert.Equal(t, "stop", v["kind"])
	assert.Equal(t, "user@box.example.com:22", v["target"], "the target is the registry's")
	code, v2 := me.plan(t, "remove", nil)
	assert.Equal(t, 201, code, "a plan that never ran is replaced by the next one (task #26559): %v", v2)
}

func TestManageStopKeepsEverythingButTheRunningCoral(t *testing.T) {
	me := newManageEnv(t)
	_, v := me.plan(t, "stop", nil)
	plan := v["plan"].(string)
	me.connectAndRun(t, plan, map[string]any{}, 202) // no terms for a stop
	done := me.waitPhase(t, plan, "done")
	assert.Equal(t, "ok", done["steps"].([]any)[2].(map[string]any)["state"])
	b, _ := os.ReadFile(me.tmuxLog)
	assert.Contains(t, string(b), "kill-session -t =coral-server")
	assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "2.0.9")))
	assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "data", "api_key")))
	_, err := me.e.h.store.Get(context.Background(), "ssh-box")
	assert.NoError(t, err, "a stop removed the server from the list")
}

func TestManageRemoveNeedsTheNameTypedAndKeepsTheDataUnlessAsked(t *testing.T) {
	me := newManageEnv(t)
	_, v := me.plan(t, "remove", nil)
	plan := v["plan"].(string)
	assert.Equal(t, false, v["delete_data"])
	_, st := me.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, "connected", st["phase"])
	for _, body := range []map[string]any{{}, {"confirm": "ssh-other"}, {"confirm": "SSH-BOX"}} {
		code, _ := me.do("POST", "/api/servers/provision/"+plan+"/run", body)
		assert.Equal(t, 400, code, "%v", body)
	}
	_, still := me.do("GET", "/api/servers/provision/"+plan, nil)
	assert.Equal(t, "connected", still["phase"], "a refused remove changed the plan")
	assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "2.0.9")))

	code, _ := me.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"confirm": "ssh-box"})
	require.Equal(t, 202, code)
	me.waitPhase(t, plan, "done")
	assert.False(t, farHas(filepath.Join(me.home, ".coral-server", "2.0.9")), "the release was not deleted")
	assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "data", "api_key")), "the data was deleted without being asked")
	assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "instance-id")))
	_, err := me.e.h.store.Get(context.Background(), "ssh-box")
	assert.ErrorIs(t, err, store.ErrRemoteNotFound)
	me.mu.Lock()
	assert.Equal(t, []string{"ssh-box"}, me.removed, "the resolver was not told")
	me.mu.Unlock()
}

func TestManageRemoveWithDataDeletesTheWholeInstallFolder(t *testing.T) {
	me := newManageEnv(t)
	_, v := me.plan(t, "remove", map[string]any{"delete_data": true})
	plan := v["plan"].(string)
	assert.Equal(t, true, v["delete_data"], "the plan the person confirms says the data goes too")
	me.connectAndRun(t, plan, map[string]any{"confirm": "ssh-box"}, 202)
	me.waitPhase(t, plan, "done")
	assert.False(t, farHas(filepath.Join(me.home, ".coral-server")))
	assert.True(t, farHas(me.home), "more than the install folder was deleted")
}

func TestManageNeverActsOnAComputerThatIsNotTheOneSetUp(t *testing.T) {
	for _, action := range []string{"stop", "remove", "upgrade"} {
		me := newManageEnv(t)
		require.NoError(t, os.WriteFile(filepath.Join(me.home, ".coral-server", "instance-id"), []byte(strings.Repeat("f", 32)+"\n"), 0o600))
		_, v := me.plan(t, action, nil)
		plan := v["plan"].(string)
		_, st := me.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
		require.Equal(t, "connected", st["phase"])
		code, _ := me.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"confirm": "ssh-box", "accept_terms": true, "terms_sha256": terms.EULADigest()})
		require.Equal(t, 202, code, action)
		failed := me.waitPhase(t, plan, "failed")
		assert.Equal(t, "That is not the computer that was set up, so nothing was changed.", failed["error"], action)
		assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "2.0.9")), action)
		b, _ := os.ReadFile(me.tmuxLog)
		assert.NotContains(t, string(b), "kill-session", action)
		_, err := me.e.h.store.Get(context.Background(), "ssh-box")
		assert.NoError(t, err, action)
		assert.Equal(t, 0, me.installs, action)
	}
}

func TestManageUpgradeInstallsRestartsAndChecksTheNewVersion(t *testing.T) {
	me := newManageEnv(t)
	want := config.ReportedVersion()
	_, v := me.plan(t, "upgrade", nil)
	plan := v["plan"].(string)
	_, st := me.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, "connected", st["phase"])
	// an upgrade records the hub's acceptance like a setup, so with no marker for the current terms it does nothing
	me.p.eula = func() (bool, bool) { return true, false }
	code, _ := me.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
	assert.Equal(t, 409, code)
	me.p.eula = func() (bool, bool) { return true, true }

	// after the restart the new release answers
	me.p.checkHealth = func(context.Context, *store.RemoteServer, string) RemoteHealth {
		me.mu.Lock()
		defer me.mu.Unlock()
		if me.sawStart() {
			return RemoteHealth{Status: store.RemoteStatusOnline, Version: want}
		}
		return RemoteHealth{Status: store.RemoteStatusOnline, Version: "0.0.0-a"}
	}
	code, _ = me.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
	require.Equal(t, 202, code)
	done := me.waitPhase(t, plan, "done")
	assert.Equal(t, 1, me.installs)
	b, _ := os.ReadFile(me.tmuxLog)
	assert.Equal(t, 1, strings.Count(string(b), "kill-session"))
	assert.Equal(t, 1, strings.Count(string(b), "new-session"))
	assert.Less(t, strings.Index(string(b), "kill-session"), strings.Index(string(b), "new-session"), "started before it was stopped")
	steps := done["steps"].([]any)
	assert.Equal(t, "ok", steps[4].(map[string]any)["state"])
	assert.Equal(t, "ok", steps[5].(map[string]any)["state"])
	assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "data", "api_key")), "the data was touched")
}

func TestManageUpgradeLeavesARunningCurrentReleaseAlone(t *testing.T) {
	me := newManageEnv(t)
	me.version = config.ReportedVersion()
	_, v := me.plan(t, "upgrade", nil)
	plan := v["plan"].(string)
	me.connectAndRun(t, plan, map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()}, 202)
	done := me.waitPhase(t, plan, "done")
	assert.Equal(t, 0, me.installs, "downloaded and installed a release that is already running")
	b, _ := os.ReadFile(me.tmuxLog)
	assert.Empty(t, string(b), "a session that runs the current release was touched")
	assert.Equal(t, "skipped", done["steps"].([]any)[3].(map[string]any)["state"])
}

func TestManageUpgradeFailsWhenTheNewReleaseDoesNotAnswer(t *testing.T) {
	me := newManageEnv(t) // health keeps saying the old version
	_, v := me.plan(t, "upgrade", nil)
	plan := v["plan"].(string)
	me.connectAndRun(t, plan, map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()}, 202)
	failed := me.waitPhase(t, plan, "failed")
	assert.Equal(t, "The new release was started, but it did not answer as expected.", failed["error"])
}

func farHas(p string) bool { _, err := os.Stat(p); return err == nil }

// A stop that cannot be confirmed leaves everything where it is: remove deletes nothing and keeps the row, upgrade does not restart.
func TestManageNothingIsDeletedOrRestartedWhenTheStopIsNotConfirmed(t *testing.T) {
	defer sshprov.SetStopTimingForTest(200*time.Millisecond, 20*time.Millisecond)()
	for _, action := range []string{"remove", "upgrade"} {
		me := newManageEnv(t)
		require.NoError(t, os.WriteFile(filepath.Join(me.dir, "stuck"), nil, 0o600))
		_, v := me.plan(t, action, map[string]any{"delete_data": action == "remove"})
		plan := v["plan"].(string)
		me.connectAndRun(t, plan, map[string]any{"confirm": "ssh-box", "accept_terms": true, "terms_sha256": terms.EULADigest()}, 202)
		failed := me.waitPhase(t, plan, "failed")
		assert.Contains(t, failed["error"], "did not stop", action)
		assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "2.0.9")), action+": a release was deleted")
		assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "data", "api_key")), action+": the data was deleted")
		assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "instance-id")), action)
		_, err := me.e.h.store.Get(context.Background(), "ssh-box")
		assert.NoError(t, err, action+": the row was dropped")
		b, _ := os.ReadFile(me.tmuxLog)
		assert.NotContains(t, string(b), "new-session", action+": a new session was started")
		me.mu.Lock()
		assert.Empty(t, me.removed, action)
		me.mu.Unlock()
	}
}

// An upgrade gives a computer set up before the owner stamp existed its secret, once, and never rotates one it holds (#11378).
func TestManageUpgradeGivesAnOlderComputerItsOwnerSecretOnceAndNeverRotatesIt(t *testing.T) {
	me := newManageEnv(t)
	want := config.ReportedVersion()
	me.p.checkHealth = func(context.Context, *store.RemoteServer, string) RemoteHealth {
		if me.sawStart() {
			return RemoteHealth{Status: store.RemoteStatusOnline, Version: want}
		}
		return RemoteHealth{Status: store.RemoteStatusOnline, Version: "0.0.0-a"}
	}
	run := func() {
		_, v := me.plan(t, "upgrade", nil)
		plan := v["plan"].(string)
		me.connectAndRun(t, plan, map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()}, 202)
		me.waitPhase(t, plan, "done")
		me.do("DELETE", "/api/servers/provision/"+plan, nil) // a finished plan holds its server until it is dropped or expires
	}
	run()
	require.Len(t, me.ownerGiven, 1)
	first, ok, err := me.e.h.store.OwnerSecret(context.Background(), "ssh-box")
	require.NoError(t, err)
	require.True(t, ok)
	assert.Equal(t, me.ownerGiven[0], first)
	// a second upgrade (the tmux log now has a session, health says the new version at once) installs nothing and keeps the secret
	_ = os.Remove(me.tmuxLog)
	run()
	assert.Len(t, me.ownerGiven, 1, "an upgrade rotated a secret the hub already held")
	again, _, _ := me.e.h.store.OwnerSecret(context.Background(), "ssh-box")
	assert.Equal(t, first, again)
}

// An upgrade whose restart finds 8420 held by another user's Coral fails with the sentence that names the port (QA Engineer's gap on #11429): this user's Coral was stopped, so nothing is deleted, and no
// new session is started.
func TestManageUpgradeNamesPort8420WhenAnotherHoldsItAndStartsNothing(t *testing.T) {
	defer sshprov.SetStopTimingForTest(200*time.Millisecond, 20*time.Millisecond)()
	me := newManageEnv(t)
	require.NoError(t, os.WriteFile(filepath.Join(me.dir, "portheld"), nil, 0o600))
	_, v := me.plan(t, "upgrade", nil)
	plan := v["plan"].(string)
	me.connectAndRun(t, plan, map[string]any{}, 202)
	failed := me.waitPhase(t, plan, "failed")
	assert.Equal(t, portInUseSentence, failed["error"])
	b, _ := os.ReadFile(me.tmuxLog)
	assert.Contains(t, string(b), "kill-session", "this user's Coral was stopped first")
	assert.NotContains(t, string(b), "new-session", "and nothing was started over the other user's Coral")
	assert.True(t, farHas(filepath.Join(me.home, ".coral-server", "data", "api_key")), "the data was not touched")
}

// An upgrade shows the computer's version beside this hub's (#12217) and refuses to put this hub's OLDER release over a newer one unless the person allows it; nothing is stopped or installed by the refusal.
func TestManageUpgradeRefusesADowngradeUnlessAllowed(t *testing.T) {
	// this hub's version is set here, not assumed from the tests that ran before (other tests in the package change config.Version): a hub that reads as 99.0.0 or newer, or as unreadable, would plan no downgrade (v2.0.35's go-tests, 61fb4fec5)
	prev := config.Version
	config.Version = "2.0.35"
	t.Cleanup(func() { config.Version = prev })
	me := newManageEnv(t)
	hub := config.ReportedVersion()
	me.p.eula = func() (bool, bool) { return true, true }
	newer := "99.0.0"
	me.p.checkHealth = func(context.Context, *store.RemoteServer, string) RemoteHealth {
		me.mu.Lock()
		defer me.mu.Unlock()
		if me.sawStart() {
			return RemoteHealth{Status: store.RemoteStatusOnline, Version: hub}
		}
		return RemoteHealth{Status: store.RemoteStatusOnline, Version: newer}
	}
	code, v := me.plan(t, "upgrade", nil)
	require.Equal(t, 201, code, "%v", v)
	assert.Equal(t, hub, v["hub_version"])
	assert.Equal(t, newer, v["remote_version"], "the computer's version is on the plan, before anything runs")
	assert.Equal(t, true, v["downgrade"])
	plan := v["plan"].(string)
	me.connectAndRun(t, plan, map[string]any{}, 202)
	failed := me.waitPhase(t, plan, "failed")
	assert.Contains(t, failed["error"], "newer Coral than this hub (99.0.0")
	assert.Zero(t, me.installs, "nothing was installed")
	if b, _ := os.ReadFile(me.tmuxLog); strings.Contains(string(b), "kill-session") || strings.Contains(string(b), "new-session") {
		t.Errorf("a refused downgrade stopped or started Coral:\n%s", b)
	}

	// allowed by the person, in the run request: it goes ahead
	code, _ = me.do("DELETE", "/api/servers/provision/"+plan, nil)
	require.Equal(t, 200, code)
	code, v = me.plan(t, "upgrade", nil)
	require.Equal(t, 201, code, "%v", v)
	plan = v["plan"].(string)
	me.connectAndRun(t, plan, map[string]any{"allow_downgrade": true}, 202)
	me.waitPhase(t, plan, "done")
	assert.Equal(t, 1, me.installs)

	// the flag means nothing on a plan that is not an upgrade, and an unreadable or equal version is not a downgrade
	assert.False(t, remoteIsNewer("", hub))
	assert.False(t, remoteIsNewer(hub, hub))
	assert.False(t, remoteIsNewer("not a version", hub))
	assert.True(t, remoteIsNewer("99.0.0", "2.0.33"))
	// build metadata ("+relaunchfixture", a commit) does not change which release it is (semver ignores it): a hub or a computer carrying it is still compared, so a downgrade is still refused (v2.0.35's go-tests, relaunchfixture build)
	assert.True(t, remoteIsNewer("99.0.0", "2.0.35+relaunchfixture"), "a hub with a build flavor still sees a newer computer")
	assert.True(t, remoteIsNewer("99.0.0+relaunchfixture", "2.0.35"), "and a computer with one")
	assert.False(t, remoteIsNewer("2.0.35+relaunchfixture", "2.0.35"), "the same release with metadata is not newer")
	assert.Equal(t, "2.0.35+relaunchfixture", cleanVersionText("2.0.35+relaunchfixture"), "a plain release with build metadata is shown as it is")
	assert.Equal(t, "", cleanVersionText("2.0.35+<b>"))
	// what follows the plus is semver's [0-9A-Za-z.-] and nothing else, and not empty: a zero-width space, an escape, a bidi override or a second plus does not reach the page (Security's SHOULD)
	for _, bad := range []string{"2.0.35+a\u200bb", "2.0.35+a\x1b[31m", "2.0.35+a\u202eb", "2.0.35+a+b", "2.0.35+", "2.0.35+a_b"} {
		assert.Equal(t, "", cleanVersionText(bad), "%q", bad)
	}
	assert.Equal(t, "2.0.35+abc1234.dirty-1", cleanVersionText("2.0.35+abc1234.dirty-1"))
	assert.Equal(t, "", cleanVersionText("2.0.33 <script>"))
	assert.Equal(t, "2.0.33", cleanVersionText("2.0.33"))
}

// Before the person presses Upgrade the page is told whether that computer's agents survive the restart (#12233): the backend recorded there, or tmux where it is installed and nothing was recorded (a
// server set up before the choice existed).
func TestManageUpgradePlanSaysWhetherTheAgentsSurviveTheRestart(t *testing.T) {
	for name, c := range map[string]struct {
		recorded string
		want     bool
	}{"pty recorded": {"pty", false}, "tmux recorded": {"tmux", true}, "nothing recorded, tmux installed": {"", true}} {
		me := newManageEnv(t)
		if c.recorded != "" {
			require.NoError(t, os.WriteFile(filepath.Join(me.home, ".coral-server", "backend"), []byte(c.recorded), 0o600))
		}
		_, v := me.plan(t, "upgrade", nil)
		plan := v["plan"].(string)
		assert.NotContains(t, v, "agents_survive", name+": not known before it connects")
		_, v = me.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
		require.Equal(t, "connected", v["phase"], "%s: %v", name, v)
		assert.Equal(t, c.want, v["agents_survive"], name)
	}
}

// #12263: a plan that is Done holds nothing: the next Upgrade, Stop or Remove for that server starts at once, with no hub restart and no Close.
func TestAFinishedPlanDoesNotHoldTheServersLock(t *testing.T) {
	me := newManageEnv(t)
	_, v := me.plan(t, "stop", nil)
	first := v["plan"].(string)
	me.connectAndRun(t, first, map[string]any{}, 202)
	me.waitPhase(t, first, "done")
	code, v := me.plan(t, "upgrade", nil)
	require.Equal(t, 201, code, "a Done plan is not in the way: %v", v)
	assert.Equal(t, "upgrade", v["kind"])
}

// Task #26559 (the Operator: "something is already in progress for that server" under a setup that had failed): a plan that FAILED holds nothing either; its page says "You can start again", and
// starting again works at once, not 15 minutes later.
func TestAFailedPlanDoesNotHoldTheServer(t *testing.T) {
	me := newManageEnv(t) // health keeps the old version, so the upgrade fails at its check
	_, v := me.plan(t, "upgrade", nil)
	plan := v["plan"].(string)
	me.connectAndRun(t, plan, map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()}, 202)
	me.waitPhase(t, plan, "failed")
	code, v := me.plan(t, "upgrade", nil)
	require.Equal(t, 201, code, "a failed plan is not in the way: %v", v)
}

// Task #26559: a plan that was made and never run (the tab was closed, the dialog left, the page refreshed) does not lock the computer: the next plan for it replaces it, at each waiting phase. The
// old plan is gone: its connect and run find no such setup, so it can never act after the new one was made.
func TestAPlanThatNeverRanIsReplacedByTheNextOne(t *testing.T) {
	for _, upTo := range []string{"planned", "connected"} {
		t.Run(upTo, func(t *testing.T) {
			me := newManageEnv(t)
			_, v := me.plan(t, "stop", nil)
			old := v["plan"].(string)
			if upTo == "connected" {
				_, st := me.do("POST", "/api/servers/provision/"+old+"/connect", nil)
				require.Equal(t, "connected", st["phase"])
			}
			code, v := me.plan(t, "upgrade", nil)
			require.Equal(t, 201, code, "a plan left at %s is replaced: %v", upTo, v)
			code, _ = me.do("GET", "/api/servers/provision/"+old, nil)
			assert.Equal(t, 404, code, "the replaced plan is gone")
			code, _ = me.do("POST", "/api/servers/provision/"+old+"/connect", nil)
			assert.Equal(t, 404, code, "the replaced plan cannot connect")
			code, _ = me.do("POST", "/api/servers/provision/"+old+"/run", map[string]any{})
			assert.Equal(t, 404, code, "the replaced plan cannot run")
			b, _ := os.ReadFile(me.tmuxLog)
			assert.Empty(t, string(b), "nothing was stopped")
		})
	}
}

// Task #26559: a plan that IS acting on the computer holds it, and the 409 names it (its id, action, phase and start), so the page can show what is happening with a way to watch it and Cancel. A
// Cancel frees the computer at once.
func TestAPlanActingOnTheComputerIsNamedInTheConflict(t *testing.T) {
	me := newManageEnv(t)
	release := make(chan struct{})
	t.Cleanup(func() {
		select {
		case <-release:
		default:
			close(release)
		}
	})
	me.p.install = func(ctx context.Context, p *provisionPlan, _ sshprov.Arch) error {
		select { // the install is under way until the test lets it go, or the plan is cancelled
		case <-release:
		case <-ctx.Done():
			return ctx.Err()
		}
		p.setStep("install", stepOK, "Installed.")
		return nil
	}
	before := time.Now().UTC().Add(-time.Second)
	_, v := me.plan(t, "upgrade", nil)
	plan := v["plan"].(string)
	me.connectAndRun(t, plan, map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()}, 202)
	code, busy := me.plan(t, "upgrade", nil)
	require.Equal(t, 409, code, "%v", busy)
	assert.Equal(t, "in_progress", busy["code"])
	assert.Equal(t, plan, busy["plan"])
	assert.Equal(t, "upgrade", busy["kind"])
	assert.Equal(t, "running", busy["phase"])
	assert.Equal(t, "Coral is already doing something on this computer.", busy["error"])
	started, err := time.Parse(time.RFC3339, busy["started"].(string))
	require.NoError(t, err)
	assert.False(t, started.Before(before), "started is when the plan was made")
	code, _ = me.do("DELETE", "/api/servers/provision/"+plan, nil)
	require.Equal(t, 200, code)
	code, v = me.plan(t, "upgrade", nil)
	require.Equal(t, 201, code, "a cancelled plan frees the computer: %v", v)
}

// Task #26559 (a user on v2.1.46: "Devbox stuck in a state where it cannot be started after trying to start Coral and failing ... Clicking Stop Coral gives the same error"): Stop Coral and Remove are
// always the way out. A start that failed holds nothing; one that is stuck (the far Coral never answers) is cancelled by the Stop or Remove, whose own run waits for it to end and then does its job.
func TestStopAndRemoveAreAlwaysTheWayOut(t *testing.T) {
	for _, c := range []struct {
		name, action string
		stuck        bool
		run          map[string]any
	}{
		{"a failed start, then Stop", "stop", false, map[string]any{}},
		{"a stuck start, then Stop", "stop", true, map[string]any{}},
		{"a stuck start, then Remove", "remove", true, map[string]any{"confirm": "ssh-box"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			me := newManageEnv(t)
			var hmu sync.Mutex
			stuck, cancelled := c.stuck, false
			waiting := make(chan struct{}) // closed when the start is waiting for an answer that never comes
			me.p.checkHealth = func(ctx context.Context, _ *store.RemoteServer, _ string) RemoteHealth {
				hmu.Lock()
				s := stuck
				hmu.Unlock()
				if s { // the far Coral never answers until the run that asks is cancelled
					close(waiting)
					<-ctx.Done()
					hmu.Lock()
					stuck, cancelled = false, true
					hmu.Unlock()
				}
				return RemoteHealth{Status: store.RemoteStatusUnreachable}
			}
			if !c.stuck {
				require.NoError(t, os.WriteFile(filepath.Join(me.dir, "startexit"), []byte("1"), 0o600)) // the start command fails
			}
			_, v := me.plan(t, "start", nil)
			start := v["plan"].(string)
			me.connectAndRun(t, start, map[string]any{}, 202)
			if c.stuck {
				select {
				case <-waiting:
				case <-time.After(10 * time.Second):
					t.Fatal("the start never asked whether Coral answers")
				}
			} else {
				me.waitPhase(t, start, "failed")
			}
			code, v := me.plan(t, c.action, nil)
			require.Equal(t, 201, code, "%s is the way out: %v", c.action, v)
			if c.stuck {
				code, _ = me.do("GET", "/api/servers/provision/"+start, nil)
				assert.Equal(t, 404, code, "the stuck start was cancelled")
			}
			me.connectAndRun(t, v["plan"].(string), c.run, 202)
			me.waitPhase(t, v["plan"].(string), "done")
			hmu.Lock()
			defer hmu.Unlock()
			assert.Equal(t, c.stuck, cancelled, "the stuck start's run was cancelled")
		})
	}
}

// #12263 (Security): deleting the data never removes a link or a folder that is not a Coral's: the step fails in its own words, nothing is deleted, and the server stays on the hub's list.
func TestManageRemoveWithDataRefusesAFolderThatIsALinkOrNotOurs(t *testing.T) {
	for name, c := range map[string]struct {
		setup func(me *manageEnv) string
		said  string
	}{
		"a link": {func(me *manageEnv) string {
			install := filepath.Join(me.home, ".coral-server")
			target := filepath.Join(me.home, "elsewhere")
			require.NoError(t, os.Rename(install, target))
			require.NoError(t, os.Symlink(target, install))
			return filepath.Join(target, "data", "api_key")
		}, "nothing was deleted"},
		// with no instance id the identity check stops the plan before anything is stopped or deleted; the guard in the command itself is sshprov's own test
		"a folder with no instance id": {func(me *manageEnv) string {
			require.NoError(t, os.Remove(filepath.Join(me.home, ".coral-server", "instance-id")))
			return filepath.Join(me.home, ".coral-server", "data", "api_key")
		}, "nothing was changed"},
	} {
		t.Run(name, func(t *testing.T) {
			me := newManageEnv(t)
			kept := c.setup(me)
			_, v := me.plan(t, "remove", map[string]any{"delete_data": true})
			plan := v["plan"].(string)
			me.connectAndRun(t, plan, map[string]any{"confirm": "ssh-box"}, 202)
			failed := me.waitPhase(t, plan, "failed")
			assert.Contains(t, fmt.Sprint(failed["steps"]), c.said, "its own words, not the CLI's")
			assert.True(t, farHas(kept), "the data is still there")
			_, err := me.e.h.store.Get(context.Background(), "ssh-box")
			assert.NoError(t, err, "and the server is still on the list")
		})
	}
}

// A page that was left, refreshed or opened in another tab finds the setup its computer has (#12372): the list names the plans that are running or just finished, by computer, and nothing else.
func TestProvisionListFindsTheManagePlanOfAComputerOnceItRuns(t *testing.T) {
	me := newManageEnv(t)
	list := func() []any {
		code, v := me.do("GET", "/api/servers/provision", nil)
		require.Equal(t, 200, code, "%v", v)
		return v["plans"].([]any)
	}
	assert.Empty(t, list(), "nothing yet")
	_, v := me.plan(t, "stop", nil)
	plan := v["plan"].(string)
	assert.Empty(t, list(), "a plan that is only shown is not listed: nothing is happening to that computer")
	me.connectAndRun(t, plan, map[string]any{}, 202)
	me.waitPhase(t, plan, "done")
	rows := list()
	require.Len(t, rows, 1, "a finished plan is listed until it is dismissed or expires")
	row := rows[0].(map[string]any)
	assert.Equal(t, plan, row["plan"])
	assert.Equal(t, "ssh-box", row["server_id"])
	assert.Equal(t, "stop", row["kind"])
	assert.Equal(t, "done", row["phase"])
	assert.NotContains(t, row, "steps", "a short row: the plan itself has the steps")
	code, _ := me.do("DELETE", "/api/servers/provision/"+plan, nil)
	require.Equal(t, 200, code)
	assert.Empty(t, list(), "dismissed")
}

// QA's shapes of the list (#12372): a first-time Set up plan has no registered computer and is not listed, a failed plan is (its page says "did not finish"), two plans come in the order they started, and a plan past its
// lifetime is gone.
func TestProvisionListShapes(t *testing.T) {
	me := newManageEnv(t)
	now := time.Now()
	add := func(id, serverID, kind, phase string, started time.Time) {
		me.p.mu.Lock()
		defer me.p.mu.Unlock()
		me.p.plans[id] = &provisionPlan{ID: id, ServerID: serverID, Kind: kind, phase: phase, created: started}
	}
	add("setup", "", kindSetup, phaseRunning, now.Add(-time.Minute))        // no computer registered yet
	add("later", "ssh-box", kindStop, phaseFailed, now.Add(-2*time.Minute)) // started after "earlier"
	add("earlier", "ssh-two", kindUpgrade, phaseRunning, now.Add(-3*time.Minute))
	add("stale", "ssh-box", kindRemove, phaseDone, now.Add(-provisionTTL-time.Minute))
	add("shown", "ssh-box", kindStop, phasePlanned, now)
	// These plans are made up: nothing runs them, so a "running" one would never finish and the cleanup's quiesce (up to 30 s) would wait for it: this test took 30 s of the package's 800 (#16223).
	t.Cleanup(func() {
		me.p.mu.Lock()
		clear(me.p.plans)
		me.p.mu.Unlock()
	})
	code, v := me.do("GET", "/api/servers/provision", nil)
	require.Equal(t, 200, code, "%v", v)
	var got []string
	for _, r := range v["plans"].([]any) {
		row := r.(map[string]any)
		got = append(got, row["plan"].(string)+":"+row["phase"].(string))
	}
	assert.Equal(t, []string{"earlier:running", "later:failed"}, got, "a failed plan is listed, the two are in start order, and the setup, the stale and the only-shown plans are not")
}
