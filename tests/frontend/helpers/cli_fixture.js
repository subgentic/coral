// A program that answers `--version` the way a CLI does, for a suite that saves a CLI path in Settings > Providers. Saving a Claude or Codex path asks the program for its version and refuses one that
// does not answer with a version number (task #24752), so /bin/echo, `true` or whoami.exe no longer do. This writes a tiny script (a shell script, or a .cmd shim on Windows, the shape the real npm CLIs
// have there) that prints "<version> (<name>)" and returns its absolute path, in a folder of its own: `cliFixture(dir, 'claude')`. The same file on every OS, so the suite is green everywhere (task #24989).
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/** A new folder for the fixtures (its path has none of the characters a CLI path may not hold). */
const cliFixtureDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'coral-cli-fixture-'));

/** The path of an executable named `name` in `dir` that prints `2.1.31 (name)` for any arguments. */
function cliFixture(dir, name, version = '2.1.31') {
    const line = `${version} (${name})`;
    if (process.platform === 'win32') {
        const file = path.join(dir, `${name}.cmd`);
        fs.writeFileSync(file, `@echo off\r\necho ${line}\r\n`);
        return file;
    }
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!/bin/sh\necho '${line}'\n`, { mode: 0o755 });
    return file;
}
/** Removes the fixtures' folder. On Windows a .cmd that Coral's --version check just ran can stay locked for a moment, and a plain rmSync threw EBUSY
 * out of a suite's cleanup (settings_stale_save, windows-tests run 50219418531, task #27620): it tries again for up to 2 s. */
const removeFixtureDir = dir => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
module.exports = { cliFixture, cliFixtureDir, removeFixtureDir };
