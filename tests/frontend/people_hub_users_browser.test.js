// Unnamed Coral Hub people in a chat (task #28913, Antigravity Tester's report on #28901): (1) two Coral Hub accounts with no name yet are two people, so a chat they share shows bylines;
// (2) they are told apart ("Operator 1" and "Operator 2", each with its own coloured mark, not the same grey "Op"); (3) a person the page has not read yet asks for a fresh read, so a new Hub person who
// writes during an open chat is named within seconds, not at the next minute; (4) the timestamp never touches the Hub name. The page reads /api/people through a stand-in answer (no Hub is reached);
// the real people.js and chat_people.css do the rest. Everything it adds to the page is removed at the end.
'use strict';
const assert = require('node:assert/strict');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500)); return r.result.value; };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Promise.all([Page.enable(), Runtime.enable()]);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();

        console.log('1. The page reads a stand-in /api/people: this computer, two unnamed Coral Hub accounts');
        await ev(`(async () => {
            window.__peopleBody = { me: 'local', people: [
                { key: 'local', kind: 'local', name: 'Chris Local', from: 'this computer', n: 0 },
                { key: 'p-owner', kind: 'coral-hub', name: '', from: 'Coral Hub', n: 1 },
                { key: 'p-collab', kind: 'coral-hub', name: '', from: 'Coral Hub', n: 2 },
            ] };
            window.__peopleReads = 0;
            const real = window.fetch.bind(window);
            window.__realFetch = real;
            window.fetch = (u, o) => String(u).split('?')[0].endsWith('/api/people')
                ? (window.__peopleReads++, Promise.resolve(new Response(JSON.stringify(window.__peopleBody), { status: 200, headers: { 'Content-Type': 'application/json' } })))
                : real(u, o);
            const ui = await import(${S} + 'people.js');
            await ui.loadPeople(true);
            window.__ui = ui;
            return true;
        })()`);
        const st = await ev(`(() => { const ui = window.__ui, a = ui.personOf('p-owner'), b = ui.personOf('p-collab'); return { shared: ui.people().shared, a: a && [a.name, a.initials, a.color, a.anon], b: b && [b.name, b.initials, b.color, b.anon], markA: ui.markHtml(a), markB: ui.markHtml(b) }; })()`);
        assert.equal(st.shared, true);
        assert.equal(st.a[0], 'Operator 1', JSON.stringify(st));
        assert.equal(st.b[0], 'Operator 2', JSON.stringify(st));
        assert.notEqual(st.a[1], st.b[1], 'the marks say different things');
        assert.notEqual(st.a[2], st.b[2], 'the marks have different colours');
        assert.ok(!/\banon\b/.test(st.markA) && !/\banon\b/.test(st.markB), 'a numbered person is not the dashed grey "Op"');
        assert.ok(st.markA.includes('O1') && st.markB.includes('O2'), st.markA + st.markB);
        console.log('   \u2713');

        console.log('2. Two unnamed Coral Hub people are more than one person (bylines show); one alone, or none, is not');
        const only = await ev(`(() => { const ui = window.__ui; return {
            both: ui.onlyMe(new Set(['p-owner', 'p-collab']), 'local'),
            one: ui.onlyMe(new Set(['p-owner']), 'local'),
            mePlusOne: ui.onlyMe(new Set(['local', 'p-owner']), 'local'),
            meOnly: ui.onlyMe(new Set(['local']), 'local'),
            noKeys: ui.onlyMe(new Set([null, '']), 'local'),
        }; })()`);
        assert.equal(only.both, false, 'Owner and Collaborator, both unnamed: bylines show');
        assert.equal(only.mePlusOne, false, 'the person looking and an unnamed Hub person are two people');
        assert.equal(only.one, true, 'one unnamed person alone: nothing to tell apart');
        assert.equal(only.meOnly, true);
        assert.equal(only.noKeys, true);
        const one = await ev(`(async () => { window.__peopleBody = { me: 'local', people: [window.__peopleBody.people[0], window.__peopleBody.people[1]] }; await window.__ui.loadPeople(true); window.__readAt = Date.now(); const p = window.__ui.personOf('p-owner'); return [p.name, p.initials, p.anon]; })()`);
        assert.deepEqual(one, ['Operator', 'Op', true], 'a lone unnamed Hub person stays "Operator" with the plain mark');
        console.log('   \u2713');

        console.log('3. A key the page has not read yet asks for a fresh read (not at the next minute)');
        await ev(`(async () => {
            window.__peopleBody = { me: 'local', people: [
                { key: 'local', kind: 'local', name: 'Chris Local', from: 'this computer', n: 0 },
                { key: 'p-owner', kind: 'coral-hub', name: '', from: 'Coral Hub', n: 1 },
                { key: 'p-dana', kind: 'self-hosted', name: 'Dana Park', from: 'Team Hub', n: 3 },
            ] };
            return true;
        })()`);
        await waitFor(`Date.now() - window.__readAt > 5100`, 'the last read is older than the 5 s a fresh read may be asked again', { timeout: 9000 });
        const before = await ev('window.__peopleReads');
        const verdict = await ev(`(() => window.__ui.onlyMe(new Set(['p-owner', 'p-dana']), 'local'))()`);
        assert.equal(verdict, true, 'before the read, Dana is not known: no one else is known yet (old look)');
        await waitFor(`window.__peopleReads > ${before}`, 'onlyMe asked for a fresh read of /api/people', { timeout: 5000 });
        await waitFor(`window.__ui.personOf('p-dana')?.name === 'Dana Park'`, 'Dana is named by that read', { timeout: 5000 });
        assert.equal(await ev(`window.__ui.onlyMe(new Set(['p-owner', 'p-dana']), 'local')`), false, 'now a named other person: bylines show');
        console.log('   \u2713');

        console.log('4. The timestamp keeps a gap from the Hub name');
        const gap = await ev(`(async () => {
            const { loadStyles } = await import(${S} + 'lazy_styles.js');
            await loadStyles('chat_people.css');
            const l = document.createElement('div'); l.className = 'chat-person-label'; l.innerHTML = '<span class="by"><b>Dana Park</b><span class="via">Team Hub</span></span><span class="message-time">18:37</span>';
            document.body.append(l);
            const g = getComputedStyle(l).columnGap; l.remove(); return g;
        })()`);
        assert.ok(parseFloat(gap) > 0, 'the label has a gap between its parts: ' + gap);
        console.log('   \u2713');
        console.log('PASS people_hub_users_browser');
    } finally {
        await ev(`(() => { if (window.__realFetch) window.fetch = window.__realFetch; return true; })()`).catch(() => {});
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
