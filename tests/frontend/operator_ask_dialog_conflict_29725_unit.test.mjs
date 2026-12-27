// operator_ask_dialog.js (task #29725 / Hub #384165 & #384172):
// Verifies desktop and mobile dialog behavior on terminal conflicts (409 already_answered,
// 409 ask_closed, and reconciled already-answered after uncertain delivery + text/attachment edit):
// - Disables repeat answer controls (Send reply, choice/binary buttons, Dismiss, Ctrl/Cmd+Enter).
// - Preserves typed draft AND image attachments in memory with zero forced reloads.
// - Never auto-posts a follow-up message to board chat; guides explicit composition in board chat.
// - Allows edited send when reconcile confirms the ask is still open (fresh submission_id).
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.resolve(__dirname, '../../coral-go/pkg/frontend/static');

const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:8420/', pretendToBeVisual: true });
for (const k of ['window', 'document', 'localStorage', 'navigator', 'history', 'HTMLElement', 'HTMLDialogElement', 'Node', 'Element', 'Event', 'CustomEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'FormData', 'Blob', 'File', 'URL']) {
  if (dom.window[k]) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
}
Object.defineProperty(globalThis, 'location', { value: dom.window.location, configurable: true, writable: true });
globalThis.requestAnimationFrame = cb => setTimeout(() => cb(Date.now()), 0); // raf-ok: JSDOM unit test stub
globalThis.cancelAnimationFrame = id => clearTimeout(id); // raf-ok: JSDOM unit test stub
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
if (typeof globalThis.URL.createObjectURL !== 'function') {
  let blobSeq = 0;
  globalThis.URL.createObjectURL = () => `blob:test-${++blobSeq}`;
  globalThis.URL.revokeObjectURL = () => {};
}

// jsdom does not implement HTMLDialogElement.prototype.showModal / close natively.
if (typeof dom.window.HTMLDialogElement !== 'undefined') {
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; this.setAttribute('open', ''); };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; this.removeAttribute('open'); };
}

// Track any attempted page reload (must stay 0).
let reloadCalls = 0;
try {
  Object.defineProperty(dom.window.location, 'reload', { value: () => { reloadCalls++; }, configurable: true });
} catch { /* jsdom non-configurable location.reload is fine; we also assert href unchanged */ }
const initialHref = dom.window.location.href;

