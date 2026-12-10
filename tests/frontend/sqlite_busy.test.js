'use strict';
// helpers/sqlite.js waits for another writer's lock instead of failing at once (task #25519). task_steps_browser failed a
// v2.1.37 gate with "database is locked (5)": its sqliteExec raced the running server's own write, and the helper opened
// SQLite with no busy timeout. Here a second process holds the write lock (BEGIN IMMEDIATE) for 1.5 s while the helper
// writes and reads: both must wait for it and succeed. Run twice: with the sqlite3 tool when it is on PATH, and with
// node:sqlite (PATH without the tool), the two ways the helper reaches SQLite.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('./helpers/child_process.js');

const HOLD_MS = 1500; // how long the other process keeps the write lock: the helper's write must outlast it, not race it

// The lock holder: opens the database, takes the write lock, says "held", and commits after HOLD_MS.
const HOLDER = `
const p = process.emitWarning; process.emitWarning = () => {};
const { DatabaseSync } = require('node:sqlite'); process.emitWarning = p;
const d = new DatabaseSync(process.argv[1]);
d.exec('BEGIN IMMEDIATE; INSERT INTO t (v) VALUES (\\'holder\\');');
process.stdout.write('held\\n');
setTimeout(() => { d.exec('COMMIT'); d.close(); }, ${HOLD_MS});
`;

async function scenario() {
    const { sqliteExec, sqliteText } = require('./helpers/sqlite.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coral-sqlite-busy-'));
    const db = path.join(dir, 'test.db');
    try {
        sqliteExec(db, 'PRAGMA journal_mode=WAL; CREATE TABLE t (v TEXT);'); // the server's databases are WAL, as here
        const holder = spawn(process.execPath, ['-e', HOLDER, db], { stdio: ['ignore', 'pipe', 'inherit'] });
        const exited = new Promise(r => holder.on('exit', code => r(code)));
        await new Promise((resolve, reject) => {
            let out = '';
            holder.stdout.on('data', b => { out += b; if (out.includes('held')) resolve(); });
            holder.on('exit', code => reject(new Error(`the lock holder exited (${code}) before it held the lock`)));
        });
        const t0 = Date.now();
        sqliteExec(db, "INSERT INTO t (v) VALUES ('helper');"); // the write waits for the holder's commit
        const waited = Date.now() - t0;
        assert.equal(await exited, 0, 'the lock holder committed');
        const rows = sqliteText(db, 'SELECT v FROM t ORDER BY rowid;').trim().split('\n');
        assert.deepEqual(rows, ['holder', 'helper'], 'the helper wrote after the holder committed');
        return waited;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (process.env.SQLITE_BUSY_CASE) {
    scenario().then(w => { console.log(`waited ${w} ms`); }, e => { console.error(e.message); process.exit(1); });
} else {
    const cli = !spawnSync('sqlite3', ['-version']).error;
    const cases = [];
    if (cli) cases.push(['the sqlite3 tool', process.env.PATH]);
    cases.push(['node:sqlite', path.dirname(process.execPath)]); // a PATH with node and no sqlite3: the helper's fallback
    let failed = 0;
    for (const [name, PATH] of cases) {
        const r = spawnSync(process.execPath, [__filename], { env: { ...process.env, PATH, SQLITE_BUSY_CASE: '1' }, encoding: 'utf8' });
        const said = `${r.stdout || ''}${r.stderr || ''}`.trim();
        if (r.status === 0) console.log(`ok - ${name}: a write while another process holds the lock waits for it (${said})`);
        else { failed++; console.log(`not ok - ${name}: ${said}`); }
    }
    if (failed) process.exit(1);
    console.log(`sqlite_busy: ok (${cases.length} ways to SQLite wait for a held lock)`);
}
