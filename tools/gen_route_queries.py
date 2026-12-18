#!/usr/bin/env python3
"""Generate coral-go/pkg/tunnel/routes_query.go: the query parameters each Coral route reads.

The Cloud Hub connector accepts, for a route, only the query parameters its handler
actually reads (anything else is refused). The list is derived by scanning the handlers
in coral-go/internal/server/routes that server.go registers, following helper calls that
receive the request. Parameters that name a file or directory are marked FILE and get the
strict path normalisation in pkg/tunnel/routes.go.

Only routes the tunnel lets through at some tier are listed: the generator asks the Go route
table (coral-go/internal/tools/routeshapes, which needs Go), so a route the tunnel refuses has no
entry and the table is never copied here (#3942).

Run from the repository root:  python3 tools/gen_route_queries.py [--out PATH]
Then review the diff: it is a security-relevant allowlist.
"""
import glob, re, subprocess, sys

ROOT = 'coral-go/internal/server'
OUT = 'coral-go/pkg/tunnel/routes_query.go'
if len(sys.argv) == 3 and sys.argv[1] == '--out':
    OUT = sys.argv[2]  # the drift test writes to a scratch file instead
elif len(sys.argv) != 1:
    sys.exit('usage: python3 tools/gen_route_queries.py [--out PATH]')
# Parameter names that carry a file or directory reference.
FILE_PARAMS = {'filepath', 'dir', 'path', 'worktree_path', 'working_directory', 'file', 'ref', 'cwd', 'folder', 'directory', 'root'}

