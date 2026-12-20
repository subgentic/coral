import { reef } from './scene.js';
// The read-only Reef consumes the local board feed; message bodies never enter its model.
import { browserLocal } from '../safe_storage.js';
import { serverFetch } from '../server_base.js';
import { markHidden } from '../visible_marks.js';
import { enhanceTeamSelect } from '../team_picker.js'; // the one team picker (task #26578)
document.documentElement.dataset.theme =
  new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark';
var DEF = {},
  IDS = [],
  S,
  selected = 'otto',
  mode = 'live',
  playing = false,
  speed = 1,
  tSim = 0;
var reduced = matchMedia('(prefers-reduced-motion: reduce)'),
  timeline = [],
  baseline = [],
  cursor = 0,
  windowFrom = Date.now() - 3600000,
  windowTo = Date.now(),
  lastFrame = 0,
  nextPoll = 0,
  busy = false,
  generation = 0;
function text(v) {
  return markHidden(String(v || ''), { strict: true });
}
function reset() {
  S = { ag: {}, tasks: {}, order: [], landed: 0, log: [] };
  for (const id of IDS) S.ag[id] = { state: 'idle', ctx: 0 };
}
function health() {
  return {
    score: Math.min(1, IDS.filter((id) => S.ag[id].state === 'waiting').length * 0.15),
    pile: S.order.filter((id) => S.tasks[id].status === 'pile').length,
  };
}
function hhmm(t, zone = false) {
  return new Date(windowFrom + t * 60000).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(zone ? { timeZoneName: 'short' } : {}),
  });
}
function $(id) {
  return document.getElementById(id);
}
function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}
function mix(a, b, k) {
  var p = function (h, i) {
      return parseInt(h.substr(1 + i * 2, 2), 16);
    },
    o = '#';
  for (var i = 0; i < 3; i++) {
    var v = Math.round(p(a, i) + (p(b, i) - p(a, i)) * k);
    o += (v < 16 ? '0' : '') + v.toString(16);
  }
  return o;
}
var KO = {
  skin: ['#f6d7bd', '#e8bf9a', '#d1a074', '#a9744f', '#7a4f33', '#4f3222'],
  style: ['Short', 'Long', 'Bun', 'Curly', 'None'],
  hair: ['#1d1a1a', '#3a2a22', '#6b4423', '#d9b25f', '#a8432a', '#b3b3ba', '#3f7fd0'],
  apron: ['#2e9c86', '#e4572e', '#7b5cd6', '#d9a520', '#39445a'],
};
var KNAME = {
  skin: ['Very light', 'Light', 'Medium', 'Tan', 'Brown', 'Deep brown'],
  hair: ['Black', 'Dark brown', 'Brown', 'Blond', 'Red', 'Grey', 'Blue'],
  apron: ['Teal', 'Orange', 'Purple', 'Yellow', 'Slate'],
};
var keeper = { skin: 1, style: 0, hair: 1, apron: 0 };
try {
  var kv = JSON.parse(browserLocal.get('reefKeeper') || 'null');
  if (kv)
    for (var kk in keeper)
      if (typeof kv[kk] === 'number' && KO[kk][kv[kk]] !== undefined) keeper[kk] = kv[kk];
} catch (e) {}
var kq = /[?&]keeper=(\d)(\d)(\d)(\d)/.exec(location.search);
if (kq) {
  ['skin', 'style', 'hair', 'apron'].forEach(function (k, i) {
    if (KO[k][+kq[i + 1]] !== undefined) keeper[k] = +kq[i + 1];
  });
}
function keeperLook() {
  var st = $('portrait').style,
    sk = KO.skin[keeper.skin],
    sn = KO.style[keeper.style];
  st.setProperty('--kskin', sk);
  st.setProperty('--kskin2', mix(sk, '#3a1a0a', 0.16));
  st.setProperty('--kmouth', mix(sk, '#2a0a0a', 0.55));
  st.setProperty('--khair', KO.hair[keeper.hair]);
  st.setProperty('--kapron', KO.apron[keeper.apron]);
  [
    ['hairShort', 'Short'],
    ['hairLong', 'Long'],
    ['hairBackLong', 'Long'],
    ['hairBun', 'Bun'],
    ['hairBackBun', 'Bun'],
    ['hairCurly', 'Curly'],
  ].forEach(function (h) {
    $(h[0]).style.display = h[1] === sn ? '' : 'none';
  });
  ['skin', 'style', 'hair', 'apron'].forEach(function (k) {
    var row = $({ skin: 'kSkin', style: 'kStyle', hair: 'kHair', apron: 'kApron' }[k]);
    Array.prototype.forEach.call(row.querySelectorAll('button'), function (b, i) {
      b.setAttribute('aria-pressed', i === keeper[k] ? 'true' : 'false');
    });
  });
}
['skin', 'style', 'hair', 'apron'].forEach(function (k) {
  var row = $({ skin: 'kSkin', style: 'kStyle', hair: 'kHair', apron: 'kApron' }[k]);
  KO[k].forEach(function (v, i) {
    var b = document.createElement('button');
    if (k === 'style') b.textContent = v;
    else {
      b.className = 'sw';
      b.style.background = v;
      b.setAttribute('aria-label', KNAME[k][i]);
      b.title = KNAME[k][i];
    }
    b.onclick = function () {
      keeper[k] = i;
      keeperLook();
      try {
        browserLocal.set('reefKeeper', JSON.stringify(keeper));
      } catch (e) {}
    };
    row.appendChild(b);
  });
});
keeperLook();
function swimmers() {
  return IDS.filter((id) => S.ag[id].state !== 'asleep');
}
function panels() {
  if (!S) return;
  const team = swimmers().map((id) => ({
    ...DEF[id],
    id,
    state: S.ag[id].state,
    load: S.ag[id].known ? Math.round(S.ag[id].ctx) : null,
  }));
  const count = Math.max(1, Math.ceil(team.length / capacity));
  page = Math.min(page, count - 1);
  $('pages').hidden = count === 1;
  $('page').textContent = page + 1 + ' / ' + count;
  $('prev').disabled = !page;
  $('next').disabled = page + 1 >= count;
  scene.setTeam(team.slice(page * capacity, (page + 1) * capacity));
  $('goalText').textContent =
    S.landed +
    ' of ' +
    S.order.length +
    ' tasks landed in this window · ' +
    health().pile +
    ' awaiting review';
  $('sail').max = Math.max(1, S.order.length);
  $('sail').value = S.landed;

  $('clock').textContent = hhmm(tSim, true);
  $('seek').value = String(tSim);
  var a = S.ag[selected],
    d = DEF[selected];
  $('info').replaceChildren();
  if (d)
    for (const [k, v] of [
      ['Who', d.name],
      ['Role', d.role],
      ['State', a.state],
      ['Context', a.known ? Math.round(a.ctx) + '% full' : 'Unknown'],
    ]) {
      const dt = document.createElement('dt'),
        dd = document.createElement('dd');
      dt.textContent = k;
      dd.textContent = v;
      $('info').append(dt, dd);
    }
  const h = health(),
    headline = document.createElement('p'),
    glass = document.createElement('p');
  headline.className = h.score < 0.15 ? 'ok' : 'bad';
  headline.textContent =
    h.score < 0.15
      ? 'The water is clear.'
      : h.score < 0.5
        ? 'The water is getting cloudy.'
        : 'The water is cloudy.';
  glass.className = 'glass';
  glass.textContent =
    'At the glass for you: ' +
    (IDS.filter((id) => S.ag[id].state === 'waiting')
      .map((id) => DEF[id].name)
      .join(', ') || 'nobody');
  $('health').replaceChildren(headline, glass);
  $('log').replaceChildren(
    ...S.log
      .slice(-7)
      .reverse()
      .map((e) => {
        const li = document.createElement('li');
        li.textContent = hhmm(e.t) + ' ' + e.x;
        if (e.tone) li.className = e.tone;
        return li;
      }),
  );
  for (const button of $('chips').children) {
    const id = button.dataset.id;
    button.dataset.state = S.ag[id].state;
    button.setAttribute('aria-label', DEF[id].name + ', ' + S.ag[id].state);
    button.setAttribute('aria-pressed', String(id === selected));
  }
  paint();
}
function rolePattern(role) {
  if (/\b(orchestrator)\b/i.test(role)) return 'Orchestrator';
  if (/\b(qa|tester|test)\b/i.test(role)) return 'Tester';
  if (/\b(reviewer|security)\b/i.test(role)) return 'Reviewer';
  if (/\b(writer|documentation)\b/i.test(role)) return 'Writer';
  if (/\b(dev|developer|engineer|builder)\b/i.test(role)) return 'Builder';
  return '';
}

