/* The toast after Set password, loaded only then so the start path stays the same size (task #23413).
 * 'Other computers can sign in' only while remote access is on (beta walk 6); a 409 means a password was already set. */
import { state } from './state.js';

export const passwordSetText = ok => !ok ? 'Already set: change it in Settings.'
    : state.privacyStatus?.remote_access_effective ? 'Password set. Other computers can sign in.' : 'Password set.';
