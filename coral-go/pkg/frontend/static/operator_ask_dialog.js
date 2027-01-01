const { captureRowReturn } = await importOnce('./row_focus_return.js');
const { askInboxAction, paintInboxAction } = await importOnce('./inbox_action_feedback.js');
const { answerAsk, isTerminalAskConflict, clearUncertainDelivery, confirmAskNewRound } = await importOnce('./leave_at_once.js');
/* The question's reply box, pictures and offered actions; loaded when opened, not for the Inbox badge. */
import { LOCAL_SERVER, boardTeamKey, normServer, serverFetch, serverUrl, artifactPath, decisionNeedsPerson, isCloud } from './server_base.js';
import { openWithQuestionReturn } from './suspend_native_dialog.js';
import { isPhoneLayout } from './phone_layout.js';
import { popOverlay, pushOverlay } from './overlay_history.js';
import { startKeyboardWatch } from './keyboard_open.js'; // html.kb-open: with the keyboard up, Send reply is the sticky row (#16754)
import { markHidden } from './visible_marks.js';
import { renderMarkdownStrict, artifactRefHex } from './utils.js';
import { whenText } from './when_text.js';
import { loadStyles } from './lazy_styles.js';
import { showToast } from './notifications.js';
import { importOnce } from './import_once.js';
const { requestHint } = await importOnce('./auth_request_notice.js');
import { readAccount } from './account_info.js';
import { askWhole, listsOf, withoutOperator, askSubjects, fromAnotherComputer, buttonsOffered, noteButtonsOwnerOnly, yesNoButtons, claimButton, settleButton, wakeMember, refreshOperatorAsks, askNow, replyToAsk as replyOnBoard, forgetAsk, questionContextNote } from './operator_asks.js';
const replyToAsk = (a, text) => a.kind === 'agent' ? importOnce('./agent_ask_answer.js').then(m => m.answerAgentAsk(a, text)) : replyOnBoard(a, text); // a single agent's question (#18106) is answered in its conversation, not on a board
/** What a click does, in the app's own words (never the agent's). Here, not in operator_asks.js: only the dialog says it, so it stays out of the start path (task #24634). */
function buttonWords(b) {
    if (isReply(b.action)) return `Replies "${markHidden(b.label, { strict: true })}" as you`;
    switch (b.action) {
        case 'open:new-agent': return 'Opens the New agent dialog';
        case 'open:task': return `Opens task #${Number(b.arg) || '?'}`;
        case 'open:artifact': return 'Opens a file';
        case 'wake': return `Wakes ${markHidden(b.arg, { strict: true })}`;
        default: return 'Does something this version does not know';
    }
}

/** The dialog names the asker and team; the complete question is shown once in its body (#12722). */
const CHECK_WORDS = { 'approve-check': 'Approves this exact check: the script, its arguments and folder as shown, and whether it may write', 'deny-check': 'Removes this check; nothing of it runs',
    'approve-queue-address': 'Approves this exact address: Coral reads it at most every 5 minutes for the commit or version it names', 'deny-queue-address': 'Coral never calls this address' }; // a custom check's two buttons (#20139), a Deploys stage's address (task #24843)
export function askParts(a) {
    return { title: a && a.kind === 'agent' ? markHidden(a.asker || 'Agent', { strict: true }) : `${markHidden(a.asker || 'Agent', { strict: true })} · ${markHidden(a.board_label || a.board || 'Team', { strict: true })}`, // a single agent has no team
        body: listsOf(withoutOperator(askWhole(a))) };
}

await loadStyles('operator_ask_dialog.css');
const { askPageLabel, openAskPage } = await importOnce('./ask_open_page.js'); // loaded with the dialog, never at startup (#18768)

const drafts = new Map(); // a question -> the words of its reply box, kept until the page is reloaded or an answer is sent (task #26992, the rule of task #26952)
const trays = new Map(); // a question -> the tray of its reply's pictures, kept with the words (task #27031): a closed box would otherwise come back with the words and without the picture
const isReply = action => /^reply$/.test(action);

// The person's own Yes, No, reply or Ignore leaves the row at once: the table redraws once, not held under the pointer that rests on the list (#17501, walk 72 M6); the same event pair the other actions use (sidebar_groups.js).
const ownAction = () => { const b = { table: null }; document.dispatchEvent(new CustomEvent('coral:action-start', { detail: b })); return () => document.dispatchEvent(new CustomEvent('coral:action-result', { detail: b })); };