# Parameters the shipped UI sends that a handler does not (yet) read, found by comparing the real UI's requests
# against this table (coral-hub internal/e2e TestChromeUIPass records them). Add here, with the reason, never
# loosen the table any other way.
EXTRA = {
    # The queue list kept these from when every handler's List pooled its reads (QueuesHandler.List reads only type). Since task #25656 the scan types
    # each Register method's handler by its receiver, so they would drop; kept so the tunnel table does not change in a route move. Whether to drop them is its own task.
    'GET /api/queues': {'board', 'compact', 'goal', 'project'},
    # The Analytics reads the Hub owner has (coral-hub #261001): router_board.go registers them on a handler made in the same line (routes.NewEfficiencyHandler(...).Efficiency), which the registration scan above does not follow.
    # What each handler reads: efficiency metric, group_by, range and team; inbox-vs-chat days and team; tasks range, group_by, reviews (a plain flag) and team (#21111: the Cost page's Team select);
    # and each from and to, the Analytics page's Custom range (task #24395, parseAnalyticsWindow).
    'GET /api/analytics/efficiency': {'metric', 'group_by', 'range', 'team', 'from', 'to'},
    'GET /api/analytics/inbox-vs-chat': {'days', 'team', 'from', 'to'},
    'GET /api/analytics/tasks': {'range', 'group_by', 'reviews', 'team', 'from', 'to'},
    'GET /api/analytics/task-costs': {'from', 'to'}, # the By task page: parseAnalyticsWindow reads them from q, which the scan does not follow (task #24405)
    # The all-boards goals read (#7260): ListAllGoals reads state and board from a url.Values it parsed itself (a mistyped query string is refused, not dropped), which the scan above does not follow.
    'GET /api/goals': {'state', 'board'},
    # Which artifact a shortened link means (#9841): resolveArtifactRefs reads the repeatable link from the query map, which the scan above does not follow (not named ref: that name is a file reference here).
    'GET /api/artifacts/resolve': {'link'},
    # facets (#13172): facets=team,by,goal, the distinct values of the matching set with their counts, each with its own filter left out (parseTeamArtifactQuery; a closed list of three words). Added on both artifact list rows, with the Hub told.
    # muted (#13172): muted=1|0, the files the Operator's inbox settings mute or the ones they do not (parseTeamArtifactQuery; a plain flag, only the Operator's own read marks a row muted). Added on both artifact list rows, with the Hub told.
    # waiting (#13172): waiting=1|0, the files that wait for the Operator by the server's own needs-you rule (parseTeamArtifactQuery; a plain flag). Added on both artifact list rows, with the Hub told.
    # read (#13162): Needs you's unread filter, read=0|1, applied by the computer before the page is cut (parseTeamArtifactQuery, a plain flag: no file reference). Added on both artifact list rows, with the Hub told.
    # The signed query of a relayed hub-auto-accept (#20882): ?allow=true or ?allow=false, the value the owner's device signed; HubOwnerSetAutoAccept requires it to equal its body (it compares the raw RawQuery, which the scan above does not follow).
    'POST /api/hub-auto-accept': {'allow'},
    # The Team Artifacts list's query (#4572): parseTeamArtifactQuery reads these from a url.Values it is handed, not from the request,
    # which the scan above does not follow. Search, filters, sort and cursor paging on the existing route.
    'GET /api/board/{}/artifacts': {'q', 'kind', 'origin', 'by', 'board', 'kept', 'starred', 'task', 'goal', 'tag', 'since', 'until', 'sort', 'cursor', 'versions', 'read', 'facets', 'muted', 'waiting', 'from', 'to', 'calendar'},
    # The version bar's team (#13999): artifactVersions reads board (the team whose series of the bytes is meant) in a registration the scan above does not follow (RegisterAgentArtifacts).
    'GET /api/artifacts/{}/versions': {'board'},
    # The cross-team artifact list (Goal #62): ListAllTeamArtifacts hands the team route's query parser a url.Values it parsed itself, plus team, limit and offset, which the scan above does not follow.
    'GET /api/team-artifacts': {'team', 'q', 'kind', 'origin', 'by', 'board', 'kept', 'starred', 'starred_first', 'digest', 'task', 'goal', 'tag', 'since', 'until', 'sort', 'cursor', 'limit', 'offset', 'versions', 'read', 'facets', 'muted', 'waiting', 'from', 'to', 'calendar', 'tz'},
    # The board message search (#4745): SearchMessages reads these from a url.Values it parsed itself (a mistyped query string is refused,
    # not dropped), which the scan above does not follow.
    'GET /api/board/{}/messages/search': {'q', 'from', 'mentions', 'since', 'until', 'sort', 'limit', 'cursor', 'for_subscriber'},
    # The agent events search (#4745): queryEvents reads these from a url.Values it parsed itself, which the scan above does not follow.
    'GET /api/sessions/live/{}/events': {'type', 'q', 'since', 'until', 'sort', 'cursor'},
    # The same search on a session's history events (#4779): GetSessionEvents hands queryAgentEvents the url.Values it parsed.
    'GET /api/sessions/history/{}/events': {'type', 'q', 'since', 'until', 'sort', 'cursor'},
    # The recorded hub UI sends limit with an agent's personal task list; SessionsHandler.ListTasks returns them all.
    'GET /api/sessions/live/{}/tasks': {'limit'},
    # file_explorer.js pages a directory listing with offset; the handler returns the first page regardless.
    'GET /api/sessions/live/{}/search-files': {'offset'},
    # The Agent UI routes are registered by SessionsHandler.RegisterAgentUI, which the registration scan above does not follow.
    # What the handlers read (internal/server/routes/agent_ui.go, agent_ui_request.go): the session, the pinned revision, the event cursor.
    'GET /api/agent/ui': {'session_id'},
    'GET /api/agent/ui/{}/content': {'session_id', 'revision'},
    'GET /api/agent/ui/{}/events': {'session_id', 'after'},
    'POST /api/agent/ui/{}/events': {'session_id'},
    'POST /api/agent/ui-request': {'session_id'},
    # The artifact route is registered by SessionsHandler.RegisterAgentArtifacts (not followed by the scan above). Since v1.4.12
    # (#3168) every artifact link is /api/artifacts/<digest>?v=2; the handler reads v and accepts only absent or 2 (#3179).
    'GET /api/artifacts/{}': {'v', 'open'},
    # The machine-wide list (#5575), the owner's: listAllArtifacts reads the page size, the cursor it gave and a board filter.
    'GET /api/artifacts': {'limit', 'cursor', 'board', 'starred'},
    # The comments on an artifact (#5176), registered by SessionsHandler.RegisterArtifactComments (not followed by the scan above):
    # listArtifactComments reads the thread state filter and the board a lock is read for, and series (#6459): with series=1 only, the earlier versions' comments marked with where their text stands in the version on show.
    # The shell's file viewer sends series=1 on every read (artifact_comments_api.js listComments), so through Coral Hub every Inbox click on a file was refused until it was listed (#13502).
    'GET /api/artifacts/{}/comments': {'state', 'board', 'series'},
    # A goal's thread (#20061, coral-hub's #253742): the owner's read of goal:<team>:<n> through the Hub, its own shape ({goal}, pkg/tunnel shapeOf keeps the name): board and state only, never series (a goal has no versions).
    'GET /api/artifacts/{goal}/comments': {'state', 'board'},
    # A diff file's thread (#20255, coral-hub's #256214): the owner's read of diff:<team>:<session>:<16 hex> through the Hub, its own shape ({diff}): board and state only, never series.
    'GET /api/artifacts/{diff}/comments': {'state', 'board'},
    # The calendar filter (task #25812; the two artifact routes above carry it too): calday.Parse(r.URL.Query()) reads from, to, calendar and tz from the whole query, which the scan does not follow; each list that has a calendar reads them.
    'GET /api/activity': {'from', 'to', 'calendar', 'tz'},
    'GET /api/sessions/history': {'from', 'to', 'calendar', 'tz'},
}

