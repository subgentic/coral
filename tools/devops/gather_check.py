#!/usr/bin/env python3
"""tools/devops/gather_check.py (task #27279): check a drp-* gather branch after every pick, and name the bad commit.

  python3 tools/devops/gather_check.py --branch drp-2150-gather --task 27084 [--file-tasks] [--dry-run]

Run it from a worktree of the repository (it checks commits out there, detached; never use the shared checkout). It
  1. finds the picks that are new since the last head it checked (tools state: $GATHER_CHECK_STATE or ~/.coral-gather-check/<branch>.json),
  2. runs the browser suites and Go packages those picks touch, plus the fixed fast set (tools/devops/gather_fast_set.txt), on ONE resource
     (`coral-board resource claim <resource> --wait --run`, one command: the slot goes back when it ends),
  3. compares the failing check TEXT with the previous head's (an inherited red must not hide a new break): a failure is new when its suite
     or test was green before or says something else now,
  4. bisects only the new picks (retries 0, 3 runs per step; a step is bad when 2 of 3 runs show the failure) and
  5. posts the first bad commit, its task and author on the release task, and files a critical fix task to the author (--file-tasks;
     without it the command to run is printed). Capacity: an assignee that cannot take it falls back to $GATHER_FALLBACK (Orchestrator).
One heavy run at a time: every run is one claim; nothing here starts a second.
"""
import argparse, base64, gzip, json, os, re, shlex, subprocess, sys

FAST_SET = os.path.join(os.path.dirname(os.path.abspath(__file__)), "gather_fast_set.txt")
RUNS_PER_STEP = 3


# ---- reading a log: the failing check text, per suite or test --------------------------------------------------------------------------------------
def norm(text):
    """The text of a failure without what changes from run to run (ports, hashes, times, long numbers), cut to 160 characters."""
    t = re.sub(r"https?://127\.0\.0\.1:\d+", "http://127.0.0.1:PORT", text)
    t = re.sub(r"\b[0-9a-f]{12,}\b", "HASH", t)
    t = re.sub(r"\d+(\.\d+)?\s?(ms|s)\b", "N", t)
    t = re.sub(r"\d{3,}", "N", t)
    return re.sub(r"\s+", " ", t).strip()[:160]


def parse_cdp(log):
    """{suite: text} for each `FAIL  <suite>.test.js` block of run_cdp_suites output; the text is its first `[FAIL]` or error line."""
    out, cur, lines = {}, None, []

    def close():
        if cur is not None:
            pick = next((l for l in lines if "[FAIL]" in l), None) or next((l for l in lines if re.search(r"(Error|timed out|TIMEOUT|exit=)", l)), "failed")
            out[cur] = norm(pick.replace("[FAIL]", ""))
    for l in log.splitlines():
        m = re.match(r"^(PASS|FAIL|FLAKY|TIMEOUT)\s+(\S+?)\.test\.js", l)
        if m:
            close(); lines = []
            cur = m.group(2) if m.group(1) in ("FAIL", "TIMEOUT") else None
        elif cur is not None:
            lines.append(l.strip())
    close()
    return {"cdp:" + k: v for k, v in out.items()}


def parse_go(log):
    """{go:<test or package>: text} for each `--- FAIL: Test` (with the next line) and each package that did not build or panicked."""
    out, ls = {}, log.splitlines()
    for i, l in enumerate(ls):
        m = re.match(r"^\s*--- FAIL: (\S+)", l)
        if m and "/" not in m.group(1):
            nxt = next((x.strip() for x in ls[i + 1:i + 6] if x.strip() and not x.strip().startswith("---")), "failed")
            out["go:" + m.group(1)] = norm(nxt)
        m = re.match(r"^FAIL\s+(\S+)\s+\[(build failed|setup failed)\]", l)
        if m:
            out["go:" + m.group(1)] = m.group(2)
        m = re.match(r"^panic: (.*)", l)
        if m and not any(k.startswith("go:panic") for k in out):
            out["go:panic"] = norm(m.group(1))
    return out


def parse(log):
    return {**parse_cdp(log), **parse_go(log)}


