import assert from 'node:assert/strict';
import {recognizedArrowApproval as can} from '../../coral-go/pkg/frontend/static/inbox_approval_menu.js';
const p={unnumbered:true,target:'touch /tmp/example',options:[{n:1,label:'Yes, run command',kind:'allow_once'},{n:2,label:'Yes, always allow',kind:'allow_always'},{n:4,label:'No, cancel',kind:'reject'}]};
for(const agent_type of ['agy','antigravity','gemini'])assert.equal(can({agent_type},p),true);
for(const agent_type of ['claude','codex','terminal','',undefined])assert.equal(can({agent_type},p),false);
for(const delta of [{target:''},{target:null},{options:[{n:1,label:'Yes'}]},{options:[{n:'1',kind:'allow_once'}]},{only_reject:true},{unreadable:true},{multi:true},{unnumbered:false}])assert.equal(can({agent_type:'agy'},{...p,...delta}),false,JSON.stringify(delta));
console.log('inbox arrow approval: only recognized whole tool approvals on the named CLIs');
