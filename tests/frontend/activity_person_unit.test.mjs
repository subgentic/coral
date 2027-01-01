import assert from 'node:assert/strict';
import { activityPerson, provenance } from '../../coral-go/pkg/frontend/static/activity_person.js';

const row = { person: 'opaque-key', actor: 'opaque-actor', person_from: 'Studio', person_kind: 'collaborator', source: 'hub', hint: 'phone', surface: 'chat' };
const p = activityPerson(row, { name: 'Lee', from: 'Studio', kind: 'collaborator' });
assert.equal(provenance(p, row), 'Lee · Studio · Collaborator · Phone (reported) · Chat');
assert.equal(provenance(p, { surface: 'inbox' }), 'Lee · Studio · Collaborator · Inbox');
assert.equal(activityPerson(row, null, {kind:'self-hosted', name:'Lee'}).origin, 'Studio');
assert.equal(activityPerson({source:'local'}).origin, 'This computer');
assert.equal(activityPerson({source:'hub'}).origin, 'Coral Hub');
assert.equal(activityPerson(row, {name:'A\u202eB'}).name, 'A<U+202E>B');
for (const value of ['private@example.org', row.person, row.actor, 'a'.repeat(64)]) {
    const bad = {...row, person_from:value, person_name:value, hint:value, surface:value, person_kind:value};
    const person = activityPerson(bad, {name:value, from:value, kind:value});
    assert.equal(person.name, '');
    assert.equal(provenance({...person, label:'Operator 3'}, bad), 'Operator 3 · Unnamed operator · Coral Hub');
}
assert.equal(activityPerson(row, {name:'Private',unverified:true}).name, '');
// One grouped label can appear on actions made through different surfaces or links.
const sameLabel = activityPerson({source:'local'}, {name:'Lee'});
assert.equal(provenance(sameLabel, {source:'hub'}), 'Lee · Coral Hub');
