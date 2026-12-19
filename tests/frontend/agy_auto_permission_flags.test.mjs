// #28053: the selected Auto mode must reach the existing guarded native Auto path.
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';
installDom({ mode: 'local' });
const m = await importUi('permission_flags');
for (const type of ['agy','antigravity','gemini']) {
    assert.equal(m._getPermissionFlagsForAgentMode(type,'auto'),'--permission-mode auto');
    assert.equal(m._getPermissionFlagsForAgentMode(type,'bypassPermissions'),'--dangerously-skip-permissions');
    assert.equal(m._normalizePermFlagsForAgent('--model x --dangerously-skip-permissions',type,'auto'),'--model x --permission-mode auto');
    assert.match(m.permissionDescription(type,'auto'),/otherwise it asks before acting/);
}
assert.equal(m._permissionModeFromFlags('--mode auto'),'auto');
assert.equal(m._permissionModeFromFlags('--mode=auto'),'auto');
assert.equal(m._permissionModeFromFlags('--mode plan'),'plan');
assert.equal(m._permissionModeFromFlags('--mode accept-edits'),'acceptEdits');
assert.equal(m._permissionModeFromFlags('--mode auto --dangerously-skip-permissions'),'bypassPermissions');
assert.equal(m._permissionModeFromFlags('--mode autonomous'),'');
console.log('PASS Antigravity native Auto flags, aliases, round trip, explicit Bypass and description');
