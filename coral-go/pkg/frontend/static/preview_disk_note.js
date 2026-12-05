/* The open file's "changed on disk" note (#10334): a file with unsaved edits that changed on disk keeps the edits and says so, with a Reload that is the person's own click.
 * Lazy (task #24310): the note is rare, so it loads the first time it is shown and the start path does not carry it. */

/** Put the note at the top of the preview body `body`; `reload` replaces the edits with the file as it is now. */
export function showDiskNote(body, reload) {
    body.querySelector('.preview-disk-note')?.remove();
    const note = document.createElement('div');
    note.className = 'preview-disk-note'; note.setAttribute('role', 'status');
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'btn btn-small'; btn.textContent = 'Reload from disk'; btn.title = 'Replaces your unsaved edits with the file as it is now';
    btn.addEventListener('click', reload);
    note.append('The file changed on disk. Your unsaved edits are kept. ', btn);
    body.prepend(note);
}
