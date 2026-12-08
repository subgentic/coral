"""Driver for run_release_flow.sh (#25155): releases set themselves up and move correctly, through the public API and the real coral-board CLI.

A merge queue with release_branch release/{version} watches a temp git repo (with a bare remote). Cycle k walks release v9.9.k: tasks are approved, release/v9.9.k is pushed (a batch opens), approved changes are
cherry-picked onto it (they join the batch and get target_release), the tag is cut (the batch lands and every task shows shipped_in). Cycle k also walks scenario k (modulo 5, from 1):
  1 a plain release, plus a task planned for it after its tag (planned v9.9.1)
  2 that task is picked on the next release: planned v9.9.1, shipped v9.9.2; a pick rewritten by hand is "not found in a release" (JSON release_state, task show, still in the Merges view) until mark-landed
  3 a task sent back is not pulled in by its plan
  4 a batch a person failed is left alone (nothing joins it, nothing closes it); the late task is "not found in a release" after its tag and joins the batch of the release after (cycle 5), approved before two tags
  5 -rc and -dev tags never set shipped_in
The server is restarted in the middle of the middle cycle, between the picks and the tag; its state must be the same after it."""
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

url, folder, suffix, backend, home, cycles, start_script = sys.argv[1:8]
cycles = int(cycles)
root = Path(folder)
repo = root / "work" / "repo"
remote = root / "work" / "remote.git"
cookies = []
for line in (root / "cookies.txt").read_text().splitlines():
    line = line.removeprefix("#HttpOnly_")
    if line and not line.startswith("#"):
        f = line.split("\t")
        if len(f) == 7 and f[5].startswith("coral_session"):
            cookies.append(f[5] + "=" + f[6])
cookie = "; ".join(cookies)
assert cookie, "private login did not create a cookie"
passed = failed = 0
agents = {}
board = ""
queue = 0


def check(label, condition):
    global passed, failed
    if not condition:
        failed += 1
        print("[release-flow] FAIL: " + label, flush=True)
        raise AssertionError(label)
    passed += 1
    print("[release-flow] PASS: " + label, flush=True)


def api(method, path, body=None, expected=(200,)):
    req = urllib.request.Request(url + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", "Cookie": cookie, "Origin": url, "Sec-Fetch-Site": "same-origin"})
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            code, data = response.status, response.read()
    except urllib.error.HTTPError as error:
        code, data = error.code, error.read()
    value = json.loads(data)
    assert code in expected, f"{method} {path}: HTTP {code}: {value}"
    return value


def agent_env(role):
    agent = agents[role]
    env = dict(os.environ, HOME=home, USERPROFILE=home, CORAL_URL=url, CORAL_TELEMETRY_DISABLED="1", CORAL_SESSION_NAME=agent["session_name"],
               CORAL_SUBSCRIBER_ID=role, CORAL_SESSION_TOKEN=agent["token"])
    for name in ("TMUX", "TMUX_PANE", "CORAL_PORT", "CORAL_SESSION_AUTH_FILE"):
        env.pop(name, None)
    return env


def cli(role, *args, ok=True):
    r = subprocess.run([str(root / ("coral-board" + suffix)), *map(str, args)], env=agent_env(role), capture_output=True, text=True, timeout=30)
    if ok:
        assert r.returncode == 0, f"CLI {' '.join(map(str, args))}: {r.stderr or r.stdout}"
        return r.stdout
    return r


def git(*args, check_ok=True, env=None):
    r = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=30, env=dict(os.environ, **(env or {})))
    if check_ok:
        assert r.returncode == 0, f"git {' '.join(args)}: {r.stderr}"
    return r.stdout.strip()


def wait_for(label, fn, timeout=30):
    """A step Coral takes by itself (its pass runs every second): poll for the state, fail at the deadline."""
    end = time.monotonic() + timeout
    last = None
    while True:
        try:
            last = fn()
        except Exception as error:  # a read in the middle of a restart
            last = error
        if last is True:
            check(label, True)
            return
        if time.monotonic() > end:
            check(label + f" (last: {last!r})", False)
        time.sleep(0.4)


