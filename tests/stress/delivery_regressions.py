#!/usr/bin/env python3
"""The nudge and the Operator's chat message (tasks #28737 and #28728), for tests/stress/run_delivery_regressions.sh.

A board nudge is typed by Coral into an agent's input box and submitted a moment later; the Operator's chat message is typed by another request. When the second was typed between the first's text and its Enter, one
Enter sent both as ONE turn: "You have unread messages on the message board. Run 'coral-board read' to see them.coral://artifacts/... my words" (the v2.1.57 screenshot).

This drives a mock-agent in raw-input mode (every byte its terminal delivers is recorded) with both at once, many times and at many offsets, and reads what arrived:
  * every submission is exactly the nudge, or exactly ONE of the Operator's messages, never both in one line;
  * every Operator message Coral accepted (HTTP 200) arrived whole as a submission of its own;
  * some nudges were typed too (a run in which Coral typed none proves nothing).
How the chat shows a turn that did arrive glued is not read here: the shared cases are in tests/frontend/coral_notice_fixture.test.mjs.

  delivery_regressions.py nudge --base URL --data-dir DIR --raw-dir DIR --name NAME --sid SID --cookie COOKIE [--rounds N]
"""
import argparse
import concurrent.futures
import json
import os
import sys
import time
import urllib.error
import urllib.request

# Nothing here sends telemetry (the server is started by run_delivery_regressions.sh with the same setting).
os.environ["CORAL_TELEMETRY_DISABLED"] = "1"

PASTE_ON, PASTE_OFF = b"\x1b[200~", b"\x1b[201~"


class Coral:
    """The harness's HTTP client (as in input_fidelity.py): as the dashboard (the session cookie) or as automation (the API key, which the automated-input gate handles)."""

    def __init__(self, base, cookie, api_key):
        self.base, self.cookie, self.api_key = base, cookie, api_key

    def call(self, method, path, body=None, human=True, timeout=180):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        if human:
            req.add_header("Origin", self.base)
            req.add_header("Sec-Fetch-Site", "same-origin")
            req.add_header("Cookie", self.cookie)
        else:
            req.add_header("Authorization", "Bearer " + self.api_key)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                status, raw = r.status, r.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        except Exception as e:  # a timeout or refused connection is a result too
            return 0, {"error": repr(e)}
        try:
            return status, json.loads(raw)
        except ValueError:
            return status, raw.decode("utf-8", "replace")


def parse(stream):
    """(submissions, pending): the submitted lines of the bytes a terminal got, and the unsubmitted tail. ESC[200~ ... ESC[201~ is a bracketed paste (a CR inside it is a line break); a CR outside one submits."""
    subs, cur, i, inside = [], bytearray(), 0, False
    while i < len(stream):
        if stream.startswith(PASTE_ON, i):
            inside, i = True, i + len(PASTE_ON)
            continue
        if stream.startswith(PASTE_OFF, i):
            inside, i = False, i + len(PASTE_OFF)
            continue
        b = stream[i]
        if b == 0x0D and not inside:
            subs.append(bytes(cur))
            cur = bytearray()
        elif b == 0x0D and inside:
            cur.append(0x0A)
        else:
            cur.append(b)
        i += 1
    return subs, bytes(cur)


class Agent:
    """A mock-agent in raw-input mode: every byte its terminal gets is appended to <raw-dir>/<session-id>.raw."""

    def __init__(self, coral, launch, raw_dir):
        self.coral, self.sid, self.name = coral, launch["session_id"], launch["name"]
        self.raw = os.path.join(raw_dir, self.sid + ".raw")

    def size(self):
        try:
            return os.path.getsize(self.raw)
        except OSError:
            return 0

    def read_from(self, off):
        try:
            with open(self.raw, "rb") as f:
                f.seek(off)
                return f.read()
        except OSError:
            return b""

    def wait_quiet(self, quiet=1.2, timeout=2.5):
        """Returns once nothing new arrived for `quiet` seconds, or at the timeout."""
        end, last, last_change = time.time() + timeout, -1, time.time()
        while time.time() < end:
            n = self.size()
            if n != last:
                last, last_change = n, time.time()
            elif time.time() - last_change > quiet:
                return
            time.sleep(0.1)

    def target(self):
        return {"agent_type": "claude", "session_id": self.sid}


NUDGE = "You have unread messages on the message board. Run 'coral-board read' to see them."
ART = "coral://artifacts/9cf7e89ef7aec6f758737ac422e07f45558bb036f6d64ea4cf195bc6c57afc48"
# Each round starts the nudge, then the Operator's send this many seconds later: before, during and after the nudge's own look, text and Enter.
OFFSETS = [0.0, 0.003, 0.01, 0.02, 0.05, 0.1, 0.2, 0.35, 0.5]


def nudge(args):
    api_key = open(os.path.join(args.data_dir, "api_key")).read().strip()
    coral = Coral(args.base, args.cookie, api_key)
    agent = Agent(coral, {"session_id": args.sid, "name": args.name}, args.raw_dir)
    target = agent.target()
    path = "/api/sessions/live/%s/send" % args.name
    start = agent.size()
    accepted, statuses = [], []

    def operator(i, delay):
        time.sleep(delay)
        text = "operator-%03d %s my words for the agent" % (i, ART)
        st, _ = coral.call("POST", path, dict(target, command=text), human=True)
        return text, st

    def automated():
        return coral.call("POST", path, dict(target, command=NUDGE), human=False)[0]

    for rnd in range(args.rounds):
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            f_nudge = pool.submit(automated)
            f_op = pool.submit(operator, rnd, OFFSETS[rnd % len(OFFSETS)])
            statuses.append(f_nudge.result())
            text, st = f_op.result()
        if st == 200:
            accepted.append(text.encode())
        # let the round's input end before the next begins: both are submitted or held by now
        agent.wait_quiet()
    got = agent.read_from(start)
    subs, pending = parse(got)
    one = NUDGE.encode()
    glued = [s for s in subs + ([pending] if pending else []) if one in s and s != one]
    unknown = [s for s in subs if s != one and not s.startswith(b"operator-")]
    nudges = sum(1 for s in subs if s == one)
    whole = [t for t in accepted if t in subs]
    ok = True

    def verdict(good, what):
        nonlocal ok
        ok = ok and good
        print("[delivery] %-5s %s" % ("PASS" if good else "FAIL", what), flush=True)

    verdict(not glued, "no nudge and Operator message went out in one line (%d glued: %r)" % (len(glued), [g[:140] for g in glued[:1]]))
    verdict(not unknown, "every submission is the nudge or one Operator message (%d other: %r)" % (len(unknown), [u[:80] for u in unknown[:2]]))
    verdict(len(whole) == len(accepted), "every Operator message Coral accepted arrived whole on its own line (%d of %d)" % (len(whole), len(accepted)))
    verdict(nudges >= 3, "Coral typed the nudge %d times in %d rounds (HTTP %s): the race was exercised" % (nudges, args.rounds, sorted(set(statuses))))
    verdict(not pending, "nothing was left typed and unsubmitted in the box (%r)" % pending[:60])
    return 0 if ok else 1


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("nudge")
    for flag in ("--base", "--data-dir", "--raw-dir", "--name", "--sid", "--cookie"):
        r.add_argument(flag, required=True)
    r.add_argument("--rounds", type=int, default=27)
    args = p.parse_args()
    sys.exit(nudge(args))


if __name__ == "__main__":
    main()
