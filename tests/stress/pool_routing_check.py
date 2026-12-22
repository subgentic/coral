#!/usr/bin/env python3
"""Reads the board's task list (coral-board task list --all --json) for pool_routing.sh. Usage: pool_routing_check.py FILE COMMAND PREFIX [MEMBER_PREFIX]

  open     how many tasks whose title starts with PREFIX are not finished
  mine     "id assignee" for each such task that is assigned and waiting or in progress
  holders  members holding more than one active task (assigned and pending, or in progress), "member:ids"; titles starting with PREFIX, or every title with PREFIX "*"
  held     "member" lines: every member who holds an active task
  assignee the assignee of the task with the exact title PREFIX
  id       the id of the task with the exact title PREFIX
  status   the status of the task with the exact title PREFIX
  ids      ids of the tasks whose title starts with PREFIX, oldest first
  unassigned  how many such tasks have no assignee
"""
import json, os, sys

os.environ["CORAL_TELEMETRY_DISABLED"] = "1"  # our own runs send no usage events (#4936)

ACTIVE = ("pending", "in_progress")
DONE = ("completed", "cancelled", "skipped")

def main():
    path, cmd, prefix = sys.argv[1], sys.argv[2], sys.argv[3]
    tasks = json.load(open(path))
    if isinstance(tasks, dict):
        tasks = tasks.get("tasks") or []
    sel = [t for t in tasks if prefix == "*" or (t.get("title") or "").startswith(prefix)]
    if cmd == "open":
        print(sum(1 for t in sel if t["status"] not in DONE))
    elif cmd == "mine":
        for t in sel:
            if t["status"] in ACTIVE and t.get("assigned_to"):
                print(t["id"], t["assigned_to"])
    elif cmd in ("holders", "held"):
        by = {}
        for t in tasks:
            if t["status"] in ACTIVE and t.get("assigned_to") and (prefix == "*" or (t.get("title") or "").startswith(prefix)):
                by.setdefault(t["assigned_to"], []).append(t["id"])
        for m, ids in sorted(by.items()):
            if cmd == "held" or len(ids) > 1:
                print(m if cmd == "held" else "%s:%s" % (m, ",".join(map(str, ids))))
    elif cmd in ("assignee", "id", "status"):
        for t in tasks:
            if t.get("title") == prefix:
                print({"assignee": t.get("assigned_to") or "", "id": t["id"], "status": t["status"]}[cmd])
                return
        print("")
    elif cmd == "ids":
        print(" ".join(str(t["id"]) for t in sorted(sel, key=lambda t: t["id"])))
    elif cmd == "unassigned":
        print(sum(1 for t in sel if not t.get("assigned_to") and t["status"] not in DONE))
    else:
        sys.exit("unknown command " + cmd)

main()
