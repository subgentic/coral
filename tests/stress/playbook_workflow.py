"""Driver for run_playbook_workflow.sh (#25117): an ask walks through a real dev Coral to its close-out with scripted mock agents.

Every step asserts through the API and a failure names the step. The agents are cmd/mock-agent running playbook_workflow/<Agent>.sh, which call the real coral-board.
"""
import hashlib
import hmac
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

url, folder, suffix, backend, home, scripts_src = sys.argv[1:7]
root = Path(folder)
scripts_src = Path(scripts_src)
cookies = []
for line in (root / "cookies.txt").read_text().splitlines():
    line = line.removeprefix("#HttpOnly_")
    if not line or line.startswith("#"):
        continue
    f = line.split("\t")
    if len(f) == 7 and f[5].startswith("coral_session"):
        cookies.append(f[5] + "=" + f[6])
cookie = "; ".join(cookies)
assert cookie, "private login did not create a cookie"
passed = 0
STEP_BUDGET = float(os.environ.get("PBW_STEP_SECONDS", "150"))


def step(label, condition, detail=""):
    global passed
    if not condition:
        print(f"[playbook-workflow] FAIL at step: {label} {detail}", flush=True)
        dump_agent_logs()
        raise AssertionError(f"{label} {detail}")
    passed += 1
    print(f"[playbook-workflow] PASS: {label}", flush=True)


def dump_agent_logs():
    for p in sorted((root / "scripts").glob("*.log")) + [root / "scripts" / "steps.log"]:
        if p.exists():
            print(f"--- {p.name}\n{p.read_text()[-3000:]}", flush=True)
    log = root / "server.log"
    if log.exists():
        print("--- server.log (tail)\n" + log.read_text()[-2000:], flush=True)


