// Saved's Open / Done is the Filters panel's first field, Show (mock v4, task #22754): the suites pick it through that select, as a person does, and read it back.
const pickSavedShow = key => `(() => { const s = document.getElementById('inbox-saved-show'); if (!s) return false; s.value = ${JSON.stringify(key)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;
const savedShowJs = `(s => s ? [...s.options].map(o => o.textContent.trim() + (o.value === s.value ? '*' : '')) : [])(document.getElementById('inbox-saved-show'))`;
module.exports = { pickSavedShow, savedShowJs };
