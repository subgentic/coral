#!/usr/bin/env python3
"""Measure a seeded scale server (goal #501, N12, task #29004). Stdlib only.

usage: scale_measure.py BASE TARGETS_JSON SERVER_PID SECONDS OUT_JSON

Cold: the first status of the big team and of a small one, the first live list. Steady: for SECONDS, every team's status in turn and the live list once a second, from 4 threads;
the server's CPU (of one core) and peak RSS over that window; the count of timeouts and 5xx. Writes OUT_JSON and prints a table with the Medium pass marks.
"""
import http.client, json, os, subprocess, sys, threading, time
from urllib.parse import urlparse

base, targets_path, pid, seconds, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
t = json.load(open(targets_path))
u = urlparse(base)
hdr = {"Origin": base, "Referer": base + "/", "Sec-Fetch-Site": "same-origin"}
key = os.environ.get("CORAL_API_KEY", "")
if key:
    hdr["Authorization"] = "Bearer " + key


def get(path, timeout=30):
    c = http.client.HTTPConnection(u.hostname, u.port, timeout=timeout)
    s = time.perf_counter()
    try:
        c.request("GET", path, headers=hdr)
        r = c.getresponse()
        r.read()
        return (time.perf_counter() - s) * 1000, r.status
    except Exception:
        return (time.perf_counter() - s) * 1000, 599
    finally:
        c.close()


def pct(xs, p):
    if not xs:
        return None
    xs = sorted(xs)
    return round(xs[min(len(xs) - 1, int(len(xs) * p))], 1)


def proc():
    """(cpu seconds, rss MB) of the server, from ps (works on macOS and Linux)."""
    o = subprocess.run(["ps", "-o", "rss=,time=", "-p", str(pid)], capture_output=True, text=True).stdout.split()
    if len(o) < 2:
        return 0.0, 0.0
    parts = o[1].replace("-", ":").split(":")
    secs = 0.0
    for p in parts:
        secs = secs * 60 + float(p)
    return secs, int(o[0]) / 1024


status = lambda tid: f"/api/board/{tid}/status"
LIST = "/api/sessions/live"
res = {"profile": t["profile"], "registered": t["registered"], "awake": t["awake"], "seconds": seconds}

res["cold_status_big_team_ms"], c1 = get(status(t["big_team_id"]), 120)
res["cold_status_small_team_ms"], c2 = get(status(t["team_ids"][-1]), 120)
res["cold_list_ms"], c3 = get(LIST, 120)
res["cold_status_big_team_ms"] = round(res["cold_status_big_team_ms"], 1)
res["cold_status_small_team_ms"] = round(res["cold_status_small_team_ms"], 1)
res["cold_list_ms"] = round(res["cold_list_ms"], 1)

st, ls, bad = [], [], [0 if c < 500 else 1 for c in (c1, c2, c3)]
lock = threading.Lock()
stop = time.time() + seconds


def status_worker(k):
    i = k
    while time.time() < stop:
        ms, code = get(status(t["team_ids"][i % len(t["team_ids"])]))
        with lock:
            st.append(ms)
            bad.append(1 if code >= 500 else 0)
        i += 4


def list_worker():
    while time.time() < stop:
        ms, code = get(LIST)
        with lock:
            ls.append(ms)
            bad.append(1 if code >= 500 else 0)
        time.sleep(1)


cpu0, _ = proc()
w0 = time.time()
ths = [threading.Thread(target=status_worker, args=(k,)) for k in range(4)] + [threading.Thread(target=list_worker)]
peak = 0.0
for th in ths:
    th.start()
while any(th.is_alive() for th in ths):
    peak = max(peak, proc()[1])
    time.sleep(1)
for th in ths:
    th.join()
cpu1, rss = proc()
peak = max(peak, rss)
res.update({
    "status_requests": len(st), "status_p50_ms": pct(st, .5), "status_p95_ms": pct(st, .95), "status_max_ms": pct(st, 1),
    "list_requests": len(ls), "list_p50_ms": pct(ls, .5), "list_p95_ms": pct(ls, .95), "list_max_ms": pct(ls, 1),
    "server_cpu_pct_of_one_core": round(100 * (cpu1 - cpu0) / max(1e-9, time.time() - w0), 1),
    "server_rss_peak_mb": round(peak, 1), "timeouts_and_5xx": sum(bad),
})
json.dump(res, open(out, "w"), indent=2)

# Medium pass marks (the plan's table); the proposed ones are marked.
marks = [
    ("status p95 < 50 ms", res["status_p95_ms"], 50), ("list p95 < 50 ms", res["list_p95_ms"], 50),
    ("server CPU < 30% of a core", res["server_cpu_pct_of_one_core"], 30), ("server RSS < 512 MB", res["server_rss_peak_mb"], 512),
    ("timeouts and 5xx = 0", res["timeouts_and_5xx"], 0.5), ("first status after a cold start < 500 ms (proposed)", res["cold_status_big_team_ms"], 500),
]
print(f"{'measure':<58}{'value':>10}  result")
for name, v, lim in marks:
    print(f"{name:<58}{v!s:>10}  {'PASS' if v is not None and v < lim else 'FAIL'}")
print(f"cold: big-team status {res['cold_status_big_team_ms']} ms, small-team status {res['cold_status_small_team_ms']} ms, list {res['cold_list_ms']} ms")
