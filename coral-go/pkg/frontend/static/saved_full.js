/* A save refused because the saved list is full (task #25967). Loaded only then (saved_marks.js), not at start. A full list answers 409: Coral's own with its text, the Hub's as
 * {"error":"saved_full"} (the Hub does not pass the computer's text through). Both read as the same plain line, with the store's cap. Pure: node saved_full.test.mjs. */

/** How many messages can be saved: store.MaxSavedMessages, which TestSavedMaxInTheDashboardIsTheStoresCap pins. */
export const SAVED_MAX = 2000;
export const SAVED_FULL = `Your saved list is full (${SAVED_MAX}). Remove some to save more.`;

/** The error a 409 throws: its plain line is what the toast shows, alone, without "Could not save the message:". */
export const fullError = () => Object.assign(new Error(SAVED_FULL), { plain: SAVED_FULL });