def new_failures(before, now):
    """What is red now and was not red BEFORE with this same text (a red that says something else is a new break)."""
    return {k: v for k, v in now.items() if before.get(k) != v}


# ---- git -------------------------------------------------------------------------------------------------------------------------------------------
def git(*a, cwd=None):
    return subprocess.run(["git", *a], cwd=cwd, capture_output=True, text=True, check=True).stdout


def picks(prev, head, cwd=None):
    return git("rev-list", "--reverse", "--no-merges", f"{prev}..{head}", cwd=cwd).split()


def info(sha, cwd=None):
    author, subject, body = git("log", "-1", "--format=%an%x00%s%x00%b", sha, cwd=cwd).split("\0", 2)
    m = re.search(r"(?:task\s*)?#(\d{4,6})", subject) or re.search(r"(?:task\s*)?#(\d{4,6})", body)
    return {"sha": sha, "author": author, "subject": subject, "task": m.group(1) if m else None}


def plan(prev, head, cwd=None):
    """The suites and Go packages that the picks touch, plus the fixed fast set."""
    with open(FAST_SET) as fh:
        suites = set(fh.read().split())
    try:
        out = subprocess.run(["node", "tests/frontend/fail_fast_suites.mjs", prev, head, "--only"], cwd=cwd, capture_output=True, text=True, check=True).stdout
        suites |= set(re.sub(r"^--only\s*", "", out.strip()).replace(",", " ").split())
    except (subprocess.CalledProcessError, FileNotFoundError) as e:
        print(f"gather_check: fail_fast_suites failed ({e}); running the fixed set only", file=sys.stderr)
    pkgs = {"./internal/testguard"}
    for f in git("diff", "--name-only", f"{prev}..{head}", cwd=cwd).split():
        if f.startswith("coral-go/") and f.endswith(".go"):
            pkgs.add("./" + os.path.dirname(f)[len("coral-go/"):])
        elif f.startswith("coral-go/pkg/frontend/static/"):
            base = os.path.basename(f)  # a Go test that reads this page file (tests read JS: task #24471)
            r = subprocess.run(["git", "grep", "-l", "-F", base, "--", "coral-go/*_test.go"], cwd=cwd, capture_output=True, text=True)
            pkgs |= {"./" + os.path.dirname(x)[len("coral-go/"):] for x in r.stdout.split()}
            pkgs.add("./pkg/frontend")
    return sorted(suites), sorted(pkgs)


# ---- running -----------------------------------------------------------------------------------------------------------------------------------------
def script(pkgs, suites):
    """The one command a claim runs. The suite list goes in as a gzip+base64 file (a claim refuses a command over about 8 KB); routes runs as two shards."""
    parts = ['[ -f /ci-pool/coral-tools/env.sh ] && . /ci-pool/coral-tools/env.sh', 'export CORAL_TELEMETRY_DISABLED=1']
    other = [p for p in pkgs if p != "./internal/server/routes"]
    if other:
        parts.append("(cd coral-go && go test -count=1 -timeout 45m " + " ".join(other) + ")")
    if "./internal/server/routes" in pkgs:
        parts.append("(cd coral-go && SHARD_TIMEOUT=45m sh tools/test_pkg_sharded.sh ./internal/server/routes 2)")
    if suites:
        blob = base64.b64encode(gzip.compress("\n".join(suites).encode())).decode()
        parts.append(f'L=$(mktemp) && echo {blob} | base64 -d | gunzip > "$L" && (cd tests/frontend && node run_cdp_suites.mjs --shards 4 --retries 0 --only-file "$L"); rc=$?; rm -f "$L"; [ $rc = 0 ] || exit $rc')
    return "; ".join(parts)


class RunError(Exception):
    """A run that did not run (refused claim, wrapper error): never counted as green."""


