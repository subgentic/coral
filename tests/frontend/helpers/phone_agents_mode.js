// Phone home always lists Teams and Projects. Suites use the visible creation control.
exports.SOURCE = `window.__phoneCreate = () => {
    const header = document.querySelector('[data-phone-teams-new]');
    return header && header.getClientRects().length ? header : document.getElementById('phone-fab');
};`;
