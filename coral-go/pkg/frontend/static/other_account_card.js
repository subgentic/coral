// The sign-in card's words when an agent's session is on another Claude account (#26440, #26465): the CLI refused the message, so nothing was sent, and the person picks
// the account in the terminal (Coral never picks one). Lazy, as a rare card is (task #26511): needs_input_card.js loads it the first time the card shows, and draws again.
export const q = "is on another Claude account";
export const c = "Choose the account in the terminal, then send your message again. Nothing was sent.";
