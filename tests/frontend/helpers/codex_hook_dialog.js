// Scripted CLI for isolated hook-review probes; it never executes a hook or calls a model.
const fs = require('node:fs');
const path = require('node:path');
module.exports = function writeCodex(dir, DIALOG) {
    if (process.platform === 'win32') {
        // A real Codex on Windows is npm's .cmd shim that runs node on a script. Coral unwraps that to node.exe and the script, so its -c hook arguments (a " and an &) never meet cmd.exe; a plain scripted .cmd is refused for them (#16224).
        const cli = path.join(dir, 'codex.cmd'), js = path.join(dir, 'codex.js');
        fs.writeFileSync(js, ['const a = process.argv[2];',
            "if (a === '--version') { console.log('codex-cli 0.174.0'); process.exit(0); }",
            "if (a === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }",
            `console.log(${JSON.stringify(DIALOG.join('\n'))});`, 'process.stdin.resume();', ''].join('\n'));
        fs.writeFileSync(cli, ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
            'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
            'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\codex.js" %*', ''].join('\r\n'));
        return cli;
    }
    const cli = path.join(dir, 'codex');
    fs.writeFileSync(cli, ['#!/bin/sh', 'case "$1" in --version) echo "codex-cli 0.174.0"; exit 0;; login) echo "Logged in using ChatGPT"; exit 0;; esac',
        `printf '%s\\n' ${DIALOG.map(l => `'${l.replace(/'/g, "'\\''")}'`).join(' ')}`, 'exec cat >/dev/null', ''].join('\n'), { mode: 0o755 });
    return cli;
};
