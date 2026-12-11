// Inline browser-suite screenshot semantics: opt-in directory, unchanged name, no wait.
const fs = require('node:fs');
module.exports = Page => async name => {
    const d = process.env.CORAL_SCREENSHOT_DIR;
    if (!d) return;
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
};
