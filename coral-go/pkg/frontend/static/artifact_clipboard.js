import { importOnce } from './import_once.js';
const { copyWithToast } = await importOnce('./copied_note.js');
import { copyText, showToast } from './utils.js';

/** The agent-readable link names this immutable version, independent of its computer. */
export async function copyArtifactId(hex) {
    hex = String(hex || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(hex)) { showToast('Version ID is unavailable', true); return false; }
    const copied = await copyText(`coral://artifacts/${hex}`);
    showToast(copied ? 'Version ID copied' : 'Could not copy the version ID', !copied);
    return copied;
}

/** Copy an immutable artifact reference, or an ordinary file's absolute link. */
export function copyArtifactLink({ hex, url }) {
    return copyWithToast(hex ? `coral://artifacts/${hex}` : new URL(url, location.href).href, 'Link copied', 'The link could not be copied');
}