# Parameters a handler reads that Coral Hub never sends, refused through the tunnel (#3942, agreed with coral-hub):
# the agents' own history options and two the hub's tools stopped using. Remove a name here, with the reason, only when the
# hub needs it.
DROP = {
    # Operator decision actions inspect api_key only to refuse automation credentials
    # (#26554). It is never an accepted Hub query parameter on these routes.
    'POST /api/board/{}/artifacts/{}/review': {'api_key'},
    'POST /api/board/{}/asks/{}/answer': {'api_key'},
    'POST /api/board/{}/asks/{}/buttons/{}/claim': {'api_key'},
    'POST /api/board/{}/messages': {'api_key'},
    'POST /api/board/{}/tasks/{}/reply': {'api_key'},
    # Record for all agents (#13834, Security MUST B): ?all=1 records every match with no list shown to the Operator. The Hub never needs it (it sends the pairs the dry run listed); the handler also refuses it for a Hub caller.
    'POST /api/sessions/record-agents': {'all'},
    # The check by path runs a binary the caller names: the Operator's, on this computer only (the handler refuses a tunneled one, and the table does not carry it either).
    'GET /api/system/cli-check': {'binary'},
    # An agent's own history search (coral-agent): another session, its ancestors, the excerpt size.
    'GET /api/sessions/live/{}/history/search': {'target_session_id', 'include_ancestors', 'max_excerpt_chars'},
    'GET /api/sessions/live/{}/history/context': {'target_session_id'},
    # The token-usage team filter; the hub filters by board_name.
    'GET /api/token-usage': {'team_id'},
    # The poll's event count; coral-hub's capacity tool drops it in the same release.
    'GET /api/sessions/live/{}/poll': {'events_limit'},
}

# Parameters that accept only exact values. The spec token becomes name=a|b. The hub's machine feed connects with feed=hub
# (internal/background and coral-hub internal/feed): a dashboard-less client that must not consume the machine's pending UI
# notifications. Only that exact value is accepted through the tunnel; anything else (feed=, feed=Hub, feed=hub2, two values) is refused.
ENUM = {
    # The signed query of a relayed hub-auto-accept (#20882): exactly these two values, once; the setter compares the raw query byte for byte and requires it to match the body.
    'POST /api/hub-auto-accept': {'allow': ['true', 'false']},
    # The Skills page list through the Hub (#19627): only the three statuses the handler knows pass (a removed skill is never listed).
    'GET /api/skills': {'status': ['approved', 'pending', 'rejected']},
    # Needs you filtered to one kind (#13834): only a kind the answer counts passes.
    # One queue through the Hub (task #25576): only the three types the handler knows pass.
    'GET /api/queues/{}': {'type': ['resources', 'deploys', 'spend']},
    # The Queue tab's spread panel through the Hub (task #26297): only a window the page asks for passes (the handler takes up to the record's 90 days; the Hub reads a day or less).
    'GET /api/resource-spread': {'since': ['1h', '4h', '12h', '24h', '72h', '168h']},
    'GET /api/needs-you': {'kind': ['agent', 'question', 'wait', 'proposal', 'review', 'goal_done', 'skill']},
    # The preview of Record for all agents (#13834): only dry_run=1 passes, so the dry run and the confirm are two signed targets.
    'POST /api/sessions/record-agents': {'dry_run': ['1']},
    # diff=fields (#3281) only changes the feed's shape (partial rows for a dashboard); only that exact value passes.
    'GET /ws/coral': {'feed': ['hub'], 'diff': ['fields']},
    # One row per file (#11700): ordinary artifact lists use versions=newest. The Operator's decision-time legacy expansion uses versions=all on the owner-only cross-team route, with team/tag/name/uploader filters; other values stay refused.
    'GET /api/board/{}/artifacts': {'versions': ['newest']},
    # The starred series first (#13910): only starred_first=true passes.
    'GET /api/team-artifacts': {'versions': ['newest', 'all'], 'starred_first': ['true']},
    # The artifact link form (#3168): only v=2 passes; any other value or a second v is refused. open=1 (#11836, #11845) is the viewer's Open in new tab (a readable tab, not a download); only that exact value passes.
    'GET /api/artifacts/{}': {'v': ['2'], 'open': ['1']},
    # The New team and New agent folder checks (task #25090): check=1 asks whether a folder is there, and a missing or refused one is the answer {"missing": true} with 200, not a 403
    # the browser logs; only that exact value passes (the handler acts on "1" only).
    'GET /api/filesystem/list': {'check': ['1']},
    # The earlier versions' comments (#6459, #13502): the handler acts on series=1 only and ignores any other value, so only that exact value passes (the shell sends nothing else).
    'GET /api/artifacts/{}/comments': {'series': ['1']},
    # The token-usage summary without its per-session list (#9820, coral-hub): include accepts only totals; any other word is refused here as it is by the handler.
    'GET /api/token-usage/summary': {'include': ['totals']},
    # The prerequisite check (#4579, Launch tier): type is one of the agent types the handler knows (an UNKNOWN type answers found:true, so
    # it must never pass), source only the recheck word. A Go test keeps the types equal to agent.agentCLIs.
    'GET /api/system/cli-check': {'type': ['claude', 'agy', 'antigravity', 'gemini', 'codex', 'pi', 'opencode', 'hermes'], 'source': ['cli_recheck']},
}

