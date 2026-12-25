/* Baseline snapshot of Settings when the dialog opens. Row autosave updates the saved settings baseline after each successful request. */
let _settingsAtOpen = null;
export const settingsAtOpen = () => _settingsAtOpen;
export const setSettingsAtOpen = v => { _settingsAtOpen = v; };