def settle():
    """Several of Coral's passes: used before asserting that it left something alone (after something it did, so its pass has seen the change)."""
    time.sleep(3.5)


def ident(text, kind):
    found = re.search(r"(?:Created )?" + kind + r" #(\d+)", text)
    assert found, f"missing {kind} id in CLI output: {text}"
    return int(found[1])


def task(tid):
    return api("GET", f"/api/board/{board}/tasks/{tid}")


def merges():
    return api("GET", f"/api/merges?queue={queue}")


def batch_of(release):
    got = [b for b in merges()["queue"]["batches"] if b["release"] == release]
    return got[-1] if got else None


def row(tid):
    return next((r for r in merges()["rows"] if r["task_id"] == tid), None)


def snapshot(tids):
    out = {}
    for t in tids:
        v = task(t)
        out[t] = (v.get("target_release", ""), v.get("shipped_in", ""))
    return out, {b["release"]: (b["state"], tuple(b["task_ids"])) for b in merges()["queue"]["batches"]}


counter = [0]
patches = {}


def approved(title, plan=None, off="main", patch=False):
    """A task with its own commit on its own branch off main, filed, claimed, submitted at that commit, reviewed and approved: the real flow through the CLI."""
    counter[0] += 1
    n = counter[0]
    side = f"task-{n}"
    git("checkout", "-q", "-b", side, off)
    (repo / f"f{n}.txt").write_text(f"change {n}: {title}\n")
    git("add", "-A")
    git("-c", "user.name=Dev", "-c", "user.email=dev@example.invalid", "commit", "-q", "-m", f"{title} (change {n})")
    head = git("rev-parse", "HEAD")
    git("checkout", "-q", "main")
    # the approved change lands on main (a merge commit: main moves on, the release branch cut before it does not have it); the release gets it by a pick
    git("-c", "user.name=Dev", "-c", "user.email=dev@example.invalid", "merge", "-q", "--no-ff", "-m", f"land {side}", side)
    tid = ident(cli("Orchestrator", "task", "add", title, "--assignee", "Worker"), "Task")
    if plan:
        cli("Orchestrator", "task", "target-release", tid, plan)
    cli("Worker", "task", "claim", tid)
    more = []
    if patch:  # a patch row: what mark-landed names (its digest) once the change landed under a rewritten commit
        text = git("format-patch", "--stdout", "-1", head) + "\n"
        digest = hashlib.sha256(text.encode()).hexdigest()
        manifest = root / f"patch-{tid}.json"
        manifest.write_text(json.dumps([{"name": f"task-{tid}.patch", "kind": "patch", "content": text, "digest": "sha256:" + digest, "revision": head}]))
        more = ["--artifacts", manifest]
        patches[tid] = "sha256:" + digest
    cli("Worker", "task", "submit-review", tid, "--head", head, "--reason", "review pending", *more,
        "--message", "done\nok  \tgithub.com/example/release-flow\t0.1s")
    out = cli("Orchestrator", "task", "review", tid, "--to", "Tester")
    cli("Tester", "task", "approve", tid)
    assert task(tid)["status"] in ("completed", "approved"), task(tid)["status"]
    return tid, head, side


def pick(release, head, edit=False):
    """The change onto the release branch under a new commit (a cherry-pick); edit=True rewrites it by hand, so its patch is no longer the approved one."""
    git("checkout", "-q", f"release/{release}")
    env = {"GIT_COMMITTER_NAME": "Picker", "GIT_COMMITTER_EMAIL": "pick@example.invalid"}  # the pick's message is its own, so its SHA is never the approved one
    git("cherry-pick", "-n", head, env=env)
    if edit:
        with open(repo / "rewritten.txt", "a") as f:
            f.write("changed by hand\n")
        git("add", "-A")
    git("-c", "user.name=Picker", "-c", "user.email=pick@example.invalid", "commit", "-q", "-m", "pick", env=env)
    new = git("rev-parse", "HEAD")
    git("checkout", "-q", "main")
    assert new != head
    return new