# routes/routekit holds the shared paging helpers since task #25654, and since task #25656 the handlers live in packages under routes/: scan them all.
src = {f: open(f, encoding='utf-8').read() for f in glob.glob(ROOT + '/routes/**/*.go', recursive=True) if not f.endswith('_test.go')}
B = {}
for f, s in src.items():
    for p in re.split(r'\n(?=func )', s):
        m = re.match(r'func (?:\((\w+) \*?(\w+)\) )?(\w+)\(', p)
        if m:
            B[(m.group(2) or '', m.group(3))] = p

qre = re.compile(r'(?:Query\(\)\.Get|Query\(\)\.Has|\bq\.Get|\bq\.Has|\bquery\.Get|FormValue|PostFormValue)\("([A-Za-z0-9_\-]+)"\)')
# Helper calls that take the request and a literal parameter name, e.g. queryInt(r, "limit", 50).
qre3 = re.compile(r'\b(\w+)\(\s*r\s*,\s*"([A-Za-z0-9_\-]+)"')
# chi.URLParam(r, "name") reads a PATH parameter, not a query parameter.
NOT_QUERY = {'URLParam'}
qre2 = re.compile(r'Query\(\)\["([A-Za-z0-9_\-]+)"\]|\bq\["([A-Za-z0-9_\-]+)"\]')


def params(body, seen, depth=0):
    ps = set(qre.findall(body))
    for a, b in qre2.findall(body):
        ps.add(a or b)
    ps |= {lit for fn, lit in qre3.findall(body) if fn not in NOT_QUERY}
    if depth < 3:
        # Calls in the body only: the function's own signature "Name(w http.ResponseWriter, r *http.Request)" is not a
        # call, and matching it pulled in every handler of the same name (#3279).
        # r is the request; q is the url.Values a handler parsed from it (q := r.URL.Query(), #4713's parseHistoryListQuery(q)).
        # The r or q must be an argument, not a string literal's text: q.Get("q") is a read of the q parameter, never a call that
        # passes the request on, and following it pulled every function named Get (AgentDocsHandler.Get's audience) into the
        # eight search routes that read q (task #27705).
        for m in re.finditer(r'(?:\bh\.)?(\w+)\(([^()]*)\)', body[body.find('{') + 1:]):
            if not re.search(r'\b[rq]\b', re.sub(r'"(?:[^"\\]|\\.)*"|`[^`]*`', '""', m.group(2))):
                continue
            for (rt, fn), b2 in B.items():
                if fn == m.group(1) and (rt, fn) not in seen:
                    seen.add((rt, fn))
                    ps |= params(b2, seen, depth + 1)
    return ps


