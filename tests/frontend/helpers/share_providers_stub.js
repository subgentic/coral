// The share dialog reads /api/share/providers (task #25474, internal/share) when it draws its form. Suites that stub the Dropbox routes of the dialog stub this too:
// PROVIDERS_STUB is page code to run with ev() after the page loads; it answers that one path (everything else goes on to the fetch it wrapped) with Dropbox listed,
// connected for sharing by email, able to share by email and by link. providersStub(list) answers a list of your own (the dialog's states, a second provider).
function providersStub(list) {
    return `(() => { const inner = window.fetch; window.__providers = ${JSON.stringify(list)};
        window.fetch = (u, o) => { const p = new URL(String(u), location.origin).pathname;
            if (p === '/api/share/providers' && (!o || !o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify({ providers: window.__providers }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            return inner(u, o); };
        return true; })()`;
}
const DROPBOX_CONNECTED = { id: 'dropbox', label: 'Dropbox', available: true, connected: true, reconnect: false, pending: false, capabilities: { email: true, link: true, link_audiences: ['public', 'team'] } };
const PROVIDERS_STUB = providersStub([DROPBOX_CONNECTED]);
module.exports = { PROVIDERS_STUB, providersStub, DROPBOX_CONNECTED };