def ran(rc, log, pkgs, suites):
    """Did the set actually run? Whatever the exit code (a script ending in rm exits 0 even when the runner never started), the log must show
    the runner's own result: 'N/N suites passed' for browser suites, ok/FAIL/--- lines for Go packages."""
    if not (suites or pkgs):
        return rc == 0
    if suites and not re.search(r"\d+/\d+ suites passed", log):
        return False
    if pkgs and not re.search(r"^(ok|FAIL|---|panic)\b|\[build failed\]", log, re.M):
        return False
    return True


def run_once(wt, sha, pkgs, suites, resource):
    """Check sha out in the worktree and run the set in ONE claim; returns the whole log. $GATHER_CHECK_RUNNER (a test) replaces the claim. Raises RunError when the set did not run."""
    git("checkout", "-q", "--detach", sha, cwd=wt)
    runner = os.environ.get("GATHER_CHECK_RUNNER")
    if runner:
        r = subprocess.run([*shlex.split(runner), wt, sha, ",".join(pkgs), ",".join(suites)], capture_output=True, text=True)
    else:
        r = subprocess.run(["coral-board", "resource", "claim", resource, "--wait", "--run", "--", script(pkgs, suites)], cwd=wt, capture_output=True, text=True)
    log = r.stdout + r.stderr
    if not ran(r.returncode, log, pkgs, suites):
        raise RunError(f"the run at {sha[:10]} did not run (exit {r.returncode}): {log.strip()[-400:]}")
    return log


def bad_at(wt, sha, key, text, pkgs, suites, resource, say):
    """Is the failure (key, text) present at sha: 2 of 3 runs (it stops once 2 agree). Only the suite or package of the failure runs."""
    only_suites = [s for s in suites if "cdp:" + s == key] if key.startswith("cdp:") else []
    only_pkgs = pkgs if key.startswith("go:") else []
    bad = good = 0
    for i in range(RUNS_PER_STEP):
        found = parse(run_once(wt, sha, only_pkgs, only_suites, resource)).get(key)
        if found == text:
            bad += 1
        else:
            good += 1
        say(f"  {sha[:10]} run {i + 1}: {'red, same text' if found == text else 'not red with that text'}")
        if bad == 2 or good == 2:
            break
    return bad >= 2


def bisect(commits, is_bad):
    """The first commit in `commits` (oldest first) for which is_bad is true, given that the head (last) is bad; None when even the last is not."""
    lo, hi = 0, len(commits) - 1
    if not is_bad(commits[hi]):
        return None
    while lo < hi:
        mid = (lo + hi) // 2
        if is_bad(commits[mid]):
            hi = mid
        else:
            lo = mid + 1
    return commits[lo]


# ---- telling people --------------------------------------------------------------------------------------------------------------------------------
def board(*a, stdin=None):
    return subprocess.run(["coral-board", *a], input=stdin or "", capture_output=True, text=True)  # an empty stdin: nothing here ever waits on a terminal


def task_owner(n):
    r = board("task", "detail", n).stdout
    m = re.search(r"^(?:worked_by|assigned_to):\s*\"?([^\"\n]+)\"?", r, re.M)
    return m.group(1).strip() if m else None


def report(release_task, branch, key, text, c, file_tasks, say):
    owner = task_owner(c["task"]) if c["task"] else None
    msg = (f"@Orchestrator: {branch} has a new red; the first bad commit is {c['sha'][:10]}.\n"
           f"1. Check: {key} says: {text}\n"
           f"2. Commit `{c['sha'][:10]}` \"{c['subject']}\", author {c['author']}, task #{c['task'] or '?'}, owner {owner or 'unknown'}.\n"
           f"3. Found by bisecting only the new picks: retries 0, {RUNS_PER_STEP} runs per step, 2 of 3 to count.\n")
    title = f"Fix: {key.split(':', 1)[1]} red on {branch} since {c['sha'][:10]}"
    body = f"{key} says: {text}. First bad commit {c['sha']} ({c['subject']}), found on {branch}. Reproduce on that commit, fix forward. Release task #{release_task}."
    cmd = ["coral-board", "task", "add", title, "--priority", "critical", "--body", body]
    if c["task"]:
        cmd += ["--follow-up", c["task"]]
    if owner:
        cmd += ["--assignee", owner]
    if not file_tasks:
        say(msg + "To file the fix task: " + " ".join(shlex.quote(x) for x in cmd))
        return
    r = board(*cmd[1:])
    if r.returncode != 0 and owner:  # the author cannot take it now: capacity falls back
        fb = os.environ.get("GATHER_FALLBACK", "Orchestrator")
        i = cmd.index("--assignee")
        r = board(*(cmd[1:i + 1] + [fb] + cmd[i + 2:]))
        msg += f"4. {owner} could not take it; assigned to {fb}.\n"
    msg += f"{'Fix task filed: ' + r.stdout.strip() if r.returncode == 0 else 'Fix task NOT filed: ' + r.stderr.strip()}\n"
    board("post", "--task", str(release_task), "-", stdin=msg)
    say(msg)