# A route may be registered through one middleware: r.With(routes.RefuseSignInLink).Post(...) (the generator missed these, and a regeneration dropped the
# notes, tasks, nudge and reminder routes' session_id / subscriber_id entries, which the Hub would then have refused: Security on #11342).
reg = re.compile(r'r(?:\.With\([^)]*\))?\.(Get|Post|Put|Patch|Delete)\("([^"]+)",\s*([\w\.]+)\)')
# The routes are registered in router.go since #3825 split buildRouter out of server.go; read every non-test file of the
# package (sorted, so the output never depends on directory order), so a later move can't hide the routes again.
sv = '\n'.join(open(f, encoding='utf-8').read() for f in sorted(glob.glob(ROOT + '/*.go')) if not f.endswith('_test.go'))
# The handler type behind each variable a route is registered on (boardHandler := routes.NewBoardHandler(...)),
# so a method is matched on its own type: BoardHandler.ListTasks and SessionsHandler.ListTasks used to pool their
# parameters (#3279).
htype = {v: t for v, t in re.findall(r'(?:\bs\.)?(\w+)\s*:?=\s*routes\.New(\w+)\(', sv)}
rows = {}
# Since task #25656 the handler packages under routes/ register their own routes in a Register method (r.Get("/api/token-usage", h.ListUsage)):
# there the handler variable is the method's receiver, so its type is the receiver's, not whatever an "h :=" in server/*.go names.
regs = [(m.groups(), None) for m in reg.finditer(sv)]
for f in sorted(glob.glob(ROOT + '/routes/*/*.go')):
    if f.endswith('_test.go'):
        continue
    for p in re.split(r'\n(?=func )', open(f, encoding='utf-8').read()):
        rm = re.match(r'func \((\w+) \*?(\w+)\) ', p)
        regs += [(m.groups(), (rm.group(1), rm.group(2)) if rm else None) for m in reg.finditer(p)]
for (meth, route, h), recv in regs:
    name = h.split('.')[-1]
    if recv:
        want = recv[1] if '.' in h and h.split('.')[-2] == recv[0] else None
    else:
        want = htype.get(h.split('.')[-2]) if '.' in h else None
    ps = set()
    for (rt, fn), b in B.items():
        if fn == name and rt and (want is None or rt == want):
            ps |= params(b, set())
    # Names that are PATH parameters of this very route are not query parameters (handlers read them through
    # helpers such as chi.URLParam or local wrappers that also take (r, "name")).
    ps -= set(re.findall(r'\{([^}]+)\}', route))
    shape = meth.upper() + ' ' + re.sub(r'\{[^}]*\}', '{}', route)
    rows.setdefault(shape, set()).update(ps)

for shape, extra in EXTRA.items():
    rows.setdefault(shape, set()).update(extra)
for shape, drop in DROP.items():
    assert drop <= rows.get(shape, set()), (shape, drop - rows.get(shape, set()))  # a stale entry fails loudly
    rows[shape] -= drop

# Only routes the tunnel allows at some tier: ask the Go table.
allowed = subprocess.run(['go', 'run', './internal/tools/routeshapes'], cwd='coral-go', check=True, capture_output=True,
                         text=True, input='\n'.join(sorted(rows)) + '\n').stdout.split('\n')
allowed = {line for line in allowed if line}
rows = {shape: ps for shape, ps in rows.items() if shape in allowed}

# A route the tunnel allows, still registered, keeps its entry: a regeneration that loses one (a handler's reads moved into a helper the scan does
# not follow, e.g. a call whose arguments have parentheses) would make the Hub strip or refuse that route's query. Task #24395 lost
# GET /api/token-usage/by-team's since this way. Compared with the committed table, whichever --out this run writes.
COMMITTED = 'coral-go/pkg/tunnel/routes_query.go'
try:
    before = set(re.findall(r'^\t"([A-Z]+ [^"]+)":', open(COMMITTED, encoding='utf-8').read(), re.M))
except FileNotFoundError:
    before = set()
lost = sorted(shape for shape in before if shape in allowed and not rows.get(shape))
if lost:
    sys.exit('these routes are registered and let through but lost every query parameter (follow the handler\'s reads, or list them in EXTRA): ' + ', '.join(lost))

lines = []
for shape in sorted(rows):
    if not rows[shape]:
        continue
    enum = ENUM.get(shape, {})
    assert set(enum) <= rows[shape], (shape, enum)
    spec = ','.join(sorted(p + ('*' if p in FILE_PARAMS else '') + ('=' + '|'.join(enum[p]) if p in enum else '') for p in rows[shape]))
    lines.append('\t"%s": "%s",' % (shape, spec))

open(OUT, 'w', encoding='utf-8', newline='\n').write('''// Code generated by tools/gen_route_queries.py; DO NOT EDIT BY HAND. Review the diff of a regeneration.

package tunnel

// routeQueries lists, per route shape ("METHOD /path/{}/more"), the query parameters the
// Coral handler reads. A name ending in "*" is a file or directory reference. A route not
// listed here accepts no query parameters at all. "name=a|b" accepts only those exact values, once.
var routeQueries = map[string]string{
%s
}
''' % '\n'.join(lines))
subprocess.run(['gofmt', '-w', OUT], check=True)
print('wrote', OUT, len(lines), 'routes with query parameters')
