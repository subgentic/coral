// #26874: Phone chat composer image button sits strictly inside the input's rounded border
// (no square box overlapping the pill's top/bottom/right curved border), keeps its 44 px target
// and the Send/options buttons beside it, and avoids sticky hover fill on touch screens.
// Checks agent chat (#command-pane) and team chat (phone team chat + #board-chat-input-pane)
// at 390 and 1280, dark and light. SHOT_DIR=<dir> writes before/after screenshots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { viewModeJs } = require('./helpers/live_view_mode');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

const MEASURE_JS = `(sel, boxSel) => {
  const btn = document.querySelector(sel);
  const box = document.querySelector(boxSel);
  if (!btn || !box) return null;
  const br = btn.getBoundingClientRect();
  const tr = box.getBoundingClientRect();
  const bcs = getComputedStyle(btn);
  const tcs = getComputedStyle(box);
  const bw = {
    t: parseFloat(bcs.borderTopWidth) || 0,
    r: parseFloat(bcs.borderRightWidth) || 0,
    b: parseFloat(bcs.borderBottomWidth) || 0,
    l: parseFloat(bcs.borderLeftWidth) || 0,
  };
  const bp = {
    t: parseFloat(bcs.paddingTop) || 0,
    r: parseFloat(bcs.paddingRight) || 0,
    b: parseFloat(bcs.paddingBottom) || 0,
    l: parseFloat(bcs.paddingLeft) || 0,
  };
  const clip = (bcs.backgroundClip || 'border-box').split(',')[0].trim();
  const inset = clip === 'content-box'
    ? { t: bw.t + bp.t, r: bw.r + bp.r, b: bw.b + bp.b, l: bw.l + bp.l }
    : clip === 'padding-box'
      ? bw
      : { t: 0, r: 0, b: 0, l: 0 };
  const paint = {
    l: br.left + inset.l,
    t: br.top + inset.t,
    r: br.right - inset.r,
    b: br.bottom - inset.b,
  };
  paint.w = paint.r - paint.l;
  paint.h = paint.b - paint.t;
  const tw = {
    t: parseFloat(tcs.borderTopWidth) || 0,
    r: parseFloat(tcs.borderRightWidth) || 0,
    b: parseFloat(tcs.borderBottomWidth) || 0,
    l: parseFloat(tcs.borderLeftWidth) || 0,
  };
  const inner = {
    l: tr.left + tw.l,
    t: tr.top + tw.t,
    r: tr.right - tw.r,
    b: tr.bottom - tw.b,
  };
  inner.w = inner.r - inner.l;
  inner.h = inner.b - inner.t;
  const clampR = (val, w, h) => {
    const s = String(val || '0').trim();
    const raw = s.endsWith('%') ? (parseFloat(s) / 100) * Math.min(w, h) : (parseFloat(s) || 0);
    return Math.max(0, Math.min(raw, w / 2, h / 2));
  };
  const rBtnOuterTR = clampR(bcs.borderTopRightRadius, br.width, br.height);
  const rBtnOuterBR = clampR(bcs.borderBottomRightRadius, br.width, br.height);
  const rPaintTR = Math.max(0, rBtnOuterTR - Math.max(inset.t, inset.r));
  const rPaintBR = Math.max(0, rBtnOuterBR - Math.max(inset.b, inset.r));
  const rBoxTR = Math.max(0, clampR(tcs.borderTopRightRadius, tr.width, tr.height) - Math.max(tw.t, tw.r));
  const rBoxBR = Math.max(0, clampR(tcs.borderBottomRightRadius, tr.width, tr.height) - Math.max(tw.b, tw.r));
  // Protrusion of painted button corner arc past input's inner rounded border (> 0 means overlap/poke-out).
  const cornerProtrusionTR = Math.hypot(
    Math.max(0, (paint.r - rPaintTR) - (inner.r - rBoxTR)),
    Math.max(0, (inner.t + rBoxTR) - (paint.t + rPaintTR))
  ) + rPaintTR - rBoxTR;
  const cornerProtrusionBR = Math.hypot(
    Math.max(0, (paint.r - rPaintBR) - (inner.r - rBoxBR)),
    Math.max(0, (paint.b - rPaintBR) - (inner.b - rBoxBR))
  ) + rPaintBR - rBoxBR;
  const insideAxes = paint.l >= inner.l - 0.5 && paint.r <= inner.r + 0.5 && paint.t >= inner.t - 0.5 && paint.b <= inner.b + 0.5;
  const insideCorners = cornerProtrusionTR <= 0.5 && cornerProtrusionBR <= 0.5;
  return {
    hitW: Math.round(br.width),
    hitH: Math.round(br.height),
    clip,
    bg: bcs.backgroundColor,
    btnR: bcs.borderRadius,
    boxR: tcs.borderRadius,
    paint: { l: +paint.l.toFixed(1), t: +paint.t.toFixed(1), r: +paint.r.toFixed(1), b: +paint.b.toFixed(1), w: +paint.w.toFixed(1), h: +paint.h.toFixed(1) },
    inner: { l: +inner.l.toFixed(1), t: +inner.t.toFixed(1), r: +inner.r.toFixed(1), b: +inner.b.toFixed(1), w: +inner.w.toFixed(1), h: +inner.h.toFixed(1) },
    rPaintTR: +rPaintTR.toFixed(1),
    rBoxTR: +rBoxTR.toFixed(1),
    cornerProtrusionTR: +cornerProtrusionTR.toFixed(2),
    cornerProtrusionBR: +cornerProtrusionBR.toFixed(2),
    insideAxes,
    insideCorners,
    br: { l: +br.left.toFixed(1), t: +br.top.toFixed(1), r: +br.right.toFixed(1), b: +br.bottom.toFixed(1) },
    tr: { l: +tr.left.toFixed(1), t: +tr.top.toFixed(1), r: +tr.right.toFixed(1), b: +tr.bottom.toFixed(1) },
  };
}`;

