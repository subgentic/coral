/* An agent whose start was refused (#353) or whose wake failed (#25300): the server records a fixed code in start_failure and sends its one sentence in start_failure_text,
   which the page writes as text after the agent's name, so the two cannot differ. */

// cli_missing, cli_untrusted_mount, cli_path_unusable, hermes_gateway_refused, hermes_setup_failed; folder_gone, wake_failed, wake_error (#25300)
const REASONS = /^(cli_|hermes_|folder_gone$|wake_)/;
const FALLBACK = 'failed to start: its CLI is missing or can’t be run.';

/** True for a sleeping, not archived agent whose start was refused for its CLI. */
export function isStartFailed(row) {
    return !!row && !!row.sleeping && !row.archived && REASONS.test(row.start_failure);
}

/** The sentence for a failed-start row: the server's, bounded, or a plain one when an older server sent none. */
export function startFailedSentence(row) {
    const t = row && typeof row.start_failure_text === 'string' ? row.start_failure_text.trim() : '';
    return (t || FALLBACK).slice(0, 300);
}
