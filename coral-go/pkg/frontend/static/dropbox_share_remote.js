// A local-only copy, then an explicit share of exactly those bytes (#27546).
import { reasonOf } from './request_json.js';
import { el as mk } from './dom_el.js';
import { isCloud } from './server_base.js';
const ROUTE = '/api/dropbox/share-remote';
export async function remoteStep(f, opts, ui) {
    const { dialog, call, form, connectView, loadProviders, btn, close, sayIt } = ui;
    if (isCloud()) { f.body.replaceChildren(mk('p', null, 'Open this file on the computer with your Dropbox to share it.')); return; }
    const remote = opts.remote, label = String(remote.label || remote.server);
    let pull = '', sent = false, sharing = false;
    const current = () => dialog.open && f.body.isConnected;
    const cancel = () => { if (pull && !sent) { const id = pull; pull = ''; void call('POST', ROUTE, { step: 'cancel', pull: id }); } };
    const onClose = () => { if (current()) return; cancel(); dialog.removeEventListener('close', onClose); };
    dialog.addEventListener('close', onClose);
    const error = async body => ({
        remote_offline: `${label} is offline or could not send the file. Nothing was shared.`,
        too_large: `This file is over the ${Math.round(Number(body.max || 65 * 1024 * 1024) / 1024 / 1024)} MiB limit. Nothing was copied.`,
        changed: 'The file changed or did not match the copy shown. Nothing was shared. Copy it again.',
        expired: 'This copy expired after 10 minutes. Copy the file again before sharing.',
        private: 'A private file is not shared.',
        private_unknown: `Could not check whether the file on ${label} is private. Nothing was shared.`,
    }[body.code] || String(await reasonOf(body, 'The file could not be copied. Try again.')));
    const start = async () => {
        cancel(); sayIt(f.say, '');
        f.h.textContent = 'Share via your Dropbox';
        f.body.replaceChildren(mk('p', 'settings-hint', `Copying ${opts.filename || remote.path || 'the file'} from ${label}…`));
        f.acts.replaceChildren(btn('Cancel', 'btn', close));
        const { label: ignored, ...source } = remote;
        const res = await call('POST', ROUTE, { step: 'pull', ...source });
        if (res.status === 200) pull = String(res.body.pull || '');
        if (!current()) { cancel(); return; }
        if (res.body.code === 'not_connected') { f.body.replaceChildren(); connectView(f, 'the file from ' + label, start); return; }
        if (res.status !== 200 || !pull) {
            f.body.replaceChildren();
            sayIt(f.say, await error(res.body));
            const retry = btn('Copy again', 'btn btn-primary', start);
            f.acts.replaceChildren(btn('Cancel', 'btn', close), retry);
            retry.focus();
            return;
        }
        const providers = (await loadProviders()).filter(p => p.id === 'dropbox');
        if (!current()) { cancel(); return; }
        const info = { ...res.body, providers }; // team and can_expire: this Coral's connected Dropbox account (task #27604)
        f.body.replaceChildren(
            mk('p', 'settings-hint dropbox-share-remote-source', `From ${label}: ${String(info.name || opts.filename || 'file')} (${Number(info.size || 0).toLocaleString()} bytes). Copied to this computer only for this share. Goes to your Dropbox; ${label} does not need Dropbox.`),
            ...(remote.path ? [mk('p', 'settings-hint', String(remote.path))] : []),
        );
        form(f, info, async body => {
            if (sharing) return { status: 409, body: { error: 'This share is already being sent.' } };
            sharing = true;
            const answer = await call('POST', ROUTE, { ...body, step: 'share', pull });
            sharing = false;
            if (answer.status === 200) { sent = true; pull = ''; }
            else {
                answer.body.error = await error(answer.body);
                if (current() && ['expired', 'changed'].includes(answer.body.code)) f.acts.append(btn('Copy again', 'btn', start));
            }
            return answer;
        }, 'the copy shown above');
    };
    await start();
}
