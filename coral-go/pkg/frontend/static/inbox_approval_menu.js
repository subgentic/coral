// An exception to the row's unnumbered-menu block (#26416): these CLIs use
// arrows even for a tool approval. The server must recognize the approve-once
// option and supply the whole command; labels alone never authorize the menu.
export function recognizedArrowApproval(session, prompt) {
    return ['agy', 'antigravity', 'gemini'].includes(session?.agent_type)
        && prompt?.unnumbered === true && !prompt.multi
        && !prompt.only_reject && !prompt.unreadable
        && typeof prompt.target === 'string' && !!prompt.target.trim()
        && Array.isArray(prompt.options)
        && prompt.options.some(o => o.kind === 'allow_once' && Number.isInteger(o.n) && o.n > 0);
}