function roster(members) {
  DEF = {};
  IDS = [];
  page = 0;
  const chips = $('chips');
  chips.replaceChildren();
  members.forEach((m, i) => {
    const pattern = rolePattern(m.role || '');
    const id = pattern === 'Orchestrator' && !DEF.otto ? 'otto' : 'a' + i;
    const name = text(m.name);
    DEF[id] = { name, role: text(m.role), pattern };
    IDS.push(id);
    const button = document.createElement('button');
    button.textContent = name;
    Object.assign(button.dataset, { id, agentName: name, rolePattern: pattern });
    button.onclick = () => {
      selected = id;
      const position = swimmers().indexOf(id);
      if (position >= 0) page = Math.floor(position / capacity);
      panels();
      scene.follow(id);
      paint();
    };
    chips.append(button);
  });
  selected = IDS[0];
  reset();
}
function includeEventMembers(members, events) {
  const result = [...members],
    names = new Set(result.map((m) => text(m.name)));
  for (const event of events) {
    if (event.agent && !names.has(text(event.agent))) {
      names.add(text(event.agent));
      result.push({ name: event.agent, role: '', state: 'unknown' });
    }
  }
  return result;
}
function refreshRoster(members, events) {
  const previousPage = page;
  const oldDefs = DEF,
    oldState = S,
    oldSelected = DEF[selected]?.name;
  const merged = includeEventMembers(
    [
      ...IDS.map((id) => ({ name: DEF[id].name, role: DEF[id].role })),
      ...members.filter((m) => !IDS.some((id) => DEF[id].name === text(m.name))),
    ],
    events,
  );
  if (merged.length === IDS.length) return;
  const states = new Map(Object.keys(oldDefs).map((id) => [oldDefs[id].name, oldState.ag[id]]));
  roster(merged);
  page = previousPage;
  for (const id of IDS)
    if (states.has(DEF[id].name)) S.ag[id] = states.get(DEF[id].name);
    else S.ag[id].state = 'unknown';
  applyMembers(members.filter((m) => !states.has(text(m.name))));
  S.tasks = oldState.tasks;
  S.order = oldState.order;
  S.landed = oldState.landed;
  S.log = oldState.log;

  selected = IDS.find((id) => DEF[id].name === oldSelected) || selected;
}
function applyMembers(members) {
  members.forEach((m) => {
    const id = IDS.find((id) => DEF[id].name === text(m.name));
    if (!id) return;
    const a = S.ag[id];
    a.state = ['working', 'idle', 'error', 'waiting', 'asleep', 'archived', 'stopped', 'unknown'].includes(
      m.state,
    )
      ? m.state
      : 'unknown';
    a.known = Number.isFinite(m.context_pct);
    a.ctx = a.known ? clamp(m.context_pct, 0, 100) : 0;
  });
}
function applyEvent(e) {
  const id = IDS.find((id) => DEF[id].name === text(e.agent)),
    a = id && S.ag[id];
  const states = {
    'agent.error': 'error',
    'agent.working': 'working',
    'agent.idle': 'idle',
    'agent.waiting': 'waiting',
    'agent.stopped': 'stopped',
    'agent.reset': 'idle',
    'agent.slept': 'asleep',
    'agent.woke': 'working',
    'agent.launched': 'working',
    'agent.restarted': 'working',
  };
  if (a && states[e.kind]) {
    a.state = states[e.kind];
  }
  if (a && e.kind === 'agent.context' && Number.isFinite(e.pct)) {
    a.ctx = clamp(e.pct, 0, 100);
    a.known = true;
  }
  if (a && e.kind === 'agent.compact') {
    a.ctx = 0;
  }
  if (e.task && Number.isSafeInteger(e.task.id)) {
    const k = e.task.id;
    if (!S.tasks[k]) {
      S.tasks[k] = { id: k, status: 'queued', holder: null };
      S.order.push(k);
    }
    const t = S.tasks[k];
    if (e.kind === 'task.assigned' && id) {
      t.holder = id;
      t.status = 'held';
      a.task = k;
    }
    if (e.kind === 'review.requested') {
      t.status = 'pile';
      t.holder = null;
    }
    if (e.kind === 'task.completed' || (e.kind === 'review.verdict' && e.verdict === 'approved')) {
      if (t.status !== 'landed') S.landed++;
      t.status = 'landed';
      t.holder = null;
    }
    if (e.kind === 'review.verdict' && e.verdict === 'rejected') t.status = 'queued';
  }

  const who = text(e.by || e.agent || 'An agent');
  const sentences = {
    'task.assigned': [who + ' took a task'],
    'review.requested': [who + ' sent a task for review'],
    'task.completed': [who + ' finished a task', 'ok'],
    'agent.waiting': [who + ' is waiting for you', 'bad'],
    'agent.slept': [who + ' went to sleep'],
    'agent.woke': [who + ' woke up'],
    'agent.launched': [who + ' joined'],
    'agent.stopped': [who + ' stopped'],
    'agent.compact': [who + ' is compacting'],
    post: [who + ' posted'],
    crossboard: [e.dir === 'in' ? 'A message came from another team' : 'A message went to another team'],
  };
  const sentence =
    e.kind === 'review.verdict'
      ? e.verdict === 'approved'
        ? [who + ' approved a task: landed', 'ok']
        : e.verdict === 'rejected'
          ? [who + ' sent a task back', 'bad']
          : null
      : sentences[e.kind];
  if (sentence) {
    S.log.push({ t: (Date.parse(e.t) - windowFrom) / 60000, x: sentence[0], tone: sentence[1] || '' });
    if (S.log.length > 7) S.log.shift();
  }
}
function seek(t) {
  tSim = t;
  reset();
  applyMembers(baseline);
  cursor = 0;
  while (cursor < timeline.length && Date.parse(timeline[cursor].t) <= windowFrom + t * 60000)
    applyEvent(timeline[cursor++]);
  panels();
}
async function read(path) {
  const team = $('reef-team').value;
  if (!team) throw Error('No teams on this computer.');
  const r = await serverFetch(
    'local',
    '/api/board/' + encodeURIComponent(team) + '/reef' + path,
  );
  if (!r.ok)
    throw Error(
      r.status === 404
        ? 'Reef feed is not available for this team yet.'
        : 'Could not read the Reef (' + r.status + ').',
    );
  return r.json();
}
function windowRange() {
  windowTo = Date.now();
  windowFrom = $('reef-window').value === 'today' ? new Date().setHours(0, 0, 0, 0) : windowTo - 3600000;
  $('seek').max = String((windowTo - windowFrom) / 60000);
}
async function history(from, to, version) {
  let out = [],
    seen = new Set(),
    at = from;
  for (let page = 0; page < 20; page++) {
    const data = await read(
      '?' +
        new URLSearchParams({
          from: new Date(at).toISOString(),
          to: new Date(to).toISOString(),
          limit: '2000',
        }),
    );
    if (version !== generation) return null;
    for (const e of data.events || [])
      if (!seen.has(e.id) && Number.isFinite(Date.parse(e.t))) {
        seen.add(e.id);
        out.push(e);
      }
    if (!data.truncated) return { ...data, events: out };
    const next = Date.parse(data.next);
    if (!Number.isFinite(next) || next <= at) throw Error('Replay history could not advance.');
    at = next;
  }
  throw Error('This window has too many events. Choose the last hour.');
}
async function load() {
  seenEvents.clear();
  const version = ++generation;
  playing = false;
  if (!$('reef-team').value) {
    busy = false;
    $('reef-status').textContent = 'No teams on this computer.';
    return;
  }
  busy = true;
  $('reef-status').textContent = 'Reading the Reef…';
  try {
    windowRange();
    if (mode === 'live') {
      const data = await read('/now');
      if (version !== generation) return;
      baseline = data.members || [];
      roster(baseline);
      applyMembers(baseline);
      timeline = [];
      nextPoll = Date.parse(data.now) || Date.now();
      tSim = (nextPoll - windowFrom) / 60000;
      panels();
    } else {
      const data = await history(windowFrom, windowTo, version);
      if (!data) return;
      baseline = (data.members || []).map((m) => ({
        ...m,
        ...(m.state_at_from || { state: 'unknown' }),
        context_pct: m.state_at_from?.context_pct,
      }));
      timeline = data.events.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
      baseline = includeEventMembers(baseline, timeline);
      roster(baseline);
      seek(0);
    }
    $('reef-status').textContent = baseline.length
      ? 'Names and roles only. No message text.'
      : 'No members in this team.';
  } catch (e) {
    if (version === generation) $('reef-status').textContent = e.message;
  } finally {
    if (version === generation) busy = false;
  }
}
var seenEvents = new Set();
async function poll() {
  if (mode !== 'live' || busy || document.hidden || !$('reef-team').value) return;
  const version = generation;
  busy = true;
  try {
    const to = Date.now(),
      data = await history(nextPoll, to, version);
    if (!data) return;
    tSim = (to - windowFrom) / 60000;
    refreshRoster(data.members || [], data.events);
    for (const e of data.events)
      if (!seenEvents.has(e.id)) {
        seenEvents.add(e.id);
        applyEvent(e);
      }
    nextPoll = Date.parse(data.to) || to;
    while (seenEvents.size > 4000) seenEvents.delete(seenEvents.values().next().value);
    panels();
    $('reef-status').textContent = 'Live · updated ' + hhmm((Date.now() - windowFrom) / 60000, true);
  } catch (e) {
    $('reef-status').textContent = e.message + ' Retrying.';
  } finally {
    if (version === generation) busy = false;
  }
}
function setMode(m) {
  mode = m;
  seenEvents.clear();
  $('mReplay').setAttribute('aria-pressed', String(m === 'replay'));
  $('mLive').setAttribute('aria-pressed', String(m === 'live'));
  ['play', 'window-control', 'speed-control'].forEach((id) => ($(id).hidden = m === 'live'));
  $('seek').hidden = m === 'live';
  $('restart').hidden = m === 'live';
  $('livePill').hidden = m !== 'live';
  $('play').disabled = m === 'live' || reduced.matches || paused;
  $('play').textContent = 'Play';
  load();
}
$('mReplay').onclick = () => setMode('replay');
$('mLive').onclick = () => setMode('live');
$('play').onclick = () => {
  playing = !playing;
  $('play').textContent = playing ? 'Pause' : 'Play';
};
$('restart').onclick = () => seek(0);
$('seek').oninput = () => {
  playing = false;
  $('play').textContent = 'Play';
  seek(Number($('seek').value));
};
$('reef-window').onchange = () => load();
$('reef-team').onchange = () => load();
document.querySelectorAll('.sp').forEach((b) => {
  b.onclick = () => {
    speed = Number(b.dataset.s);
    document.querySelectorAll('.sp').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  };
});