# ---- main ----------------------------------------------------------------------------------------------------------------------------------------
def main(argv=None):
    try:
        return run_main(argv)
    except RunError as e:
        print(f"gather_check: STOPPED, not green: {e}", file=sys.stderr)
        return 2


def run_main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--branch", required=True)
    ap.add_argument("--task", required=True, help="the release task the result is posted on")
    ap.add_argument("--base", help="the commit to compare with the first time (no state yet)")
    ap.add_argument("--resource", default="epoch-go")
    ap.add_argument("--state", default=os.environ.get("GATHER_CHECK_STATE", os.path.expanduser("~/.coral-gather-check")))
    ap.add_argument("--file-tasks", action="store_true", help="file the fix task and post the result (default: print the commands)")
    ap.add_argument("--dry-run", action="store_true", help="print the plan, run nothing")
    ap.add_argument("--no-fetch", action="store_true")
    a = ap.parse_args(argv)
    say = lambda m: print(m, flush=True)
    wt = git("rev-parse", "--show-toplevel").strip()
    if not a.no_fetch:
        git("fetch", "-q", "origin", a.branch, cwd=wt)
    head = git("rev-parse", f"origin/{a.branch}" if not a.no_fetch else a.branch, cwd=wt).strip()
    os.makedirs(a.state, exist_ok=True)
    sf = os.path.join(a.state, re.sub(r"[^\w.-]", "_", a.branch) + ".json")
    st = {}
    if os.path.exists(sf):
        with open(sf) as fh:
            st = json.load(fh)
    prev = st.get("head") or a.base
    if not prev:
        sys.exit("gather_check: no state for this branch yet: pass --base <commit> (the head to compare with)")
    prev = git("rev-parse", prev, cwd=wt).strip()
    if prev == head:
        say(f"{a.branch}: no new pick since {head[:10]}"); return 0
    new = picks(prev, head, wt)
    suites, pkgs = plan(prev, head, wt)
    say(f"{a.branch}: {len(new)} new pick(s) {prev[:10]}..{head[:10]}; {len(suites)} browser suite(s), {len(pkgs)} Go package(s)")
    if a.dry_run:
        say("suites: " + " ".join(suites)); say("packages: " + " ".join(pkgs)); return 0
    before = st.get("failing")
    if before is None:  # nothing known about the previous head: run the same set there, once
        say(f"no record of {prev[:10]}: running the set there first")
        before = parse(run_once(wt, prev, pkgs, suites, a.resource))
    now = parse(run_once(wt, head, pkgs, suites, a.resource))
    fresh = new_failures(before, now)
    say(f"red now: {len(now)}; new (not red with that text before): {len(fresh)}")
    for key, text in sorted(fresh.items()):
        c = bisect(new, lambda sha: bad_at(wt, sha, key, text, pkgs, suites, a.resource, say))
        if c is None:
            say(f"{key}: red at the head but not on re-run: not a pick's fault (flake policy: a one-off that will not reproduce is closed)"); continue
        report(a.task, a.branch, key, text, info(c, wt), a.file_tasks, say)
    with open(sf, "w") as fh:
        json.dump({"head": head, "failing": now}, fh)
    git("checkout", "-q", "--detach", head, cwd=wt)
    return 1 if fresh else 0


if __name__ == "__main__":
    sys.exit(main())