def merge_in(release, side):
    git("checkout", "-q", f"release/{release}")
    git("-c", "user.name=Picker", "-c", "user.email=pick@example.invalid", "merge", "-q", "--no-ff", "-m", f"merge {side}", side)
    git("checkout", "-q", "main")


def push(*refs):
    git("push", "-q", "origin", *refs)


def tag(name, release):
    git("-c", "user.name=Rel", "-c", "user.email=rel@example.invalid", "tag", "-a", "-m", name, name, f"release/{release}")
    push(name)


def restart_server():
    pid = int((root / "server.pid").read_text())
    os.kill(pid, 15)
    for _ in range(100):
        try:
            os.kill(pid, 0)
        except OSError:
            break
        time.sleep(0.2)
    subprocess.Popen(["bash", start_script], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    wait_for("the server is back after the restart", lambda: api("GET", "/api/health") is not None, 40)


def cycle(k):
    global queue
    r = f"v9.9.{k}"
    scenario = (k - 1) % 5 + 1
    t0 = time.monotonic()
    print(f"[release-flow] --- cycle {k}: release {r}, scenario {scenario} ---", flush=True)
    base = carried.pop("base", None) or git("rev-parse", "main")  # the release branch is cut from main as it was before the late task of the last cycle landed: the changes approved below land on main after it
    a, ah, _ = approved(f"A {r}", off=base)
    b, bh, _ = approved(f"B {r}", off=base)
    m, _, mside = approved(f"M merged {r}", off=base)
    c, ch, _ = approved(f"C next {r}", plan="next", off=base)
    check(f"{r}: a task planned 'next' before any release batch is open stays 'next'", task(c)["target_release"] == "next")
    check(f"{r}: nothing is planned or shipped for a task Coral has not met on a branch", task(a).get("target_release", "") == "" and task(a).get("shipped_in", "") == "")
    git("branch", f"release/{r}", base)
    push("main", f"release/{r}")
    wait_for(f"{r}: pushing release/{r} opens a batch for {r}", lambda: (batch_of(r) or {}).get("state") == "building")
    bt = batch_of(r)
    check(f"{r}: the batch names the release branch release/{r}", bt["branch"] == f"release/{r}")
    wait_for(f"{r}: 'next' resolves to {r} and the task joins the open batch", lambda: task(c)["target_release"] == r and c in batch_of(r)["task_ids"])
    d, dh, _ = approved(f"D next {r}", plan="next", off=base)
    wait_for(f"{r}: a task planned 'next' and approved while the batch is open resolves to {r} and joins", lambda: task(d)["target_release"] == r and d in batch_of(r)["task_ids"])
    extra = {}
    if scenario == 4:  # a person fails the batch: Coral leaves it, and what is picked after, alone
        cli("Orchestrator", "merges", "batch", "tested", queue, bt["number"], "--head", base, "--result", "fail")
        check(f"{r}: a person's fail is recorded", batch_of(r)["state"] == "failed")
    if scenario == 3:
        s, sh, _ = approved(f"S sent back {r}", plan=r, off=base)
        cli("Orchestrator", "task", "send-back", s, "--note", "not ready for this release")
        extra["s"] = (s, sh)
    if scenario == 2:
        y, yh, _ = approved(f"Y rewritten {r}", off=base, patch=True)
        extra["y"] = (y, yh)
    if scenario == 2 and "x" in carried:
        pass
    # the picks: cherry-picks under new SHAs, one change merged as it is
    for tid, head in ((a, ah), (b, bh), (c, ch), (d, dh)):
        new = pick(r, head)
    merge_in(r, mside)
    carry = [] if scenario == 4 else carried.get("x", [])  # a batch a person failed takes nothing: the late task waits for the next release
    for tid, head in carry:
        pick(r, head)
    if "s" in extra:
        pick(r, extra["s"][1])
    if "y" in extra:
        time.sleep(1.2)  # git dates a commit to the second: the rewritten pick (what the tag will point at) must be later than Y's approval, as a real release always is, or Y reads as approved after its tag
        extra["y_new"] = pick(r, extra["y"][1], edit=True)
    push(f"release/{r}")
    joined = [a, b, m, c, d] + [t for t, _ in carry]
    if scenario == 4:
        settle()
        check(f"{r}: nothing joins a batch a person failed", all(t not in batch_of(r)["task_ids"] for t in (a, b, m)) and batch_of(r)["state"] == "failed")
    else:
        wait_for(f"{r}: every approved change picked onto the branch (a cherry-pick, a merge) joins the batch", lambda: set(joined) <= set(batch_of(r)["task_ids"]))
        for t in joined:
            check(f"{r}: task #{t} is planned for {r}" if t not in [x for x, _ in carry] else f"{r}: carried task #{t} keeps its plan {carried['plan']} and joins {r}",
                  task(t)["target_release"] == (carried["plan"] if t in [x for x, _ in carry] else r))
        check(f"{r}: a pick is found by its patch (same_patch), a merged change by ancestry" + f" {json.dumps({k_: v for k_, v in (row(a) or {}).items() if k_ in ('stage', 'stage_match', 'stage_note', 'stage_error', 'landed', 'release')})}", (row(a) or {}).get("stage_match", {}).get("how") == "same_patch"
              and (row(m) or {}).get("stage_match", {}).get("how") == "ancestor")
    check(f"{r}: nothing is shipped before the tag", all(task(t).get("shipped_in", "") == "" for t in joined))
    if "s" in extra:
        settle()
        check(f"{r}: a task sent back is not pulled in by its plan or its pick", extra["s"][0] not in batch_of(r)["task_ids"])
    if scenario == 5:  # prerelease tags never ship anything
        tag(f"{r}-rc1", r)
        tag(f"{r}-dev", r)
        settle()
        check(f"{r}: -rc and -dev tags set no shipped_in and do not close the batch", all(task(t).get("shipped_in", "") == "" for t in joined) and batch_of(r)["state"] == "building")
    if k == (cycles + 1) // 2:
        settle()  # let the once-a-second pass finish what it is doing, so the snapshot before the restart is a resting state (a pass that landed between the two snapshots read as a change the restart made)
        before = snapshot(joined)
        restart_server()
        settle()
        after = snapshot(joined)
        check(f"{r}: after a server restart every plan, batch and task is as it was" + ("" if after == before else f" before={before} after={after}"), after == before)
    tag(r, r)
    if scenario == 4:
        settle()
        check(f"{r}: the tag does not close or fill a batch a person failed", batch_of(r)["state"] == "failed")
        check(f"{r}: shipped_in still follows git: every pick and the merge is found in the tag (same patch, ancestry), in a batch or not "
              f"{[(t, task(t).get('shipped_in')) for t in (m, a, b, c, d)]}",
              all(task(t).get("shipped_in") == r for t in (m, a, b, c, d)))
    else:
        wait_for(f"{r}: tagging {r} closes the batch as landed", lambda: batch_of(r)["state"] == "landed" or (batch_of(r)["state"], batch_of(r)["note"], batch_of(r)["task_ids"]))
        for t in joined:
            wait_for(f"{r}: task #{t} shows shipped_in {r}", lambda t=t: task(t).get("shipped_in") == r)
        how = {t: (row(t) or {}).get("stage_match", {}).get("how") for t in joined}
        check(f"{r}: the rule that matched stays on the row: same_patch for the picks, ancestor for the merge {how}", all(how[t] == "same_patch" for t in joined if t != m) and how[m] == "ancestor")
        # #25225: once the tag exists the view has one group for the release: every pick, a cherry-pick or a merge, is Released in it, and no 'planned' group for a tagged release is left
        wait_for(f"{r}: the Merges view shows every pick of {r} as Released in {r}, not Waiting",
                 lambda: all(((row(t) or {}).get("release") or {}).get("state") == "released" and (row(t) or {}).get("release", {}).get("version") == r for t in joined)
                 or json.dumps([(t, (row(t) or {}).get("release")) for t in joined]))
        groups = merges()["releases"]
        check(f"{r}: no 'planned' group is left for the tagged release {r} " + json.dumps([(g["state"], g["version"], g["count"]) for g in groups]),
              not any(g["state"] == "planned" and g["version"] == r for g in groups) and any(g["state"] == "released" and g["version"] == r for g in groups))
    if carry:
        for t, _ in carried["x"]:
            check(f"{r}: the carried task #{t} (approved before two tags) is planned {carried['plan']}, shipped {r}, and no longer 'not found'", task(t)["target_release"] == carried["plan"] and task(t)["shipped_in"] == r and not task(t).get("release_state"))
        del carried["x"]
    if "y" in extra:
        y, yh = extra["y"]
        settle()
        check(f"{r}: a pick rewritten by hand is not found in a release: shipped_in stays empty", task(y).get("shipped_in", "") == "" and y not in batch_of(r)["task_ids"])
        wait_for(f"{r}: the rewritten pick is marked 'not found in a release' (release_state not_found)", lambda: task(y).get("release_state") == "not_found" or task(y).get("release_state", ""))
        shown = cli("Orchestrator", "task", "show", y)
        check(f"{r}: 'task show' says 'not found in a release' for it, and names no shipped release", "not found in a release" in shown and "shipped" not in shown.lower())
        listed = cli("Orchestrator", "task", "list", "--all")
        check(f"{r}: 'task list' says it too " + " | ".join(ln for ln in listed.splitlines() if f"#{y}" in ln or "ID" in ln), "not found in a release" in listed)
        wait_for(f"{r}: the Merges view keeps the approval after the tag, with the words 'not found in a release'",
                 lambda: (row(y) or {}).get("release_note") == "not found in a release" and (row(y) or {}).get("not_found_in") == r or json.dumps(row(y)))
        out = cli("Orchestrator", "task", "mark-landed", y, "--digest", patches[y], "--commit", extra["y_new"] + ":rewritten by hand", ok=False)
        check(f"{r}: mark-landed with the commit is accepted ({out.stderr.strip() or 'ok'})", out.returncode == 0)
        wait_for(f"{r}: after mark-landed the rewritten pick shows shipped_in {r} and is no longer 'not found'", lambda: task(y).get("shipped_in") == r and not task(y).get("release_state"))
    if "s" in extra:
        check(f"{r}: the sent-back task is still sent back and not shipped by Coral's pass", task(extra["s"][0]).get("shipped_in", "") == "")
    # a task planned for this release, approved after its tag: planned r, picked on the next release
    if scenario == 4:  # the late task of the last cycle was not picked: no release held it, so it is 'not found' and waits for the next release
        for t, _ in carried["x"]:
            wait_for(f"{r}: the late task #{t} (approved before {r}'s tag, not picked) is 'not found in a release'", lambda t=t: task(t).get("release_state") == "not_found" or task(t).get("release_state", ""))
            wait_for(f"{r}: and it is still in the Merges view", lambda t=t: (row(t) or {}).get("not_found_in") == r or json.dumps(row(t)))
        carried["base"] = base
        print(f"[release-flow] cycle {k} ({r}) took {time.monotonic() - t0:.1f}s", flush=True)
        return time.monotonic() - t0
    carried["base"] = git("rev-parse", "main")
    x, xh, _ = approved(f"X late {r}", plan=r)
    settle()
    check(f"{r}: a task planned for {r} but approved after its tag shows planned {r}, shipped nothing, and joins no batch", task(x)["target_release"] == r
          and task(x).get("shipped_in", "") == "" and x not in batch_of(r)["task_ids"])
    carried["x"] = [(x, xh)]
    carried["plan"] = r
    print(f"[release-flow] cycle {k} ({r}) took {time.monotonic() - t0:.1f}s", flush=True)
    return time.monotonic() - t0


carried = {}
try:
    check("mock CLI configured", api("PUT", "/api/settings", {"cli_path_claude": str(root / ("mock-agent" + suffix))})["ok"])
    notice = api("GET", "/api/launch-disclosure")  # a fresh install holds every team start until the Operator has read the first-launch notice: the test is the Operator here
    if notice.get("id") and not notice.get("seen"):
        api("POST", "/api/launch-disclosure/ack", {"id": notice["id"]})
    launch = api("POST", "/api/sessions/launch-team", {"board_name": "release-flow", "working_dir": str(root / "work"), "agent_type": "claude", "backend": backend,
                                                       "agents": [{"name": n, "prompt": "Mock release-flow fixture"} for n in ("Orchestrator", "Worker", "Tester")]})
    board = launch["board"]
    for ag in launch["agents"]:
        assert "error" not in ag, "mock launch failed"
        dump = root / "env-dump" / (ag["session_id"] + ".env")
        for _ in range(150):
            if dump.is_file():
                break
            time.sleep(0.1)
        assert dump.is_file(), "mock agent did not become ready"
        values = dict(line.split("=", 1) for line in dump.read_text().splitlines() if "=" in line)
        agents[ag["name"]] = dict(ag, token=values["CORAL_SESSION_TOKEN"])
        live = next(s for s in api("GET", "/api/sessions/live") if s["session_id"] == ag["session_id"])
        agents[ag["name"]]["live_name"] = live["name"]
    check("three real mock identities launched (Orchestrator, Worker, Tester)", len(agents) == 3)

    # a repo with a bare remote: main has one commit
    subprocess.run(["git", "init", "-q", "--bare", str(remote)], check=True)
    repo.mkdir(parents=True)
    subprocess.run(["git", "init", "-q", "-b", "main", str(repo)], check=True)
    (repo / "base.txt").write_text("base\n")
    git("add", "-A")
    git("-c", "user.name=Dev", "-c", "user.email=dev@example.invalid", "commit", "-q", "-m", "base")
    git("remote", "add", "origin", str(remote))
    push("main")
    stages = root / "work" / "stages.json"  # the stages show how a change was found: on the release's branch (the rule that answered), then in its tag
    stages.write_text(json.dumps({"stages": [{"key": "approved", "word": "Ready"}, {"key": "on_release", "word": "On the release", "reached": {"on_branch": {"of": "release"}}},
                                             {"key": "tagged", "word": "Tagged", "reached": {"in_tag": "v*"}}]}))
    out = cli("Orchestrator", "merges", "create", "Main", "--stage-list", stages, "--repo", str(repo), "--branch", "main", "--teams", board, "--release-branch", "release/{version}")
    queue = int(re.search(r"(?:queue|Queue)\s+#?(\d+)", out).group(1)) if re.search(r"(?:queue|Queue)\s+#?(\d+)", out) else json.loads(cli("Orchestrator", "merges", "queues", "--json"))["queues"][0]["id"]
    check("a merge queue with release_branch release/{version} exists", merges()["queue"]["definition"]["release_branch"] == "release/{version}")
    times = [cycle(k) for k in range(1, cycles + 1)]
    check(f"{cycles} release cycles walked; per cycle: " + ", ".join(f"{t:.1f}s" for t in times), len(times) == cycles)
    final = merges()["queue"]["batches"]
    check("every release has exactly one batch, landed (but the one a person failed)", sorted(b["release"] for b in final) == sorted(f"v9.9.{k}" for k in range(1, cycles + 1))
          and all(b["state"] == "landed" for b in final if b["release"] != "v9.9.4"))
except Exception as error:
    if failed == 0:
        failed += 1
        print("[release-flow] FAIL: " + repr(error), flush=True)
    raise
finally:
    (root / "rf-counts").write_text(f"{passed} {failed}\n")
    print(f"[release-flow] totals: PASS={passed} FAIL={failed}", flush=True)
    for ag in agents.values():
        try:
            api("POST", "/api/sessions/live/" + urllib.request.quote(ag["live_name"], safe="") + "/kill", {"agent_type": "claude", "session_id": ag["session_id"]}, expected=(200, 404))
        except Exception as error:
            print("[release-flow] cleanup: " + str(error), file=sys.stderr)
