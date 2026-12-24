// Task #28945: a dropped connection on the Hub's sign-in and enroll pages is an answer (status 0), not an exception that leaves "Sending…" and a disabled button for good. Node only.
import assert from 'node:assert/strict';
import { postJSON } from '../../coral-go/pkg/frontend/static/cloud/common.js';

globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
assert.deepEqual(await postJSON('/auth/magic', { email: 'a@example.com' }, 'csrf'), { ok: false, status: 0, data: {} });
globalThis.fetch = async () => new Response('', { status: 202 });
assert.equal((await postJSON('/auth/magic', {}, 'csrf')).status, 202);
console.log('cloud_post_offline: ok');
