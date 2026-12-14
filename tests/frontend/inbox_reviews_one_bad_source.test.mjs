// #26458: one computer whose review list keeps failing shows its own named error; the other computers' lists still show.
import assert from 'node:assert/strict';
const M = await import('../../coral-go/pkg/frontend/static/inbox_reviews.js');
const { state } = await import('../../coral-go/pkg/frontend/static/state.js');
state.hub = true; state.serversKnown = true;
state.servers = [{ id: 'good-box', status: 'online' }, { id: 'bad-box', status: 'online' }];
const row = i => ({ id: i.toString(16).padStart(64, '0'), name: `File ${i}`, board_id: 'a', team: 'a', session_id: 's', produced_by: 's', tags: ['for review'], created_at: '2026-12-14T00:00:00Z', available: true });
let badReads = 0;
globalThis.fetch = async url => {
    const u = new URL(url, 'http://localhost');
    if (u.pathname.endsWith('/projects')) return Response.json([]);
    if (u.pathname.endsWith('/team-artifacts')) {
        if (u.searchParams.get('tag') === 'saved') return Response.json({ artifacts: [], total: 0, has_more: false });
        if (u.pathname.includes('/bad-box/')) { badReads++; return new Response(JSON.stringify({ error: 'could not list artifacts', failed: true, status: 500 }), { status: 200, headers: { 'content-type': 'application/json' } }); }
        return Response.json({ artifacts: [row(1), row(2)], total: 2, has_more: false });
    }
    return Response.json({ artifacts: [], has_more: false });
};
await M.refreshReviews(true);
assert.equal(badReads, 3, 'the failing computer was read three times, then given up on');
assert.equal(M.reviewItems().length, 4, 'this computer and the good one keep their lists (two files each)');
const errors = M.reviewErrors();
assert.equal(errors.length, 1, 'one named error');
assert.match(errors[0], /bad-box/);
assert.match(errors[0], /could not list artifacts/);
console.log('inbox_reviews_one_bad_source: ok');