export async function openAskDialog(a, onDone, runners = {}) {
    const missingCloudSource = isCloud() && !a.server;
    a = { ...a, server: a.server || LOCAL_SERVER }; // freeze the question's computer across navigation
    const restoreRow = runners.restoreRow || captureRowReturn(); // capture before optional modules load; a row's Answer hands the return it took when pressed (task #27551)
    // Finish the title and picker before showModal centres the dialog. Late additions
    // moved the agent link away from a person's click (#20864). Failed optional loads
    // still allow a text reply, and a later open retries through importOnce.
    // The helpers that link "#8" and a file name in the question load here too: the words are plain text until they run, and a slow load showed the question with #8 not yet a button (#20872).
    // Agent-image uploads already route through the Hub. Board images require its explicit capability.
    const imagesAllowed = !missingCloudSource && (a.kind === 'agent' || !fromAnotherComputer(a) || (isCloud() && (await readAccount())?.ask_images === true));
    const [agentLinks, imageModules] = await Promise.all([
        importOnce('./agent_link.js').catch(() => null),
        imagesAllowed
            ? Promise.all([importOnce('./artifact_comment_images.js'), importOnce('./artifact_comments_api.js'), a.kind === 'agent' ? importOnce('./agent_ask_answer.js') : null]).catch(() => null)
            : null,
        !fromAnotherComputer(a) ? importOnce('./message_refs.js').catch(() => null) : null,
        importOnce('./artifact_refs.js').catch(() => null),
        isPhoneLayout() ? importOnce('./overlay_hold.js').catch(() => null) : null, // ready before takeEntry() pushes the phone overlay so closing to open a page never races popOverlay's Back (#28147)
    ]);
    const dlg = document.createElement('dialog');
    dlg.className = 'modal-content dlg-flow inbox-ask-dialog'; // shared flow size on wide screens; narrow CSS keeps the form size and phone sheet
    dlg.setAttribute('aria-labelledby', 'inbox-ask-title');
    const parts = askParts(a);
    const title = document.createElement('h2'); title.id = 'inbox-ask-title'; title.textContent = parts.title;
    const sub = document.createElement('p'); sub.className = 'inbox-ask-sub';
    const who = markHidden(a.asker, { strict: true }); // the title and its link use the same visible name
    sub.textContent = whenText(a.at) + (a.kind === 'wait' ? ', waiting for your reply' : '');
    if (agentLinks && !missingCloudSource) {
        const identity = { board: a.board ? boardTeamKey(a.server, a.board) : '', session: a.session_id || '' };
        title.replaceChildren(agentLinks.agentLink(who, identity), ...(a.kind === 'agent' ? [] : [` · ${markHidden(a.board_label || a.board || 'Team', { strict: true })}`]));
        const live = agentLinks.liveAgentOf(a.asker, identity);
        if (live && normServer(live.server) === normServer(a.server)) {
            const go = agentLinks.agentLink(a.asker, { ...identity, label: `Open ${who}`, cls: 'inbox-ask-open-agent' });
            const icon = document.createElement('span'); icon.className = 'material-icons'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = 'open_in_new';
            go.replaceChildren(icon);
            title.append(' ', go); // shared chat navigation keeps the unsent-reply confirmation
        }
    }
    const subjects = askSubjects(a), links = document.createElement('p'); links.className = 'inbox-ask-subjects'; links.hidden = !subjects.length; if (subjects.length) loadStyles('pictures.css'); // its links are drawn by the lazy picture rules // the goal and task it is about, each a link that opens it in the Inbox
    if (subjects.length) links.append(document.createTextNode('About ')); // the asker names them: the line says so (Security's INFO on #12164)
    subjects.forEach((x, i) => {
        if (i) links.append(document.createTextNode(' \u00b7 '));
        const word = `${x.kind === 'goal' ? 'Goal' : 'Task'} #${x.id}`;
        if (fromAnotherComputer(a) || !['goal', 'task'].includes(x.kind)) { const name = document.createElement('span'); name.textContent = word; name.title = `${word}${x.title ? `: ${x.title}` : ''} (named by ${who})`; links.append(name); return; }
        const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-quiet btn-small inbox-ask-subject'; b.textContent = word; b.dataset.kind = x.kind; b.title = `${word}${x.title ? `: ${x.title}` : ''} (named by ${who})`; b.setAttribute('aria-label', b.title);
        b.addEventListener('click', () => { openWithQuestionReturn(b, async () => { const nav = await importOnce('./nav.js'); await nav.go({ view: x.kind === 'goal' ? 'inbox-goals' : 'inbox-tasks', sub: x.kind === 'goal' ? 'goals' : 'tasks', id: boardTeamKey(a.server, a.board), item: Number(x.id) }); }).catch(e => { err.textContent = e.message || 'The item could not be opened.'; }); });
        links.append(b);
    });
    const whole = document.createElement('div'); whole.className = 'inbox-ask-text prose'; whole.setAttribute('role', 'region'); whole.setAttribute('aria-label', 'The question');
    const picture = hex => serverUrl(artifactPath(hex), normServer(a.server)); // read from the asking computer from the first parse on: one written as this page's /api/artifacts was asked for here first, a 404 on the Hub (task #26204)
    whole.innerHTML = renderMarkdownStrict(parts.body + (a.cut ? '\n\n\u2026 (cut: the board has the rest)' : ''), 'file', picture); // raw HTML in the words is written out as text; links keep the page's link policy
    for (const img of whole.querySelectorAll('img[data-artifact]')) { // a picture in the question is read from the computer that asked, not this page's origin (on the Hub that was a broken image, task #26032); one that cannot be read is its alt text
        const hex = artifactRefHex(`coral://artifacts/${img.dataset.artifact}`), alt = () => img.replaceWith(img.getAttribute('alt') || 'image');
        if (!hex) { alt(); continue; }
        img.dataset.fallback = '1'; // this dialog turns an unreadable picture into its alt text itself: the lazy placeholder (task #26397) leaves it
        img.addEventListener('error', alt, { once: true });
        if (img.getAttribute('src') !== picture(hex)) img.src = picture(hex);
    }
    for (const pre of whole.querySelectorAll('pre')) { // a command in the question is copied whole, as its row's Copy command did (#17453); since task #27128 its words are read here
        const block = document.createElement('span'), copy = document.createElement('button'); block.className = 'inbox-command'; pre.replaceWith(block);
        copy.type = 'button'; copy.className = 'btn btn-quiet btn-small'; copy.textContent = 'Copy command';
        copy.addEventListener('click', async () => { try { const { copyText } = await importOnce('./utils.js'); copy.textContent = await copyText(pre.textContent) ? 'Copied' : 'Copy failed'; } catch { copy.textContent = 'Copy failed'; } });
        block.append(pre, copy);
    }
    importOnce('./artifact_refs.js').then(m => { m.linkArtifactRefsIn(whole, { asWritten: true, server: normServer(a.server) }); }).catch(() => {}); // a file named in the question opens in the viewer, the words as written (#12361); plain text until the helper is there
    if (!fromAnotherComputer(a)) importOnce('./message_refs.js').then(m => { m.linkMessageRefsIn(whole, (id, b) => openWithQuestionReturn(b, async () => { const nav = await importOnce('./nav.js'); await nav.go({ view: 'team', id: boardTeamKey(a.server, a.board), sub: 'messages', item: id }); }).catch(e => { err.textContent = e.message || 'The message could not be opened.'; }), { who }); }).catch(() => {}); // "#8" in the question opens message 8 of the asker's team, and Back returns to the question (#14153)
    whole.hidden = !parts.body && !a.cut; // an empty question has no body
    const label = document.createElement('label'); label.className = 'inbox-ask-label'; label.textContent = 'Your reply';
    const box = document.createElement('textarea'); box.className = 'field inbox-ask-box'; box.rows = 6; box.placeholder = 'Write a reply…'; box.maxLength = 8000; box.readOnly = missingCloudSource; label.append(box);
    const draftKey = JSON.stringify([a.server, a.kind, a.board || '', a.id ?? a.session_id ?? a.at]);
    box.value = drafts.get(draftKey) || '';
    box.addEventListener('input', () => { if (box.value) drafts.set(draftKey, box.value); else drafts.delete(draftKey); });
    const pics = document.createElement('div'); pics.className = 'inbox-ask-pics'; // pictures for the reply (#12173): the comment composer's tray, loaded with the dialog
    const err = document.createElement('p'); err.className = 'inbox-ask-error'; err.id = 'inbox-ask-error'; err.setAttribute('role', 'alert');
    const row = document.createElement('div'); row.className = 'inbox-ask-buttons';
    const send = document.createElement('button'); send.type = 'button'; send.className = `btn${yesNoButtons(a) ? '' : ' btn-primary'} inbox-ask-send`; /* a Yes / No question starts plain: a class dropped later was a visible fade from blue (task #24129) */ send.textContent = 'Send reply'; send.disabled = missingCloudSource;
    const close = document.createElement('button'); close.type = 'button'; close.className = 'btn'; close.textContent = 'Close';
    // Dismiss closes a question with no answer and nothing said to the agent, as the row's own Dismiss does (#12599): the same route and the same toast with Undo. A wait has no ask row to close, so it has no Dismiss.
    const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.className = 'btn btn-quiet'; dismiss.textContent = 'Dismiss, no reply'; dismiss.title = 'Take it out of Needs you; nobody is told'; dismiss.hidden = missingCloudSource || (a.kind !== 'ask' && a.kind !== 'agent') || (fromAnotherComputer(a) && decisionNeedsPerson(a.server)); // the close route is served for this computer's question and, through the Hub, for the computer's owner (coral-hub batch-125): a phone's rows have no Dismiss of their own (#14419), so the dialog must
    row.append(...(dismiss.hidden ? [close] : [dismiss, close])); // Dismiss alone at the far left (the quiet, different exit: nobody is told), Close at the right (#16371, #15816's footer; Send reply is on the row right under the reply box, #13148, the Operator: 'The send reply is too far away from text input')
    let tray = null, roundClosed = false;
    let away = false;
    let entry = 0; // a phone: the box's history entry, so Back closes it first (task #26992)
    const takeEntry = () => {
        if (!isPhoneLayout()) return;
        entry = pushOverlay(() => { entry = 0; finish(); });
        importOnce('./overlay_hold.js').catch(() => {}); // a page opened from the box waits for its history entry to be given back
    };
    const leave = () => { if (away) return; away = true; if (entry) { popOverlay(entry); entry = 0; } dlg.close(); if (onDone) onDone(); restoreRow(); };
    const finish = () => { leave(); if (roundClosed) clearUncertainDelivery(a); if (tray) { tray.detach(); tray.listen(null); } dlg.remove(); }; // the tray stays for the question (trays)
    if (requestHint(a)) {
        // Use the scrollable reading area without a reply column.
        const { mountAsk } = await importOnce('./auth_request_card.js');
        const host = document.createElement('div');
        title.textContent = 'Authorization request';
        // On phones the reading wrapper is display:contents. The card polls a visible host.
        const reader = document.createElement('div');
        reader.className = 'inbox-ask-reading';
        reader.style.gridColumn = '1 / -1';
        reader.append(host);
        row.className = 'inbox-ask-foot';
        row.replaceChildren(close);
        dlg.append(title, reader, row);
        close.addEventListener('click', finish);
        dlg.addEventListener('cancel', e => { e.preventDefault(); finish(); });
        document.body.append(dlg);
        dlg.showModal();
        takeEntry();
        mountAsk(host, a);
        return;
    }
    const forget = () => { drafts.delete(draftKey); trays.delete(draftKey); if (tray) { tray.destroy(); tray = null; } }; // answered or dismissed: nothing is kept
    const comeBack = () => { if (away && dlg.isConnected) { away = false; dlg.showModal(); takeEntry(); } }; // refused: the same dialog, with the words and pictures as they were
    /** Send an answer: the dialog closes and the row goes as it is sent (task #26937); a refusal brings both back and throws. */
    const confirmFresh = document.createElement('button'); confirmFresh.type = 'button'; confirmFresh.className = 'btn'; confirmFresh.textContent = 'Send as fresh answer'; confirmFresh.dataset.confirmNewRound = '1'; confirmFresh.hidden = true;
    const answer = async (send, duplicates = false) => { leave(); try { const got = await answerAsk(a, send, { duplicates }); forget(); finish(); return got; } catch (e) { comeBack(); throw e; } };
    let sending = false, pendingNewRound = null; const choices = [];
    const picturesBlocked = () => !!tray && (tray.busy() || tray.failed());
    const replyText = () => [box.value.trim(), tray ? tray.hexes().map(h => `coral://artifacts/${h}`).join('\n') : ''].filter(Boolean).join('\n\n');
    const sync = () => {
        const locked = missingCloudSource || sending || roundClosed || !!pendingNewRound;
        send.disabled = locked || picturesBlocked();
        choices.forEach(c => { c.disabled = locked || ((binary || a.kind === 'agent') && picturesBlocked()); });
        dismiss.disabled = sending || roundClosed || !!pendingNewRound;
        confirmFresh.hidden = !pendingNewRound;
        confirmFresh.disabled = missingCloudSource || sending || roundClosed || !pendingNewRound || picturesBlocked();
    }; // Send waits for a picture going up, and for a failed one to be taken out; a closed/already-answered round or unconfirmed newer round disables repeat answers while preserving draft & attachments (#29725, #29731)
    const closedConflictText = e => {
        const base = String(e?.message || 'This question is already closed.').trim();
        if (e?.reconciled) return base;
        const where = a.kind === 'agent' ? 'the agent chat' : 'the team board';
        return `${base} Your draft and attachments are kept here — copy them or post a follow-up in ${where}.`;
    };
    const applyAnswerError = (e, { choicePrefix = '', choiceLabel = '' } = {}) => {
        sending = false;
        if (e && e.code === 'newer_round_open' && e.requiresConfirmation) {
            pendingNewRound = { originalRound: e.originalRound, liveRound: e.liveRound, choicePrefix, choiceLabel };
            dlg.dataset.pendingNewRound = String(e.liveRound);
            confirmFresh.textContent = choiceLabel ? `Send ${choiceLabel} as fresh answer` : 'Send as fresh answer';
            err.textContent = e.message || 'This question was reopened after your earlier reply attempt. Your draft and attachments are kept — confirm below to send this as a fresh answer to the new round.';
        } else if (isTerminalAskConflict(e)) {
            pendingNewRound = null;
            delete dlg.dataset.pendingNewRound;
            roundClosed = true;
            dlg.dataset.roundClosed = '1';
            clearUncertainDelivery(a);
            err.textContent = closedConflictText(e);
        } else {
            err.textContent = e?.message || 'Not sent.';
        }
        sync();
    };
    let binary = yesNoButtons(a), offered = null;
    let review = null;
    const drawOffers = () => {
        offered?.remove(); offered = null; review?.remove(); review = null; choices.length = 0;
        binary = yesNoButtons(a);
        const offers = buttonsOffered(a);
        const pageLabel = a.kind === 'agent' ? askPageLabel(a.open_page) : ''; // a page of Coral the asker offered a button for (#18768)
        send.classList.toggle('btn-primary', !pageLabel && !binary); // a Yes / No question: Approve and Deny are the choices, Send reply the plain way to write one (task #24102) // one primary button to a dialog: with an Open button, that is the primary and Send reply is the plain one
        if (offers.length || pageLabel) { // what the asker offered: one tap per choice, each with what it does
            offered = document.createElement('section'); offered.className = 'inbox-ask-offers'; offered.setAttribute('aria-label', `Buttons ${markHidden(a.asker, { strict: true })} offered`);
            const head = document.createElement('p'); head.className = 'inbox-ask-offers-head'; head.textContent = offers.every(b => isReply(b.action)) ? 'Choose a reply, or write your own.' : 'Choose an action, or write a reply.';
            const list = document.createElement('div'); list.className = 'inbox-ask-offers-list';
            if (pageLabel) { // the primary button: it goes to the page and answers nothing, so Done / Skip / Stop still work after it (#18768)
                const item = document.createElement('div'); item.className = 'inbox-ask-offer';
                const open = document.createElement('button'); open.type = 'button'; open.className = 'btn btn-primary inbox-ask-open-page'; open.textContent = pageLabel; open.dataset.openPage = a.open_page;
                open.addEventListener('click', () => { finish(); try { openAskPage(a.open_page); } catch (e) { showToast(e.message || 'That did not open.', true); } }); // the dialog is modal: it goes before the page; the question stays open in Needs you
                item.append(open); list.append(item);
            }
            for (const b of offers) {
                const item = document.createElement('div'); item.className = 'inbox-ask-offer';
                const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn'; const label = binary ? (b.label === 'Yes' ? 'Approve' : 'Deny') : markHidden(b.label, { strict: true }); btn.textContent = label; btn.dataset.buttonId = String(b.id);
                const what = document.createElement('span'); what.className = 'inbox-ask-offer-what sr-only'; what.textContent = CHECK_WORDS[b.action] || buttonWords(b);
                btn.setAttribute('aria-label', `${label}: ${what.textContent}`); btn.title = what.textContent;
                if (binary) { const word = document.createElement('span'); word.className = 'inbox-ask-yn-word'; word.textContent = label; btn.replaceChildren(word); /* Approve or Deny in words, the row's own (task #24102: no icon, no tooltip; the reply it sends is in the aria-label) */ btn.setAttribute('aria-label', `${label}, sends ${b.label} with any draft text and pictures`); btn.removeAttribute('title'); }
                btn.addEventListener('click', async () => {
                    if (sending || roundClosed || pendingNewRound || (binary && picturesBlocked())) return;
                    const feedback = askInboxAction(a, `Sending ${label}: ${markHidden(a.asker, { strict: true })}…`);
                    sending = true; err.textContent = ''; sync();
                    await paintInboxAction(); // the pressed choice and the row's "Sending" paint first; closing the box and redrawing the list come after that frame (task #28163)
                    let choiceOpts;
                    try {
                        const draft = replyText();
                        if (a.kind === 'agent') { await answer(() => replyToAsk(a, draft ? `${b.label}\n\n${draft}` : b.label)); showToast(`Sent: ${markHidden(b.label, { strict: true })}`); return; } // a single agent's choice answers with its label, through the same Answer route as typing it (#18668)
                        if (binary && draft) { choiceOpts = { choicePrefix: b.label, choiceLabel: label }; await answer(() => replyToAsk(a, `${b.label}\n\n${draft}`)); showToast(`Sent: ${b.label} with your reply`); return; }
                        const answers = isReply(b.action) || !!CHECK_WORDS[b.action], got = answers ? await answer(() => claimButton(a, b), true) : await claimButton(a, b); // the stored action, whatever the label says
                        if (got.ran) { showToast(got.result === 'approved' ? 'Check approved: it runs from now on.' : 'Check denied and removed.'); return; } // a check's approval ran on the server (#20139)
                        if (isReply(got.action)) { showToast(`Sent: ${markHidden(got.label, { strict: true })}`); return; }
                        const navigates = ['open:new-agent', 'open:task', 'open:artifact'].includes(got.action);
                        finish(); // the dialog is modal: it goes before the page it opens
                        try {
                            if (got.action === 'open:new-agent') { if (!window.showLaunchModal) throw new Error('The New agent dialog is not available here.'); await window.showLaunchModal(fromAnotherComputer(a) ? normServer(a.server) : undefined); } // the computer the question came from is the one the dialog starts on (#14396)
                            else if (got.action === 'open:task') { if (!runners.task) throw new Error('Tasks cannot be opened here.'); await runners.task(a, String(got.arg)); }
                            else if (got.action === 'open:artifact') { if (!runners.artifact) throw new Error('Files cannot be opened here.'); await runners.artifact(a, String(got.arg)); }
                            else if (got.action === 'wake') { await wakeMember(a, String(got.arg)); showToast(`Woke ${markHidden(got.arg, { strict: true })}.`); }
                            else throw new Error('This button does something this version does not know.');
                            if (!navigates) await settleButton(a, b, 'done'); // only an action that answers the question settles it
                        } catch (e) {
                            showToast(e.message || 'That did not work.', true);
                            if (!navigates) await settleButton(a, b, 'failed').catch(() => {}); // give a failed wake back; navigation never claims an answer
                        }
                        refreshOperatorAsks(true);
                    } catch (e) {
                        feedback.fail(e);
                        if (e && e.code === 'owner_only') { noteButtonsOwnerOnly(a.server); err.textContent = 'Only this computer\u2019s owner can use these buttons. Write a reply instead.'; sending = false; drawOffers(); sync(); return; } // a grantee: they are taken away, the text box stays
                        applyAnswerError(e, choiceOpts);
                    } finally { feedback.done(); }
                });
                choices.push(btn); item.append(btn, what); list.append(item);
            }
            const hint = document.createElement('p'); hint.className = 'inbox-ask-offers-hint'; hint.textContent = binary ? 'Sends Yes or No with any text and pictures below.' : offers.every(b => isReply(b.action)) ? 'Replies are sent as you.' : 'These actions run as you when you choose one.';
            offered.append(head, list, hint);
        }
        if (!offers.length && a.kind === 'ask' && a.task_in_review) { // the linked task waits in review (#15078): the two answers a review wants, from the task's own state, never from the words
            review = document.createElement('span'); review.className = 'inbox-ask-review'; review.setAttribute('role', 'group'); review.setAttribute('aria-label', 'Answer this review');
            const verdict = (word, text) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = word; b.addEventListener('click', async () => {
                if (sending || roundClosed || pendingNewRound || picturesBlocked()) return;
                const draft = replyText();
                if (!text && !draft) { err.textContent = 'Write what to change in the box first.'; box.focus(); return; }
                sending = true; err.textContent = ''; sync();
                try {
                    await answer(async () => {
                        await refreshOperatorAsks(true); // the task may have left review since the list was read: asked again now, and the two buttons go if it has (#15111)
                        const now = askNow(a);
                        if (now && now.task_in_review !== true) throw Object.assign(new Error('That task is no longer waiting for review, so Approve and Request changes are off. You can still reply.'), { offReview: true });
                        await replyToAsk(a, text ? (draft ? `${text}\n\n${draft}` : text) : `Changes requested:\n\n${draft}`);
                    });
                    showToast(`Sent: ${word}`);
                } catch (e) { if (e && e.offReview) { a.task_in_review = false; drawOffers(); } applyAnswerError(e); }
            }); choices.push(b); return b; };
            review.append(verdict('Approve', 'Approved.'), verdict('Request changes', ''));
            sendRow.insertBefore(review, send);
        }
        if (offered && !binary) reading.append(offered);
        if (offered && binary) { offered.classList.add('inbox-ask-yes-no'); offered.replaceChildren(offered.querySelector('.inbox-ask-offers-list')); sendRow.insertBefore(offered, send); }
    };
    const foot = document.createElement('div'); foot.className = 'inbox-ask-foot'; foot.append(row); // Reply attachments belong with the reply box; the footer holds its final actions
    const reading = document.createElement('div'); reading.className = 'inbox-ask-reading'; reading.tabIndex = -1;
    if (!whole.hidden) reading.append(whole);
    const compose = document.createElement('div'); compose.className = 'inbox-ask-compose';
    const addSlot = document.createElement('div'); addSlot.className = 'inbox-ask-attach'; pics.append(addSlot);
    const sendRow = document.createElement('div'); sendRow.className = 'inbox-ask-sendrow'; const pickSlot = document.createElement('span'); pickSlot.className = 'inbox-ask-pick'; sendRow.append(pickSlot, send); addSlot.append(sendRow); // Add image on the left, Send reply on the right, the pictures note under them (#13148)
    const shortcut = document.createElement('p'); shortcut.className = 'inbox-ask-sub'; shortcut.id = 'inbox-ask-shortcut'; shortcut.textContent = isPhoneLayout() ? 'Tap Send reply to answer.' : 'Ctrl/Cmd+Enter sends. Enter adds a new line.';
    box.setAttribute('aria-describedby', shortcut.id);
    compose.append(label, pics, shortcut, err, confirmFresh);
    if (missingCloudSource) dlg.setAttribute('aria-describedby', err.id);
    const contextNote = document.createElement('p'); contextNote.className = 'inbox-ask-sub'; contextNote.textContent = questionContextNote(a) || (a.superseded ? `Older: ${who} has asked something newer. Answer this one too, or Dismiss it if the newer question covers it.` : ''); /* an older question is never closed on its own (#15078) */ contextNote.hidden = !contextNote.textContent;
    dlg.append(title, sub, ...(contextNote.hidden ? [] : [contextNote]), ...(links.hidden ? [] : [links]), reading, compose, foot);
    drawOffers();
    if (imageModules) { // the picture is stored on the question's own team, as a goal's pictures are
        const [m, api, agentApi] = imageModules;
        // a single agent's picture is kept as that agent's own file (POST /api/agent-asks/<id>/images): it has no team to keep it with (#18668)
        tray = trays.get(draftKey) || (a.kind === 'agent' ? m.createImageTray({ upload: blob => agentApi.uploadAgentAskImage(a, blob), hintText: `Pictures are shared with ${who} as they are; nothing is hidden.` })
            : m.createImageTray({ upload: (blob, versionOf) => api.uploadCommentImage(null, a.server, blob, versionOf, a.board) }));
        trays.set(draftKey, tray);
        tray.detach(); tray.attach(dlg, box); tray.listen(sync); sync(); // detach: a box left by a link to a chat never ran finish
        const picker = tray.picker(), add = picker.querySelector('button');
        add.textContent = 'Add image'; add.title = 'Add image';
        pickSlot.append(picker); addSlot.append(tray.hint()); pics.prepend(tray.node);
    }
    close.addEventListener('click', finish);
    dismiss.addEventListener('click', async () => {
        if (sending || roundClosed || pendingNewRound) return;
        sending = true; err.textContent = ''; sync();
        const left = ownAction(); try { const m = await importOnce('./ask_ignore.js'); await m.ignoreAsk(a, markHidden(a.asker, { strict: true })); clearUncertainDelivery(a); forgetAsk(a); forget(); finish(); left(); }
        catch (e) { if (e && e.code === 'owner_only') { dismiss.hidden = true; err.textContent = 'Only this computer\u2019s owner can dismiss it.'; sending = false; sync(); } else applyAnswerError(e); }
    });
    dlg.addEventListener('cancel', e => { e.preventDefault(); finish(); });
    box.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !send.disabled) { e.preventDefault(); send.click(); } }); // Ctrl or Cmd+Enter sends, as the task page's reply box does (#13148)
    send.addEventListener('click', async () => {
        if (sending || roundClosed || pendingNewRound || picturesBlocked()) return;
        const feedback = askInboxAction(a, `Sending reply to ${markHidden(a.asker, { strict: true })}…`);
        sending = true; err.textContent = ''; sync();
        await paintInboxAction(); // the disabled Send and the row's "Sending" paint first: closing the box, hiding the question and the list's two redraws ran before any frame, 100-200 ms on a slow machine (task #28163)
        try { const words = replyText(); await answer(() => replyToAsk(a, words)); showToast(`Reply sent to ${markHidden(a.asker, { strict: true })}`); } // the dialog closes: say it went (#15078)
        catch (e) { feedback.fail(e); applyAnswerError(e); box.focus(); } finally { feedback.done(); } // the text and attachments stay
    });
    confirmFresh.addEventListener('click', async () => {
        if (sending || roundClosed || !pendingNewRound || picturesBlocked()) return;
        const words = replyText();
        const { liveRound, choicePrefix, choiceLabel } = pendingNewRound;
        const payload = choicePrefix ? (words ? `${choicePrefix}\n\n${words}` : choicePrefix) : words;
        if (!payload) { err.textContent = 'Write a reply first.'; box.focus(); return; }
        const feedback = askInboxAction(a, `Sending reply to ${markHidden(a.asker, { strict: true })}…`);
        sending = true; err.textContent = ''; sync();
        await paintInboxAction();
        pendingNewRound = null;
        delete dlg.dataset.pendingNewRound;
        confirmAskNewRound(a, liveRound); // User explicitly confirmed advancing from the original round to liveRound (fresh submission_id).
        try {
            await answer(() => replyToAsk(a, payload));
            showToast(choiceLabel ? `Sent: ${choiceLabel} with your reply` : `Reply sent to ${markHidden(a.asker, { strict: true })}`);
        } catch (e) {
            feedback.fail(e);
            applyAnswerError(e, { choicePrefix, choiceLabel });
            box.focus();
        } finally {
            feedback.done();
        }
    });
    const readMarks = await importOnce('./needs_question_read.js').catch(() => null);
    document.body.append(dlg);
    dlg.showModal();
    takeEntry();
    readMarks?.markQuestionRead({ operatorAsk: a, server: a.server });
    startKeyboardWatch();
    box.focus();
    if (missingCloudSource) err.textContent = 'This question’s computer is not loaded yet. Close and reopen it after the computer list arrives.';
    // Older list/link snapshots may precede the question's button metadata.
    // Keep the reply/draft open while loading choices from its captured computer.
    if (!missingCloudSource && a.kind === 'ask' && !Array.isArray(a.buttons)) {
        serverFetch(a.server, '/api/operator-asks', { signal: AbortSignal.timeout(5000) }).then(async response => {
            if (!response.ok) throw new Error('Question choices could not be read.');
            const rows = await response.json();
            if (!Array.isArray(rows)) throw new Error('Question choices were not a list.');
            const current = rows.find(row => row.kind === 'ask' && row.board === a.board && String(row.id) === String(a.id));
            if (current && dlg.isConnected && !sending && !roundClosed && !pendingNewRound) { a.buttons = Array.isArray(current.buttons) ? current.buttons : []; drawOffers(); sync(); }
        }).catch(() => { if (dlg.isConnected && !sending && !roundClosed && !pendingNewRound) shortcut.textContent += ' Answer buttons could not be loaded; your reply still sends.'; }); // a plain note, not an error: the reply path is unaffected
    }
    return dlg;
}