(async () => {
  const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
  const { coralReady, settle } = require('./helpers/wait').bind(ev);
  const board = `img-btn-board-${Date.now()}`;
  const S = `(window.__coralStatic || '/static/')`;
  const SHOTS = process.env.SHOT_DIR || '';
  const saveShot = async name => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await settle(150);
    const s = await Page.captureScreenshot({ format: 'png' });
    fs.writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(s.data, 'base64'));
  };

  try {
    await Page.enable();
    await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
    await Page.addScriptToEvaluateOnNewDocument({
      source: `(() => { const old = fetch.bind(window); window.fetch = (u, o) => String(u).includes('/api/system/auth-status') ? Promise.resolve(Response.json({ strict_local_auth: true, password_set: true })) : old(u, o); })()`
    });

    for (const [label, w, h, mobile, touch] of [['phone-390', 390, 844, true, true], ['narrow-390-mouse', 390, 844, false, false], ['desktop-1280', 1280, 900, false, false]]) {
      for (const theme of ['dark', 'light']) {
        const tag = `${label}-${theme}`;
        const narrow = w <= 767;
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: narrow ? 2 : 1, mobile });
        await Emulation.setTouchEmulationEnabled({ enabled: touch });
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await quietLaunchNotice(Page, ev, BASE + '/');
        await install();
        await ev(`localStorage.setItem('coral-theme', '${theme}'); document.documentElement.setAttribute('data-theme', '${theme}'); true`);
        await coralReady();

        await ev(`(async () => {
          for (const c of ['Team status update', 'Ready to check the composer']) {
            await fetch('/api/board/${board}/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'qa', as: 'QA', content: c }) });
          }
          window.__m.add('demo-agent', 'A', 4, { sleeping: false, display_name: 'Demo Agent', board_project: ${JSON.stringify(board)} });
          return true;
        })()`);
        await select('demo-agent');
        await ev(viewModeJs('chat'));
        await waitFor(`!!document.getElementById('live-history-messages')?.getClientRects().length`, `${tag}: chat open`, 10000);
        await waitFor(`!!document.querySelector('#command-pane .attach-image-btn')?.getClientRects().length`, `${tag}: attach btn`, 10000);
        await settle(150);

        // 1. Agent chat composer (#command-pane): hover the button and verify painted box stays strictly inside the rounded input border
        const boxSel = narrow ? '#command-input' : '#command-pane';
        const pre = await ev(`(${MEASURE_JS})('#command-pane .attach-image-btn', '${boxSel}')`);
        assert.ok(pre, `${tag}: agent composer measured`);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: pre.br.l + pre.hitW / 2, y: pre.br.t + pre.hitH / 2 });
        await settle(150);
        const m = await ev(`(${MEASURE_JS})('#command-pane .attach-image-btn', '${boxSel}')`);
        if (narrow) {
          assert.ok(m.hitW >= 44 && m.hitH >= 44, `${tag}: 44px touch target (${m.hitW}x${m.hitH})`);
          assert.ok(m.insideAxes, `${tag}: image button painted box overlaps input border axes: ${JSON.stringify(m)}`);
          assert.ok(m.insideCorners, `${tag}: image button painted box pokes past input rounded corner (TR=${m.cornerProtrusionTR}px, BR=${m.cornerProtrusionBR}px): ${JSON.stringify(m)}`);
          if (touch) {
            assert.equal(m.bg, 'rgba(0, 0, 0, 0)', `${tag}: no sticky hover fill on touch phone, got ${m.bg}`);
          } else {
            assert.notEqual(m.bg, 'rgba(0, 0, 0, 0)', `${tag}: hover fill is visible with a mouse at 390px`);
          }
          // Check send & options buttons stay beside the input, 44px each, clear of input
          const neighbors = await ev(`(() => {
            const R = e => { const r = e.getBoundingClientRect(); return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), w: Math.round(r.width), h: Math.round(r.height) }; };
            return { ta: R(document.getElementById('command-input')), opt: R(document.querySelector('.mobile-send-options-btn')), send: R(document.getElementById('mobile-send-btn')) };
          })()`);
          assert.ok(neighbors.opt.w >= 44 && neighbors.opt.h >= 44 && neighbors.send.w >= 44 && neighbors.send.h >= 44, `${tag}: send controls 44px: ${JSON.stringify(neighbors)}`);
          assert.ok(neighbors.opt.l >= neighbors.ta.r + 4 && neighbors.send.l >= neighbors.opt.r + 4, `${tag}: send controls stay clear beside input: ${JSON.stringify(neighbors)}`);
          await saveShot(`agent_${tag}`);
          // Multiline input: painted circle still stays strictly inside the rounded top-right corner
          await ev(`(() => { const ta = document.getElementById('command-input'); ta.value = 'line 1\\nline 2\\nline 3'; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
          await settle(100);
          const mm = await ev(`(${MEASURE_JS})('#command-pane .attach-image-btn', '#command-input')`);
          assert.ok(mm.insideAxes && mm.insideCorners, `${tag}: multiline image button stays inside rounded corner: ${JSON.stringify(mm)}`);
          await ev(`(() => { const ta = document.getElementById('command-input'); ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
          await settle(100);
        } else {
          assert.ok(m.hitW === 32 && m.hitH === 32, `${tag}: desktop 32px target (${m.hitW}x${m.hitH})`);
          assert.ok(m.insideAxes && m.insideCorners, `${tag}: desktop image button inside composer card: ${JSON.stringify(m)}`);
        }

        // 2. Team board chat composer (#board-chat-input-pane)
        if (narrow) {
          await ev(`(document.getElementById('popout-panel-toggle-btn') || document.getElementById('panel-toggle-btn')).click(); true`);
          await waitFor(`!!document.querySelector('.agentic-state.mobile-panel-overlay')`, `${tag}: side panel overlay`, 8000);
        }
        await ev(`(async () => { const m = await import(${S} + 'render.js'); m.showBoardChatTab(${JSON.stringify(board)}); window.switchAgenticTab('board', 'top'); return true; })()`);
        await waitFor(`!!document.querySelector('#board-chat-input-pane .attach-image-btn')?.getClientRects().length`, `${tag}: board composer attach btn`, 10000);
        await settle(150);
        const bmPre = await ev(`(${MEASURE_JS})('#board-chat-input-pane .attach-image-btn', '#board-chat-input-pane')`);
        assert.ok(bmPre, `${tag}: board composer measured`);
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: bmPre.br.l + bmPre.hitW / 2, y: bmPre.br.t + bmPre.hitH / 2 });
        await settle(100);
        const bm = await ev(`(${MEASURE_JS})('#board-chat-input-pane .attach-image-btn', '#board-chat-input-pane')`);
        if (narrow) {
          assert.ok(bm.hitW >= 44 && bm.hitH >= 44, `${tag}: board composer 44px target (${bm.hitW}x${bm.hitH})`);
        } else {
          assert.ok(bm.hitW === 32 && bm.hitH === 32, `${tag}: desktop board composer 32px target (${bm.hitW}x${bm.hitH})`);
        }
        assert.ok(bm.insideAxes && bm.insideCorners, `${tag}: board composer image button inside rounded card: ${JSON.stringify(bm)}`);
        if (mobile) await saveShot(`board_${tag}`);
      }
    }
    console.log('PASS phone_composer_image_btn: agent & team composers at 390 and 1280, dark and light');
  } finally {
    await removeBoards(BASE, [board]).catch(() => {});
    await restoreLaunchNotice(ev);
    await client.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
