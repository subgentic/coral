// --coral-guide is a normal upload. A filename alone could be someone else's document.
const tour = 'A 3-minute tour of Coral: your Inbox, giving me goals, and adding agents. Read it, then ';
export const GUIDE_QUESTION = tour + 'dismiss it.';
const previousQuestion = tour + 'approve or dismiss it.';
export const isTutorialGuide = row => row?.name === 'getting-started.md' &&
    (row.review_question === GUIDE_QUESTION || row.review_question === previousQuestion);
