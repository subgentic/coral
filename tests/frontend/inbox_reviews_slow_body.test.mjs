// #26425: a slow review list is answered 200 first and its body follows. A body that then says {error} or stops half-way was shown as
// "The review page was not a list" and blanked Needs you. It is now tried again quietly, and the error that remains names the request and status.
import assert from 'node:assert/strict';
const M = await import('../../coral-go/pkg/frontend/static/inbox_reviews.js');
const good = { id: 'a'.repeat(64), name: 'File', board_id: 'a', team: 'a', session_id: 's', produced_by: 's', tags: ['for review'], created_at: '2026-12-14T00:00:00Z', available: true };
for (const [label, firstBody] of [['an error body after a 200', JSON.stringify({ error: 'could not list artifacts' })], ['a body cut off half-way', '{"artifacts":[{"id":"aaaa']]) {
    let reviewReads = 0;
    globalThis.fetch = async url => {
        const u = new URL(url, 'http://localhost');
        if (u.pathname === '/api/board/projects') return Response.json([{ project: 'a' }]);
        if (u.searchParams.get('tag') === 'saved') return Response.json({ artifacts: [], total: 0, has_more: false });
        reviewReads++;
        if (reviewReads === 1) return new Response(firstBody, { status: 200, headers: { 'content-type': 'application/json' } });
        return Response.json({ artifacts: [good], total: 1, has_more: false });
    };
    await M.refreshReviews(true);
    assert.equal(reviewReads, 2, label + ': the review list is read again once');
    assert.deepEqual(M.reviewErrors(), [], label + ': no error shows after the quiet read again');
    assert.equal(M.reviewItems().length, 1, label + ': the list is there');
    M.settleReview?.(M.reviewItems()[0]);
}
console.log('inbox_reviews_slow_body: ok');