const calls = [];
let answerQueue = [];
let openAsks = [];
let uploadCounter = 0;
const HEX_A = '1'.repeat(64);
const HEX_B = '2'.repeat(64);

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes('/asks/') && u.endsWith('/answer')) {
    calls.push({ kind: 'answer', url: u, body: JSON.parse(init.body || '{}') });
    const next = answerQueue.shift() || { status: 200, body: { id: 1 } };
    if (next.throw) throw next.throw;
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/buttons/') && u.endsWith('/claim')) {
    calls.push({ kind: 'claim', url: u, body: JSON.parse(init.body || '{}') });
    const next = answerQueue.shift() || { status: 200, body: { action: 'reply', label: 'Yes' } };
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/messages')) {
    calls.push({ kind: 'board_message', url: u, body: JSON.parse(init.body || '{}') });
    return new Response(JSON.stringify({ id: 999 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/api/operator-asks')) {
    calls.push({ kind: 'operator_asks', url: u });
    return new Response(JSON.stringify(openAsks), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('images') || u.includes('/artifacts')) {
    uploadCounter++;
    const hex = uploadCounter === 1 ? HEX_A : HEX_B;
    calls.push({ kind: 'upload', url: u, hex });
    return new Response(JSON.stringify({ hex, name: `shot-${uploadCounter}.png`, content_type: 'image/png', size: 12 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const { openAskDialog } = await import(pathToFileURL(path.join(staticDir, 'operator_ask_dialog.js')).href);
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
const setViewport = width => {
  Object.defineProperty(dom.window, 'innerWidth', { value: width, configurable: true, writable: true });
};
const setTextarea = (box, value) => {
  box.value = value;
  box.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
};
const attachImage = async dlg => {
  const input = dlg.querySelector('.ac-picker input[type="file"]');
  assert.ok(input, 'image picker input present');
  const file = new dom.window.File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  for (let i = 0; i < 30; i++) {
    if (dlg.querySelectorAll('.ac-thumb-ready').length > 0 && !dlg.querySelector('.ac-thumb-busy')) break;
    await tick(10);
  }
};

// Test BOTH desktop (1280px) and mobile (390px) viewports.
for (const [label, width, askIdBase] of [['desktop', 1280, 100], ['mobile', 390, 200]]) {
  setViewport(width);

  // Scenario A: Confirmed 409 already_answered disables Send, Approve/Deny, Dismiss, Ctrl+Enter; preserves draft & attachments.
  calls.length = 0;
  uploadCounter = 0;
  const askA = {
    kind: 'ask', id: askIdBase + 1, board: 'team-alpha', board_label: 'team-alpha', server: 'local', asker: 'Design Lead',
    text: '@Operator Approve rollout?', at: new Date().toISOString(),
    buttons: [{ id: 1, label: 'Yes', action: 'reply', state: 'pending' }, { id: 2, label: 'No', action: 'reply', state: 'pending' }],
  };
  const dlgA = await openAskDialog(askA);
  const boxA = dlgA.querySelector('textarea');
  const sendA = dlgA.querySelector('.inbox-ask-send');
  const errA = dlgA.querySelector('.inbox-ask-error');
  const dismissA = [...dlgA.querySelectorAll('button')].find(b => b.textContent === 'Dismiss, no reply');
  const choicesA = [...dlgA.querySelectorAll('.inbox-ask-offer button')];
  assert.equal(choicesA.length, 2, `${label}: Approve/Deny choices drawn`);

  setTextarea(boxA, 'Keep my draft note intact');
  await attachImage(dlgA);
  assert.equal(dlgA.querySelectorAll('.ac-thumb-ready').length, 1, `${label}: attachment ready`);

  answerQueue = [{ status: 409, body: { code: 'already_answered', error: 'This question was already answered (the first answer stands).' } }];
  sendA.click();
  await tick(60);

  assert.equal(dlgA.open, true, `${label}: dialog stays open on 409 so user can read conflict and copy draft`);
  assert.equal(dlgA.dataset.roundClosed, '1', `${label}: round marked closed`);
  assert.equal(sendA.disabled, true, `${label}: Send reply stays disabled after already_answered`);
  assert.equal(dismissA.disabled, true, `${label}: Dismiss stays disabled after already_answered`);
  assert.ok(choicesA.every(b => b.disabled), `${label}: Approve/Deny disabled after already_answered`);
  assert.equal(boxA.value, 'Keep my draft note intact', `${label}: typed draft preserved`);
  assert.equal(dlgA.querySelectorAll('.ac-thumb-ready').length, 1, `${label}: attachment preserved`);
  assert.match(errA.textContent, /already answered/i);
  assert.match(errA.textContent, /team board/i, `${label}: directs follow-up to team board`);

  // Attempt Ctrl+Enter and another click on Send / Approve -> zero extra POSTs.
  boxA.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  sendA.click();
  choicesA[0].click();
  await tick(30);
  assert.equal(calls.filter(c => c.kind === 'answer').length, 1, `${label}: repeat send blocked`);
  assert.equal(calls.filter(c => c.kind === 'board_message').length, 0, `${label}: never auto-posts follow-up`);
  dlgA.querySelector('.inbox-ask-buttons button:last-child').click(); // Close

  // Scenario B: Uncertain delivery (502) -> user edits draft & adds attachment -> server already answered ->
  // reconciles before sending, disables controls, preserves edited draft + attachment, zero duplicate POST!
  calls.length = 0;
  uploadCounter = 0;
  openAsks = []; // server already persisted the first reply
  const askB = {
    kind: 'ask', id: askIdBase + 2, board: 'team-alpha', board_label: 'team-alpha', server: 'local', asker: 'QA Engineer',
    text: '@Operator Ship release candidate?', at: new Date().toISOString(), buttons: [],
  };
  const dlgB = await openAskDialog(askB);
  const boxB = dlgB.querySelector('textarea');
  const sendB = dlgB.querySelector('.inbox-ask-send');
  const errB = dlgB.querySelector('.inbox-ask-error');

  setTextarea(boxB, 'Ship it now');
  answerQueue = [{ status: 502, body: { error: 'bad gateway' } }];
  sendB.click();
  await tick(60);
  assert.equal(sendB.disabled, false, `${label}: Send remains retryable after uncertain 502`);
  assert.equal(boxB.value, 'Ship it now', `${label}: draft kept after 502`);

  // User edits draft AND adds an image attachment, then retries Send.
  setTextarea(boxB, 'Ship it now with rollback note');
  await attachImage(dlgB);
  sendB.click();
  await tick(60);

  assert.equal(calls.filter(c => c.kind === 'answer').length, 1, `${label}: reconciled already-answered stops second POST`);
  assert.equal(calls.filter(c => c.kind === 'board_message').length, 0, `${label}: zero auto-posted follow-up`);
  assert.equal(dlgB.open, true, `${label}: dialog stays open with preserved edited draft and attachment`);
  assert.equal(dlgB.dataset.roundClosed, '1', `${label}: reconciled conflict locks closed round`);
  assert.equal(sendB.disabled, true, `${label}: Send disabled after reconciled already_answered`);
  assert.equal(boxB.value, 'Ship it now with rollback note', `${label}: edited draft preserved`);
  assert.equal(dlgB.querySelectorAll('.ac-thumb-ready').length, 1, `${label}: added attachment preserved`);
  assert.match(errB.textContent, /already answered/i);
  dlgB.querySelector('.inbox-ask-buttons button:last-child').click(); // Close

  // Scenario C: Uncertain delivery (network drop) -> user edits draft -> server confirms ask STILL OPEN ->
  // sends edited draft with fresh submission_id and closes cleanly!
  calls.length = 0;
  uploadCounter = 0;
  const askC = {
    kind: 'ask', id: askIdBase + 3, board: 'team-alpha', board_label: 'team-alpha', server: 'local', asker: 'QA Engineer',
    text: '@Operator Pick retry window?', at: new Date().toISOString(), buttons: [],
  };
  openAsks = [askC];
  const dlgC = await openAskDialog(askC);
  const boxC = dlgC.querySelector('textarea');
  const sendC = dlgC.querySelector('.inbox-ask-send');

  setTextarea(boxC, '15 minutes');
  answerQueue = [{ throw: new TypeError('connection reset') }, { status: 200, body: { id: 55 } }];
  sendC.click();
  await tick(60);
  assert.equal(sendC.disabled, false, `${label}: retry enabled after network error`);

  setTextarea(boxC, '30 minutes');
  sendC.click();
  await tick(60);
  const ansC = calls.filter(c => c.kind === 'answer');
  assert.equal(ansC.length, 2, `${label}: edited draft sent after confirmed-open reconcile`);
  assert.notEqual(ansC[1].body.submission_id, ansC[0].body.submission_id, `${label}: fresh submission_id on edited draft`);
  assert.equal(ansC[1].body.content, '@QA Engineer 30 minutes');
  assert.equal(dlgC.open, false, `${label}: dialog closes after confirmed 200`);

  // Scenario D: Confirmed 409 ask_closed on binary button claim disables repeat controls and keeps draft.
  calls.length = 0;
  const askD = {
    kind: 'ask', id: askIdBase + 4, board: 'team-alpha', board_label: 'team-alpha', server: 'local', asker: 'Security Reviewer',
    text: '@Operator Rotate key?', at: new Date().toISOString(),
    buttons: [{ id: 10, label: 'Yes', action: 'reply', state: 'pending' }, { id: 11, label: 'No', action: 'reply', state: 'pending' }],
  };
  const dlgD = await openAskDialog(askD);
  const sendD = dlgD.querySelector('.inbox-ask-send');
  const choicesD = [...dlgD.querySelectorAll('.inbox-ask-offer button')];
  answerQueue = [{ status: 409, body: { code: 'ask_closed', error: 'this question is closed' } }];
  choicesD[0].click();
  await tick(60);
  assert.equal(dlgD.dataset.roundClosed, '1', `${label}: ask_closed disables closed round`);
  assert.equal(sendD.disabled, true, `${label}: Send disabled after ask_closed`);
  assert.ok(choicesD.every(b => b.disabled), `${label}: choice buttons disabled after ask_closed`);
  dlgD.querySelector('.inbox-ask-buttons button:last-child').click(); // Close

  // Scenario E (Hub #384196): Pre-write unsupported-receiver refusals (501, 409 unsupported_receiver, 422)
  // keep draft + attachments intact AND do NOT disable Send as a closed round.
  for (const [idx, status, code, error] of [
    [5, 501, 'unsupported_receiver', 'Receiver does not support board_ask_submission/1 yet.'],
    [6, 409, 'unsupported_receiver', 'Receiver needs an upgrade before typed answer submission.'],
    [7, 422, 'unsupported_receiver', 'Unsupported receiver capability.'],
  ]) {
    calls.length = 0;
    uploadCounter = 0;
    const askE = {
      kind: 'ask', id: askIdBase + idx, board: 'team-alpha', board_label: 'team-alpha', server: 'local', asker: 'Lead',
      text: '@Operator Continue?', at: new Date().toISOString(), buttons: [],
    };
    const dlgE = await openAskDialog(askE);
    const boxE = dlgE.querySelector('textarea');
    const sendE = dlgE.querySelector('.inbox-ask-send');
    const errE = dlgE.querySelector('.inbox-ask-error');
    setTextarea(boxE, 'Preserved draft across pre-write refusal');
    await attachImage(dlgE);
    answerQueue = [{ status, body: { code, error } }];
    sendE.click();
    await tick(60);
    assert.equal(dlgE.open, true, `${label} HTTP ${status}: dialog stays open`);
    assert.notEqual(dlgE.dataset.roundClosed, '1', `${label} HTTP ${status}: pre-write refusal must NOT mark round closed`);
    assert.equal(sendE.disabled, false, `${label} HTTP ${status}: Send remains enabled after pre-write refusal`);
    assert.equal(boxE.value, 'Preserved draft across pre-write refusal', `${label} HTTP ${status}: draft preserved`);
    assert.equal(dlgE.querySelectorAll('.ac-thumb-ready').length, 1, `${label} HTTP ${status}: attachment preserved`);
    assert.equal(calls.filter(c => c.kind === 'board_message').length, 0, `${label} HTTP ${status}: no auto-post follow-up`);
    assert.match(errE.textContent, new RegExp(error.slice(0, 20), 'i'));
    dlgE.querySelector('.inbox-ask-buttons button:last-child').click(); // Close
  }
}

assert.equal(reloadCalls, 0, 'never forces a page reload');
assert.equal(dom.window.location.href, initialHref, 'URL unchanged');

console.log('operator_ask_dialog_conflict_29725_unit: ok');
