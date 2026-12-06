# Seeds a busy Analytics data dir (task #24394 seed, reused by #24599): 12 boards, 300 agents, 24k tasks,
# 310k board messages, 882k token rows, 418k call metrics. Deterministic (random.seed). The data dir must
# already hold the schema (start and stop that build of coral on it once first). Usage: python3 seed.py <datadir>
import sqlite3, sys, random, uuid, json, datetime as dt
ddir = sys.argv[1]
random.seed(24394)
now = dt.datetime.utcnow().replace(minute=0, second=0, microsecond=0)  # the seeded month ends at this hour, so the default range is busy whenever it runs (task #24645)
def iso(t): return t.strftime('%Y-%m-%dT%H:%M:%SZ')
con = sqlite3.connect(ddir + '/sessions.db', timeout=30)
bcon = sqlite3.connect(ddir + '/messageboard.db', timeout=30)
NB = 12
boards = [(f'seed-team-{i}', f'Seed Team {i}') for i in range(NB)]
t0 = now - dt.timedelta(days=30)
for i, (bid, label) in enumerate(boards):
    bcon.execute('insert or ignore into boards(id,label,created_at,created_by) values (?,?,?,?)', (bid, label, iso(t0), 'seed'))
    con.execute('insert or ignore into teams(id,name,config_json,status,working_dir,created_at,updated_at) values (?,?,?,?,?,?,?)', (i + 1, label, '{}', 'running', '/tmp/seed', iso(t0), iso(now)))
roles = ['Orchestrator', 'Lead Developer', 'Backend Dev', 'Frontend Dev', 'QA Engineer', 'Security Reviewer', 'DevOps', 'UI/UX']
agents = []
for n in range(300):
    b = n % NB
    name = f'{roles[n % len(roles)]} {n // len(roles) + 1}'
    agents.append((name + f' T{b}', boards[b][0], b + 1, str(uuid.uuid4()), 'claude' if n % 6 else 'codex'))
for name, bid, tid, sid, at in agents:
    bcon.execute('insert or ignore into board_subscribers(project,session_id,job_title,subscribed_at) values (?,?,?,?)', (bid, sid, name, iso(t0)))
models = ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']
rows = []; total = 0
for name, bid, tid, sid, at in agents:
    rows = []
    for h in range(0, 2940):
        if True:
            t = t0 + dt.timedelta(seconds=h * 880 + random.randint(0, 800))
            inp = random.randint(2_000, 90_000); out = random.randint(500, 20_000)
            cr = random.randint(50_000, 900_000); cw = random.randint(1_000, 60_000)
            rows.append((sid, name, at, tid, bid, inp, out, inp + out + cr + cw, round((inp * 3 + out * 15 + cr * .3 + cw * 3.75) / 1e6, 4), random.randint(1, 30), iso(t), cr, cw, iso(t0), iso(t), 'jsonl', random.choice(models)))
    con.executemany('insert or ignore into token_usage(session_id,agent_name,agent_type,team_id,board_name,input_tokens,output_tokens,total_tokens,cost_usd,num_turns,recorded_at,cache_read_tokens,cache_write_tokens,session_start_at,last_activity_at,source,model) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rows)
    total += len(rows)
print('token_usage', total)
tasks = []
for i in range(24000):
    name, bid, tid, sid, at = random.choice(agents)
    c = t0 + dt.timedelta(minutes=random.randint(0, 30 * 1440))
    cl = c + dt.timedelta(minutes=random.randint(1, 60)); co = cl + dt.timedelta(minutes=random.randint(5, 600))
    done = random.random() < 0.9 and co < now
    tasks.append((bid, f'Seed task {i}: ' + 'x' * random.randint(10, 80), 'body ' * random.randint(5, 30), 'completed' if done else 'pending', random.choice(['critical', 'high', 'medium', 'low']), 'Orchestrator', name if done else None, name if done else None, 'done' if done else None, iso(c), iso(cl) if done else None, iso(co) if done else None, iso(co if done else c), sid if done else None, round(random.random() * 8, 3) if done else None, random.randint(1000, 500000) if done else None, random.randint(500, 80000) if done else None, 'seed instructions'))
bcon.executemany('insert into board_tasks(board_id,title,body,status,priority,created_by,assigned_to,completed_by,completion_message,created_at,claimed_at,completed_at,last_activity_at,session_id,cost_usd,input_tokens,output_tokens,initial_instructions) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', tasks)
print('tasks', len(tasks))
msgs = []
for i in range(310000):
    name, bid, tid, sid, at = random.choice(agents)
    t = t0 + dt.timedelta(seconds=random.randint(0, 30 * 86400))
    msgs.append((bid, sid, f'{name}: ' + ('seeded board line %d. ' % i) * random.randint(1, 5), iso(t), sid))
bcon.executemany('insert into board_messages(project,session_id,content,created_at,subscriber_id) values (?,?,?,?,?)', msgs)
print('messages', len(msgs))
cm = []
for i in range(418000):
    name, bid, tid, sid, at = random.choice(agents)
    t = t0 + dt.timedelta(seconds=random.randint(0, 30 * 86400))
    cm.append((random.choice(['api', 'cli']), random.choice(['board_read', 'board_post', 'task_list', 'task_claim', 'search']), name, sid, tid, bid, 'GET', 200, random.randint(1, 900), 0, iso(t)))
con.executemany('insert into call_metrics(call_type,operation,agent_name,session_id,team_id,board_name,method,status_code,duration_ms,is_error,created_at) values (?,?,?,?,?,?,?,?,?,?,?)', cm)
print('call_metrics', len(cm))
con.commit(); bcon.commit()
for t in ['token_usage', 'call_metrics']:
    print(t, con.execute(f'select count(*) from {t}').fetchone()[0])
for t in ['board_tasks', 'board_messages', 'board_subscribers']:
    print(t, bcon.execute(f'select count(*) from {t}').fetchone()[0])
