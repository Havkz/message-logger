const assert = require('node:assert/strict');
const Plugin = require('./MessageLogger.plugin.js');
const metadata = new Plugin();
const author = {id: 'other', username: 'Native', primaryGuild: {tag: 'TEST'}, getName() {}};
metadata.remember('c', {id: 'native', content: '> *Before*', author, type: 0,
    timestamp: new Date('2026-12-04T12:00:00Z'), attachments: Array.from({length: 30}, (_, i) => ({id: String(i)})),
    embeds: [], reactions: []});
const nativeData = metadata.recent.get('c:native').nativeData;
assert.equal(nativeData.timestamp, '2026-12-04T12:00:00.000Z');
assert.equal(nativeData.author.primaryGuild.tag, 'TEST');
assert.equal(nativeData.author.getName, undefined, 'Never persist native methods or React objects');
assert.equal(nativeData.attachments.length, 20, 'Bound serialized attachment metadata');
metadata.remember('c', {id: 'malformed', content: 'kept', author, attachments: {broken: true}});
assert.equal(metadata.recent.get('c:malformed').content, 'kept', 'Malformed optional metadata must not lose text');
assert.equal(metadata.recent.get('c:malformed').nativeData, undefined);
metadata.remember('c', {id: 'large', content: 'kept', author, embeds: [{description: 'x'.repeat(33000)}]});
assert.equal(metadata.recent.get('c:large').nativeData, undefined, 'Bound JSON metadata per entry');
const messages = new Map([['1', {content: 'before', author: {username: 'Alice'}}], ['2', {content: '<b>literal</b>'}]]);
const dispatcher = {
    _interceptors: [],
    addInterceptor(fn) {this._interceptors.push(fn);},
    dispatch(event) {return this.process(event);},
    process(event) {
    if (this._interceptors.some(fn => fn(event))) return 'blocked';
    if (event.type === 'MESSAGE_UPDATE' && typeof event.message.content === 'string') messages.get(event.message.id).content = event.message.content;
    if (event.type === 'MESSAGE_DELETE') messages.delete(event.id);
    if (event.type === 'MESSAGE_DELETE_BULK') for (const id of event.ids) messages.delete(id);
    return 'passed through';
}};
let currentUser = {id: 'self'};
const userStore = {getCurrentUser: () => currentUser};
let disk = [{type: 'bad'}];
let writes = 0;
let confirm;
global.window = new EventTarget();
global.BdApi = {
    Data: {load: () => [{type: 'bad'}], save: () => assert.fail('Unexpected synchronous save')},
    DOM: {addStyle() {}, removeStyle() {}},
    Webpack: {getStore: name => name === 'UserStore' ? userStore : name === 'MessageStore' ? {_dispatcher: dispatcher, getMessage: (_channel, id) => messages.get(id)} : {getChannel: () => ({name: 'general'})}},
    UI: {showToast() {}, showConfirmationModal: (_title, _text, {onConfirm}) => {confirm = onConfirm;}},
    React: {createElement: (type, props, ...children) => ({type, props, children}), useSyncExternalStore: (_subscribe, snapshot) => snapshot(), useState: () => ['all', () => {}]}
};
global.indexedDB = {open() {
    const request = {result: {
        createObjectStore() {},
        transaction() {
            const tx = {objectStore: () => ({
                get() { const req = {result: structuredClone(disk)}; queueMicrotask(() => req.onsuccess()); return req; },
                put(snapshot) { setImmediate(() => {writes++; disk = structuredClone(snapshot); tx.oncomplete();}); }
            })};
            return tx;
        }
    }};
    queueMicrotask(() => {request.onupgradeneeded(); request.onsuccess();});
    return request;
}};
(async () => {
const plugin = new Plugin();
const original = dispatcher.dispatch;
const otherInterceptor = () => false;
dispatcher.addInterceptor(otherInterceptor);
await plugin.start();
assert.deepEqual(plugin.entries, []);
assert.equal(dispatcher.process({type: 'MESSAGE_UPDATE', message: {channel_id: 'c', id: '1', content: 'after'}}), 'passed through');
dispatcher.dispatch({type: 'MESSAGE_UPDATE', message: {channel_id: 'c', id: '1', content: 'after'}});
dispatcher.dispatch({type: 'MESSAGE_UPDATE', message: {channel_id: 'c', id: '1'}});
dispatcher.dispatch({type: 'MESSAGE_REACTION_ADD', channelId: 'c', id: '1'});
assert.equal(dispatcher.process({type: 'MESSAGE_DELETE_BULK', channelId: 'c', ids: ['1', '2', '2', 'uncached']}), 'passed through');
assert.equal(plugin.entries.length, 0, 'UI must not run inside dispatch');
assert.equal(writes, 0);
await plugin.flush();
assert.deepEqual(plugin.entries.map(({type, before, after}) => [type, before, after]), [['deleted', 'after', null], ['deleted', '<b>literal</b>', null], ['edited', 'before', 'after']]);
assert.equal(writes, 1);
plugin.stop();
assert.equal(dispatcher.dispatch, original);
assert.deepEqual(dispatcher._interceptors, [otherInterceptor]);
const restarted = new Plugin();
await restarted.start();
assert.equal(restarted.entries.length, 3);
const panel = restarted.getSettingsPanel();
assert.equal(panel.children.length, 2, 'Settings must only explain inline logging and offer clear, not a second message list');
panel.children[1].props.onClick();
assert.equal(disk.length, 3);
confirm();
await restarted.lastWrite;
assert.deepEqual(disk, []);
for (let i = 0; i < 510; i++) {
    messages.set(String(i), {content: 'text'});
    dispatcher.dispatch({type: 'MESSAGE_DELETE', channelId: 'c', id: String(i)});
}
assert.equal(restarted.pending.length, 500);
let renders = 0;
restarted.subscribe(() => renders++);
restarted.stop();
assert.equal(dispatcher.dispatch, original);
assert.deepEqual(dispatcher._interceptors, [otherInterceptor]);
assert.equal(renders, 0, 'Stop must not trigger the settings UI');
assert.deepEqual(disk, [], 'Stop must not write synchronously');
await restarted.start();
assert.equal(restarted.entries.length, 500);
assert.equal(disk.length, 500);
restarted.stop();
const interrupted = new Plugin();
const starting = interrupted.start();
interrupted.stop();
await starting;
assert.deepEqual(dispatcher._interceptors, [otherInterceptor], 'Stopped startup must not install a late hook');
const unavailable = new Plugin();
unavailable.openStorage = async () => { throw new Error('test storage unavailable'); };
const report = console.error;
console.error = () => {};
try { await unavailable.start(); } finally { console.error = report; }
messages.set('session-only', {content: 'session-only'});
dispatcher.process({type: 'MESSAGE_DELETE', channelId: 'c', id: 'session-only'});
await unavailable.flush();
assert.equal(unavailable.entries[0].before, 'session-only');
unavailable.stop();
assert.deepEqual(dispatcher._interceptors, [otherInterceptor]);
const filtered = new Plugin();
await filtered.start();
filtered.setEntries([]);
const seed = (id, authorId) => messages.set(id, {id, content: `before ${id}`, author: {id: authorId, username: authorId}});
const dispatch = event => assert.equal(dispatcher.process(event), 'passed through', `${event.type} must remain native`);
for (const [id, authorId] of [['own-edit', 'self'], ['foreign-edit', 'other'], ['own-delete', 'self'], ['foreign-delete', 'other'], ['own-bulk', 'self'], ['foreign-bulk', 'other']]) seed(id, authorId);
for (const id of ['own-edit', 'foreign-edit']) {
    dispatch({type: 'MESSAGE_UPDATE', message: {channel_id: 'c', id, content: `after ${id}`}});
    assert.equal(messages.get(id).content, `after ${id}`, 'Native edits must update MessageStore');
}
for (const id of ['own-delete', 'foreign-delete']) {
    dispatch({type: 'MESSAGE_DELETE', channelId: 'c', id});
    assert.equal(messages.has(id), false, 'Native deletes must remove messages');
}
dispatch({type: 'MESSAGE_DELETE_BULK', channelId: 'c', ids: ['own-bulk', 'foreign-bulk', 'foreign-bulk', 'missing']});
assert.equal(messages.has('own-bulk'), false);
assert.equal(messages.has('foreign-bulk'), false);
for (const [id, authorId] of [['own-recent', 'self'], ['foreign-recent', 'other'], ['own-recent-bulk', 'self'], ['foreign-recent-bulk', 'other']]) {
    dispatch({type: 'MESSAGE_CREATE', message: {channel_id: 'c', id, content: `before ${id}`, author: {id: authorId}}});
    assert.equal(messages.has(id), false, 'Fallback fixture must not exist in MessageStore');
}
dispatch({type: 'MESSAGE_DELETE', channelId: 'c', id: 'own-recent'});
dispatch({type: 'MESSAGE_DELETE', channelId: 'c', id: 'foreign-recent'});
dispatch({type: 'MESSAGE_DELETE_BULK', channelId: 'c', ids: ['own-recent-bulk', 'foreign-recent-bulk']});
// Change accounts after startup so a captured startup ID cannot satisfy this regression.
currentUser = {id: 'other'};
seed('new-own', 'other');
seed('former-own', 'self');
dispatch({type: 'MESSAGE_DELETE_BULK', channelId: 'c', ids: ['new-own', 'former-own']});
const expected = ['foreign-edit', 'own-delete', 'foreign-delete', 'own-bulk', 'foreign-bulk', 'own-recent', 'foreign-recent', 'own-recent-bulk', 'foreign-recent-bulk', 'new-own', 'former-own'].sort();
assert.deepEqual(filtered.pending.map(entry => entry.messageId).sort(), expected, 'Remote deletes must be captured regardless of author, own edits stay excluded');
for (const id of ['local-own', 'local-admin']) {
    seed(id, id === 'local-own' ? 'other' : 'self');
    dispatch({type: 'MESSAGE_DELETE', channelId: 'c', id, local: true});
}
assert.deepEqual(filtered.pending.map(entry => entry.messageId).sort(), expected, 'Native local-only removals must not be logged');
await filtered.flush();
assert.deepEqual(filtered.entries.map(entry => entry.messageId).sort(), expected, 'Own remote deletions must also persist');
filtered.stop();
currentUser = {id: 'self'};
assert.deepEqual(dispatcher._interceptors, [otherInterceptor]);
console.log('PASS: internal events, batching, async persistence, UI, cap, teardown, metadata, local-only exclusion, remote own deletions and runtime own-edit exclusion');
})().catch(error => {console.error(error); process.exitCode = 1;});
