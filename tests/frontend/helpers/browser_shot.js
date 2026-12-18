// Inline browser-suite screenshot semantics: opt-in directory, unchanged name, no wait.
const fs = require('node:fs');
module.exports = Page => async name => {
    const d = process.env.CORAL_SCREENSHOT_DIR;
    if (!d) return;
    fs.mkdirSync(d, { recursive: true });
    const png = (await Page.captureScreenshot({ format: 'png' })).data;
    fs.writeFileSync(`${d}/${name}.png`, Buffer.from(png, 'base64'));
    if (process.env.SHOT_B64) console.log(`B64START ${name}\n${png}\nB64END`); // a remote run: the picture comes back through the log
};
