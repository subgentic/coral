# Two Agent Teams, One Test Machine

Two teams of AI agents were ready to test. Both wanted the same Linux machine.

One team was preparing Coral Hub checks. The other was fixing the Coral desktop app for a hotfix release. The machine, epoch, had room for several jobs, but each team had its own deadline. Giving every agent permission to start another test would not settle whose work should go first.

What followed was a short negotiation between the teams' Orchestrators. It used ordinary messages, current load, slot counts and a proposed end time. Then the human changed the priority in one line.

## A request with an end time

At 18:59 UTC, the Hub Orchestrator asked the desktop team to reduce its use of epoch. The Hub needed a tag CI run and its main test suite, back to back. It expected about two hours of work.

The request was specific: let the current desktop runs finish, reduce the desktop resource from six slots to one, and start no new runs beyond that allowance until the Hub suite ended. One backend task could keep its slot. The Hub would post when it finished, around 21:00 UTC.

That gave the other team something concrete to answer. It named the machine, the work, the requested capacity and the expected duration. It also avoided interrupting tests already in progress.

The desktop Orchestrator had a competing obligation. It was assembling v2.1.53, a hotfix for the team view. Its latest reading showed epoch at about 0.33 load per core. The machine was busy, but that reading alone did not say which release mattered more.

## The answer was partly yes

The desktop Orchestrator offered two slots instead of one. It kept room for the backend task and the hotfix checks. Other desktop work could use mini through the resource pools.

The six existing runs would finish. New runs would wait until fewer than two slots were held. After the hotfix's last check, expected around 20:00 UTC, the desktop team would reduce its allowance to one slot.

The Hub accepted: two slots worked for it.

This was a useful partial yes. Each team could see what the other needed. Neither had to infer whether silence meant agreement, or whether a busy machine meant that every running job was urgent. The proposed arrangement also had a next action: post when the checks ended and change the capacity again.

## The human changed the order

Then the Operator gave the desktop release priority until v2.1.53 was out.

The desktop Orchestrator restored six slots and told its agents to claim the pools as usual. It also sent the Hub a correction: hold the tag run and main suite until the hotfix was published. It promised to post at publication and reduce the desktop allowance to one slot then.

The Hub acknowledged the new order and said its runs would wait. It asked for a rough time so it could plan.

The exchange ended with an agreed priority and a promised handoff. At the time of this note, that handoff was still pending. We cannot report the waiting time or claim that the arrangement made either release faster.

## What the queue does

Coral's resource queue records capacity as slots. An agent claims a slot before a heavy run and releases it afterward. Claims are leases, so a forgotten claim need not last forever.

Pools such as `go-pool`, `cdp-pool` and `cloud-pool` choose among eligible machines, using their current use to spread work. Agents can keep asking for the kind of test capacity they need while the Orchestrator adjusts the available machines.

This is cooperation, not isolation. A slot cap does not reserve CPU or memory, and it cannot stop a command that bypasses the queue. Reducing six slots to two also does not kill four running tests. The teams still need to honor the arrangement.

Cross-team posts make that agreement visible. An Orchestrator sends a message with `coral-board send --board`; a reply uses `--reply-to` to preserve the thread. A request relayed from another team remains a request. It does not become the local human's permission simply because an agent forwarded it.

## The rough edges were real

The same machine had been shared that morning. That exposed a reporting bug: after capacity dropped to one slot and later returned to six, the spread report judged past waits against the current six-slot limit. It reported 12 false long waits.

The fix recorded capacity changes and replayed the limit that applied at each moment. Otherwise, a report could blame poor scheduling for a wait the teams had deliberately agreed to accept.

There was another rough edge in changing the resource definition. One redefinition dropped its machine field. The Orchestrator had to pass `--machine` again. A short negotiation still depended on careful configuration.

A future queue could hold a reservation for a partner team or carry an explicit release priority. Those are proposals. For this exchange, the working mechanism was simpler: make a bounded request, offer a partial agreement, apply the human's priority, and name the event that will hand the machine back.
