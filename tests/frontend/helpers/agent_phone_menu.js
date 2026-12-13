// Drive the phone overflow through its visible menu; desktop keeps the original buttons.
module.exports = (ev, waitFor) => ({
    async open() {
        await waitFor(`!!document.getElementById('phone-agent-more-btn')`, 'phone chrome module');
        await ev(`if (document.getElementById('phone-agent-more-btn').getAttribute('aria-expanded') !== 'true') document.getElementById('phone-agent-more-btn').click(); true`);
        await waitFor(`!document.getElementById('phone-agent-more-btn-menu').hidden`, 'phone agent actions');
    },
    async action(id) {
        await this.open();
        const sel = `#phone-agent-more-btn-menu [data-agent-action="${id}"]`;
        await waitFor(`!!document.querySelector(${JSON.stringify(sel)})?.getClientRects().length`, 'phone action '+id);
        await ev(`document.querySelector(${JSON.stringify(sel)}).click(); true`);
    },
});