def api(method, path, body=None, expected=(200,)):
    req = urllib.request.Request(url + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", "Cookie": cookie,
                                          "Origin": url, "Sec-Fetch-Site": "same-origin"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            code, data = r.status, r.read()
    except urllib.error.HTTPError as e:
        code, data = e.code, e.read()
    value = json.loads(data) if data else {}
    assert code in expected, f"{method} {path}: HTTP {code}: {value}"
    return value


def until(label, fn, seconds=STEP_BUDGET):
    end = time.time() + seconds
    last = None
    while time.time() < end:
        try:
            last = fn()
        except Exception as e:  # a read that is not there yet
            last = None
            err = e
        if last:
            return last
        time.sleep(1)
    step(label, False, f"(gave up after {int(seconds)} s)")


# A callback receiver on this computer: it keeps what it was sent.
received = []


class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        received.append((dict(self.headers), body))
        self.send_response(204)
        self.end_headers()

    def log_message(self, *a):
        pass


recv = HTTPServer(("127.0.0.1", 0), Receiver)
threading.Thread(target=recv.serve_forever, daemon=True).start()
callback_url = f"http://127.0.0.1:{recv.server_port}/done"

try:
    step("the mock CLI is configured", api("PUT", "/api/settings", {"cli_path_claude": str(root / ("mock-agent" + suffix))})["ok"])

    # A throwaway git repository: the team's folder, with one commit for the developer to name.
    repo = root / "work" / "repo"
    repo.mkdir(parents=True)
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.com", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.com", HOME=home, CORAL_TELEMETRY_DISABLED="1")
    git = lambda *a: subprocess.run(["git", *a], cwd=repo, env=env, check=True, capture_output=True, text=True).stdout.strip()
    git("init", "-q")
    (repo / "export.txt").write_text("csv export\n")
    git("add", ".")
    git("commit", "-q", "-m", "Add the CSV export")
    head_sha = git("rev-parse", "HEAD")

    pbdir = root / "coral-data" / "playbooks"
    pbdir.mkdir(parents=True, exist_ok=True)

    acked = []

    def workflow(name, playbook_yaml, ask, kinds, tasks_expected, refusals, open_warnings, agents=7, roles=(), bodycheck=False, signoff=False):
        """One ask from POST /api/intake to its close-out. Each step names itself on failure."""
        global received
        received.clear()
        sd = root / "scripts"
        for old in list(sd.iterdir()):
            old.unlink()
        for p in scripts_src.glob("*.sh"):
            shutil.copy(p, sd / p.name)
        (sd / "env.sh").write_text(f"ASK_TITLE='{ask['title']}'\nHEAD_SHA='{head_sha}'\nKINDS='{' '.join(kinds)}'\nROLES='{'|'.join(roles)}'\nBODYCHECK='{'1' if bodycheck else ''}'\nSIGNOFF='{'1' if signoff else ''}'\n")
        (pbdir / f"{name}.yaml").write_text(playbook_yaml)
        if not acked:
            # A fresh install asks the Operator to read the first-launch notice before any team starts, an ask included (409 launch_disclosure_required): the test is the Operator here.
            held = api("POST", "/api/intake", dict(ask, id=ask["id"] + "-held"), expected=(409,))
            step("a first ask is held until the Operator has read the first-launch notice", held.get("code") == "launch_disclosure_required", str(held))
            notice = api("GET", "/api/launch-disclosure")
            api("POST", "/api/launch-disclosure/ack", {"id": notice["id"]})
            acked.append(1)
        reply = api("POST", "/api/intake", dict(ask, callback_url=callback_url), expected=(201,))
        step(f"[{name}] the ask started a team and a goal", reply.get("ok") and reply.get("board_id") and reply.get("goal_id"), str(reply))
        board, intake = reply["board_id"], reply["intake_id"]
        secret = reply.get("callback_secret", "")
        step(f"[{name}] the playbook that took it is {name}", reply.get("playbook") == name)
        step(f"[{name}] the poster got the callback secret once", len(secret) == 64)

        agents += 1 if roles else 0  # the Orchestrator starts the team's first role (#25144)

        # The mock Operator (#25148): a person answers the sign-off questions through the dashboard's own route. The first is answered No and, a moment later, Yes; the rest Yes at once.
        asked_ids, answers, stop_operator = [], [], threading.Event()

        def operator_answers():
            def say(mid, text):
                api("POST", f"/api/board/{board}/messages", {"subscriber_id": "Operator", "content": text, "reply_to": mid})
                answers.append(text)
            while not stop_operator.is_set():
                try:
                    msgs = api("GET", f"/api/board/{board}/messages/all")
                    for m in (msgs if isinstance(msgs, list) else msgs.get("messages", [])):
                        if "asks for your approval first" in m.get("content", "") and m["id"] not in asked_ids:
                            asked_ids.append(m["id"])
                            if len(asked_ids) == 1:
                                say(m["id"], "No")
                                threading.Timer(4, say, (m["id"], "Yes")).start()
                            else:
                                say(m["id"], "Yes")
                except Exception as e:  # the board is still starting
                    print(f"[operator] {e}", flush=True)
                stop_operator.wait(1)

        if signoff:
            threading.Thread(target=operator_answers, daemon=True).start()

        def sessions():
            return [s for s in api("GET", "/api/sessions/live") if s.get("board_project") == board]

        until(f"[{name}] the team's agents are up", lambda: len(sessions()) >= agents)
        step(f"[{name}] {agents} mock agents run on the team", len(sessions()) == agents)
        until(f"[{name}] the three scripted agents finish their scripts",
              lambda: {"Orchestrator", "Lead_Developer", "QA_Engineer"} <= {p.stem for p in sd.glob("*.exit")}, seconds=240)
        for n in ("Orchestrator", "Lead_Developer", "QA_Engineer"):
            code = (sd / f"{n}.exit").read_text().strip()
            step(f"[{name}] {n}'s script ended clean", code == "0", f"(exit {code}; see its log)")

        steps_log = (sd / "steps.log").read_text() if (sd / "steps.log").exists() else ""
        step(f"[{name}] the Orchestrator got the team-leading prompt, not the interactive one (#25132)", "Orchestrator\tgot the team-leading prompt" in steps_log, steps_log[-400:])
        if signoff:
            steps_log = (sd / "steps.log").read_text() if (sd / "steps.log").exists() else ""
            step(f"[{name}] the Orchestrator composed its team's steps: a broken one refused, one added, one removed", "Orchestrator\tplaybook steps: a broken step refused, one added, one removed" in steps_log, steps_log[-400:])
        if bodycheck:
            steps_log = (sd / "steps.log").read_text() if (sd / "steps.log").exists() else ""
            step(f"[{name}] a task with no body was refused: needs_failed task.body", "Orchestrator\tempty-body task refused: needs_failed" in steps_log, steps_log[-400:])
        if roles:
            listed = api("GET", f"/api/board/{board}/workers")
            names = sorted(w.get("name", "") for w in (listed.get("workers", listed) if isinstance(listed, dict) else listed))
            step(f"[{name}] the team's roles are on its board: {', '.join(roles)}", names == sorted(roles), str(names))

        stop_operator.set()
        if signoff:
            step(f"[{name}] the Operator was asked once for each task and said No, then Yes", len(asked_ids) == tasks_expected and answers[:1] == ["No"] and answers.count("Yes") == tasks_expected, str((asked_ids, answers)))
            gl = [g for g in api("GET", f"/api/board/{board}/goals?state=done").get("goals", []) if g.get("id") == reply["goal_id"]]
            step(f"[{name}] the goal closed itself when every task was complete", bool(gl) and gl[0].get("state") == "done" and gl[0].get("closed_by") == "Coral", str(gl)[:300])
        ask_page = api("GET", f"/api/intakes/{intake}").get("ask", {})
        ts = ask_page.get("tasks", [])
        step(f"[{name}] every task of the goal is completed", len(ts) == tasks_expected and all(t.get("status") == "completed" for t in ts), str(ts)[:600])
        refused = [p.read_text() for p in sd.glob("refused-*.txt")]
        step(f"[{name}] refusals: {refusals or 'none'}", len(refused) == (1 if refusals else 0) and all(refusals in r for r in refused), str(refused))
        warns = [w.get("rule") for w in ask_page.get("rule_warnings", []) if w.get("state") == "open"]
        step(f"[{name}] open rule warnings are {open_warnings}", warns == open_warnings, str(ask_page.get("rule_warnings")))

        def ask_handled():
            msgs = api("GET", f"/api/board/{board}/messages/all")
            msgs = msgs if isinstance(msgs, list) else msgs.get("messages", [])
            return [m for m in msgs if "Ask handled:" in m.get("content", "")]

        got = until(f"[{name}] the close-out puts 'Ask handled' in Needs you", ask_handled, seconds=90)
        step(f"[{name}] one summary names @Operator", len(got) == 1 and "@Operator" in got[0]["content"])
        until(f"[{name}] the callback arrives", lambda: received, seconds=90)
        hdrs, body = received[-1]
        ts_h = hdrs.get("X-Coral-Timestamp", "")
        want = "sha256=" + hmac.new(secret.encode(), ts_h.encode() + b"." + body, hashlib.sha256).hexdigest()
        step(f"[{name}] the callback is signed with the intake's secret", hmac.compare_digest(want, hdrs.get("X-Coral-Signature", "")))
        asleep = lambda s: bool(s.get("is_sleeping") or s.get("sleeping"))
        until(f"[{name}] the team sleeps", lambda: all(asleep(s) for s in sessions()), seconds=60)
        step(f"[{name}] every agent of the team is asleep", all(asleep(s) for s in sessions()))

    # Workflow 1: Jira to pull request. One reviewer and a pull request are required, a commit only warns.
    workflow("jira-to-pr", f"""name: jira-to-pr
intake: {{ source: jira, match: {{ label: agent-ready }} }}
team:
  template: coding-team
  agent_type: claude
  dir: {repo}
  brief: "Build {{{{title}}}} (ask {{{{id}}}}). Acceptance: {{{{text}}}}"
workflow:
  level: warn
  steps:
    - {{ on: task.create, level: require, needs: {{ task.goal: set, task.body: non_empty }} }}
    - {{ name: change, on: task.submit_review, level: require, needs: {{ task.evidence.pull_request: link }} }}
    - {{ name: commit, on: task.submit_review, needs: {{ task.evidence.commit: sha }} }}
    - {{ name: review, on: task.complete, level: require, task.approvals: {{ count: 1 }} }}
    - {{ name: sign-off, on: task.complete, level: require, ask: operator.approve }}
    - {{ on: goal.all_tasks_done, do: goal.close }}
""", {"source": "jira", "id": "ENG-42", "title": "Add a CSV export", "text": "A button that downloads the list as CSV", "labels": ["agent-ready"]},
             ["happy", "negative"], 2, "pull_request", ["evidence:commit"], bodycheck=True, signoff=True)

    # Workflow 2: a docs request. Every rule is at warn and no evidence is asked: a task with no pull request and no commit goes through clean.
    workflow("docs-request", f"""name: docs-request
intake: {{ source: docs, match: {{ label: docs }} }}
team:
  template: coding-team
  agent_type: claude
  dir: {repo}
  brief: "Write the docs for {{{{title}}}} (ask {{{{id}}}}). {{{{text}}}}"
tasks:
  level: warn
  move:
    review: {{ reviewers: 1 }}
""", {"source": "docs", "id": "DOC-7", "title": "Document the export", "text": "A short how-to for the CSV export", "labels": ["docs"]},
             ["docs"], 1, "", [])
    # Workflow 3 (#25118): a playbook starts a template the Operator saved, not a built-in one. Three members, the same three scripted roles; one reviewer, every rule at warn.
    saved = [{"name": "Docs Crew", "agents": [
        {"name": "Orchestrator", "prompt": "You run the docs crew. Give each task to the Lead Developer."},
        {"name": "Lead Developer", "prompt": "You write the docs."},
        {"name": "QA Engineer", "prompt": "You check the docs."}],
        "workers": [{"name": "Proofreader", "role": "Reviewer", "purpose": "reads the docs", "agent_type": "claude", "instructions": "Read the page and list the typos.", "capabilities": {"allow": ["file_read"]}},
                    {"name": "Screenshotter", "role": "Developer", "purpose": "shots of the page", "agent_type": "claude", "instructions": "Take a screenshot."}]}]
    step("the saved template is stored", api("PUT", "/api/settings", {"saved_team_templates": json.dumps(saved)}).get("ok"))
    workflow("docs-crew", f"""name: docs-crew
intake: {{ source: docs, match: {{ label: crew }} }}
team:
  template: docs-crew
  agent_type: claude
  dir: {repo}
  brief: "Write the docs for {{{{title}}}} (ask {{{{id}}}}). {{{{text}}}}"
tasks:
  level: warn
  move:
    review: {{ reviewers: 1 }}
""", {"source": "docs", "id": "DOC-8", "title": "Document the import", "text": "A short how-to for the CSV import", "labels": ["crew"]},
             ["docs"], 1, "", [], agents=3, roles=("Proofreader", "Screenshotter"))

    print(f"[playbook-workflow] {passed} steps passed", flush=True)
    (root / "pbw-counts").write_text(f"{passed} 0\n")
finally:
    recv.shutdown()