// Advance the scene clock only while visible. Replay time is independent of frame rate.
const phone = matchMedia('(max-width: 600px)');
let capacity = phone.matches ? 12 : 24,
  page = 0,
  seconds = 0,
  paused = false,
  night = false,
  raf = 0,
  timer = 0;
const createScene = () =>
  reef($('tank'), phone.matches, (id) => {
    selected = id;
    panels();
  });
let scene = createScene();
function paint() {
  if (!document.hidden) scene.render(seconds, paused || reduced.matches, night);
}
function frame(now) {
  if (document.hidden || paused || reduced.matches) return;
  raf = requestAnimationFrame(frame);
  if (now - lastFrame < 50) return;
  const dt = Math.min(0.2, (now - lastFrame) / 1000);
  lastFrame = now;
  seconds += dt;
  if (mode === 'replay' && playing) {
    const prior = cursor,
      minute = Math.floor(tSim);
    tSim = Math.min(Number($('seek').max), tSim + dt * speed);
    while (cursor < timeline.length && Date.parse(timeline[cursor].t) <= windowFrom + tSim * 60000)
      applyEvent(timeline[cursor++]);
    if (tSim >= Number($('seek').max)) {
      playing = false;
      $('play').textContent = 'Play';
    }
    if (prior !== cursor || minute !== Math.floor(tSim) || !playing) panels();
    else paint();
  } else paint();
}
function schedule() {
  cancelAnimationFrame(raf);
  clearInterval(timer);
  $('motion').hidden = reduced.matches;
  $('motion').textContent = paused ? 'Resume motion' : 'Pause motion';
  $('motion').setAttribute('aria-pressed', String(paused));
  $('play').disabled = mode === 'live' || reduced.matches || paused;
  if (document.hidden) return;
  lastFrame = performance.now();
  if (!paused && !reduced.matches) raf = requestAnimationFrame(frame);
  timer = setInterval(poll, 3000);
  paint();
}
$('motion').onclick = () => {
  paused = !paused;
  schedule();
};
$('night').onclick = () => {
  night = !night;
  $('night').setAttribute('aria-pressed', String(night));
  paint();
};
$('prev').onclick = () => {
  page--;
  panels();
};
$('next').onclick = () => {
  page++;
  panels();
};
phone.addEventListener('change', () => {
  scene = createScene();
  capacity = phone.matches ? 12 : 24;
  page = Math.floor(Math.max(0, swimmers().indexOf(selected)) / capacity);
  if (S) panels();
  else paint();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    scene.follow(null);
    paint();
  }
});
document.addEventListener('visibilitychange', () => {
  schedule();
  if (!document.hidden) poll();
});
reduced.addEventListener('change', () => {
  playing = false;
  paused = false;
  seconds = 0;
  $('play').textContent = 'Play';
  schedule();
});
try {
  const response = await serverFetch('local', '/api/board/projects');
  if (!response.ok) throw Error('Could not read teams.');
  const data = await response.json(),
    rows = Array.isArray(data) ? data : data.projects || [];
  for (const row of rows) {
    const name = typeof row === 'string' ? row : row.name || row.project || row.board_id;
    if (!name) continue;
    const o = document.createElement('option');
    o.value = name;
    o.textContent = text(typeof row === 'string' ? name : row.board_label || name); // the team's name, not its board id (task #26578)
    $('reef-team').append(o);
  }
  const initial = new URLSearchParams(location.search).get('board');
  if ([...$('reef-team').options].some((o) => o.value === initial)) $('reef-team').value = initial;
  enhanceTeamSelect($('reef-team'));
  if ($('reef-team').value) setMode('live');
  else $('reef-status').textContent = 'No teams on this computer.';
} catch (e) {
  $('reef-status').textContent = e.message;
}
schedule();
