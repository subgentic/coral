/** The title of a chat in the list, the sidebar and a chat's header (#6200, #6251, #7756): the one the server works out (`title` on a History row: the title its notes give it, else the person's first real message with its markdown off, else the agent's name), with any path cut to its last folder, else a plain "Chat": never the session's id, and never the launch prompt. */
export function historyLabel(s) {
    const raw = String((s && s.title) || ''), said = raw.replace(/\(To read the image\(s\) above[^)]*(\)|$)|coral:\/\/?(artifacts\/)?[0-9a-f]*…?/gi, ' '); // a chat that opened with a picture: the person's words after the attachment, else "Image" (task #24534)
    const title = (said.replace(/\s+/g, ' ').trim() || (said === raw ? '' : 'Image'))
        .replace(/(?:\/[\w.@~+-]+){2,}\/?/g, m => m.replace(/\/+$/, '').split('/').pop()) // a path is its last folder
        .replace(/\b[A-Za-z]:\\(?:[^\\\s]+\\)*([^\\\s]+)/g, '$1');
    if (!title && s && /^rollout-/.test(String(s.session_id || ''))) { // a Codex rollout file's name is never a title (#15012): the time it ran, else plain words
        const t = new Date(s.last_timestamp || s.first_timestamp || ''), ok = !isNaN(t);
        return ok ? `Codex session, ${t.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}` : 'Codex session';
    }
    return title || (s && s.session_id ? `Chat ${String(s.session_id).replace(/^board:/, '').slice(0, 6)}` : 'Chat'); // an untitled chat still tells its row from the next one's (#6961)
}
