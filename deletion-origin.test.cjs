const assert = require('node:assert/strict');
const {test} = require('node:test');
const Plugin = require('./MessageLogger.plugin.js');

// Standalone fixture: no Discord, browser, storage or real deletion requests.
global.BdApi = {
    DOM: {removeStyle() {}},
    Webpack: {getStore: name => name === 'UserStore' ? {getCurrentUser: () => ({id: 'self'})} : undefined}
};

function fixture(t) {
    const plugin = new Plugin();
    plugin.session = {};
    plugin.persist = () => {};
    plugin.flush = () => {clearTimeout(plugin.timer); plugin.timer = null;};
    t.after(() => plugin.stop());
    const messages = new Map();
    const store = {getMessage: (channel, id) => messages.get(`${channel}:${id}`)};
    const channels = {getChannel: () => ({name: 'test'})};
    const seed = (id, author = 'other', channel = 'c') => {
        const message = {id, content: `before ${id}`, author: {id: author, username: author}};
        messages.set(`${channel}:${id}`, message);
        return message;
    };
    const capture = (id, extra = {}) => plugin.capture({type: 'MESSAGE_DELETE', channelId: 'c', id, ...extra}, store, channels);
    return {plugin, messages, store, channels, seed, capture};
}

test('withLocalDelete marks before synchronous events and preserves exact return values', (t) => {
    const {plugin, seed, capture} = fixture(t);
    seed('local', 'self');
    const result = {};
    assert.equal(plugin.withLocalDelete('c', ['local'], () => {
        assert.ok(plugin.localDeletes instanceof Map);
        assert.deepEqual(capture('local'), [], 'Event emitted synchronously inside run must be suppressed');
        return result;
    }), result);
    for (const value of [undefined, null, false, 0, 'native']) {
        assert.equal(plugin.withLocalDelete('c', [], () => value), value);
    }
});

test('deletion origin, not author, controls filtering and local:true is respected', (t) => {
    const {plugin, seed, capture, store, channels} = fixture(t);
    seed('own', 'self');
    seed('foreign');
    assert.equal(capture('own')[0].authorId, 'self', 'Another client/moderator deleting own-authored text must be logged');
    assert.equal(capture('foreign')[0].authorId, 'other');
    seed('flagged');
    assert.deepEqual(capture('flagged', {local: true}), []);
    seed('not-flagged');
    assert.equal(capture('not-flagged', {local: false}).length, 1);
    seed('own-edit', 'self');
    seed('foreign-edit');
    const edit = id => plugin.capture({type: 'MESSAGE_UPDATE', message: {channel_id: 'c', id, content: 'after'}}, store, channels);
    assert.deepEqual(edit('own-edit'), [], 'Own edits remain excluded');
    assert.equal(edit('foreign-edit')[0].type, 'edited');
});

test('bulk deletes suppress only marked IDs and remain channel scoped', (t) => {
    const {plugin, seed, capture, store, channels} = fixture(t);
    seed('local');
    seed('own-remote', 'self');
    seed('remote');
    seed('local', 'other', 'different');
    plugin.withLocalDelete('c', ['local'], () => undefined);
    const records = plugin.capture({type: 'MESSAGE_DELETE_BULK', channelId: 'c', ids: ['local', 'own-remote', 'remote', 'remote']}, store, channels);
    assert.deepEqual(records.map(record => record.messageId), ['own-remote', 'remote']);
    assert.equal(capture('local', {channelId: 'different'}).length, 1);
    assert.deepEqual(plugin.capture({type: 'MESSAGE_DELETE_BULK', channelId: 'c', ids: ['remote'], local: true}, store, channels), []);
});

test('recent cache fallback obeys the same origin rules', (t) => {
    const {plugin, capture} = fixture(t);
    for (const [id, author] of [['own-fallback', 'self'], ['local-fallback', 'other']]) {
        plugin.remember('c', {id, content: 'cached', author: {id: author}});
    }
    plugin.withLocalDelete('c', ['local-fallback'], () => undefined);
    assert.equal(capture('own-fallback')[0].before, 'cached');
    assert.deepEqual(capture('local-fallback'), []);
});

test('parallel operations preserve promise identity and cover events before and after settlement', async (t) => {
    const {plugin, seed, capture} = fixture(t);
    for (const id of ['a', 'b', 'remote']) seed(id);
    let resolveA;
    let resolveB;
    const a = new Promise(resolve => {resolveA = resolve;});
    const b = new Promise(resolve => {resolveB = resolve;});
    assert.equal(plugin.withLocalDelete('c', ['a'], () => a), a);
    assert.equal(plugin.withLocalDelete('c', ['b'], () => b), b);
    assert.deepEqual(capture('a'), []);
    resolveB('second');
    assert.equal(await b, 'second');
    assert.deepEqual(capture('b'), [], 'Late dispatch after fulfillment remains local');
    assert.equal(capture('remote').length, 1, 'Concurrent unrelated delete is not suppressed');
    resolveA('first');
    assert.equal(await a, 'first');
    assert.deepEqual(capture('a'), [], 'Repeated/delayed events remain suppressed within TTL');
});

test('native synchronous errors and rejected promises are not wrapped or swallowed', async (t) => {
    const {plugin, seed, capture} = fixture(t);
    seed('throw');
    seed('reject');
    const error = new Error('native deletion failed');
    assert.throws(() => plugin.withLocalDelete('c', ['throw'], () => {
        assert.deepEqual(capture('throw'), []);
        throw error;
    }), actual => actual === error);
    const rejection = Promise.reject(error);
    const observed = assert.rejects(rejection, actual => actual === error);
    assert.equal(plugin.withLocalDelete('c', ['reject'], () => rejection), rejection);
    await observed;
});

test('local markers expire after two minutes and refresh without early eviction', (t) => {
    const {plugin, seed, capture} = fixture(t);
    const originalNow = Date.now;
    let now = 1000000;
    Date.now = () => now;
    try {
        seed('expiring');
        plugin.withLocalDelete('c', ['expiring'], () => undefined);
        now += 119999;
        assert.deepEqual(capture('expiring'), []);
        now += 2;
        assert.equal(capture('expiring').length, 1, 'Expired marker must not hide a later remote delete');
        seed('refresh');
        plugin.withLocalDelete('c', ['refresh'], () => undefined);
        now += 119999;
        plugin.withLocalDelete('c', ['refresh'], () => undefined);
        now += 2;
        assert.deepEqual(capture('refresh'), [], 'Repeated local intent renews the TTL');
        now += 120001;
        assert.equal(capture('refresh').length, 1);
    } finally {
        Date.now = originalNow;
    }
});

test('marker map is capped at 1500 and stop clears all deletion intent', (t) => {
    const {plugin, seed, capture} = fixture(t);
    const ids = Array.from({length: 1501}, (_, index) => String(index));
    plugin.withLocalDelete('c', ids, () => undefined);
    assert.equal(plugin.localDeletes.size, 1500);
    seed('0');
    seed('1500');
    assert.equal(capture('0').length, 1, 'Oldest marker is evicted at the cap');
    assert.deepEqual(capture('1500'), []);
    // Teardown must clear markers without requiring a started Discord session.
    plugin.stop();
    assert.equal(plugin.localDeletes.size, 0);
    assert.equal(capture('1500').length, 1, 'Restart cannot inherit deletion intent');
});

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
    return {promise, resolve, reject};
}

test('same-ID concurrent attempts retain intent until the last attempt settles', async t => {
    const {plugin, seed, capture} = fixture(t);
    seed('shared');
    const first = deferred(), second = deferred();
    plugin.withLocalDelete('c', ['shared'], () => first.promise);
    plugin.withLocalDelete('c', ['shared'], () => second.promise);
    assert.deepEqual(capture('shared'), []);
    first.reject(new Error('first failed'));
    await first.promise.catch(() => {});
    assert.equal(plugin.localDeletes.size, 1, 'One failure must not discard the other request');
    assert.deepEqual(plugin.pending, []);
    second.resolve({ok: true});
    await second.promise;
    assert.deepEqual(capture('shared'), []);
    assert.deepEqual(plugin.pending, []);
});

test('failed requests replay held gateway deletes exactly once, including HTTP failure responses', async t => {
    const {plugin, seed, capture} = fixture(t);
    for (const [id, response] of [['reject', null], ['http', {status: 403, ok: false}]]) {
        seed(id, 'self');
        const request = deferred();
        plugin.withLocalDelete('c', [id], () => request.promise);
        assert.deepEqual(capture(id), []);
        assert.deepEqual(capture(id), [], 'Duplicate gateway events must be coalesced');
        if (response) request.resolve(response);
        else request.reject(new Error('network failure'));
        await request.promise.catch(() => {});
        assert.equal(plugin.pending.filter(entry => entry.messageId === id).length, 1);
        assert.equal(plugin.localDeletes.has(`c:${id}`), false);
    }
});

test('same-ID final failure replays once, but failure after another success never replays', async t => {
    for (const firstSucceeds of [false, true]) {
        const {plugin, seed, capture} = fixture(t);
        seed('same');
        const first = deferred(), second = deferred();
        plugin.withLocalDelete('c', ['same'], () => first.promise);
        plugin.withLocalDelete('c', ['same'], () => second.promise);
        assert.deepEqual(capture('same'), []);
        if (firstSucceeds) first.resolve({ok: true});
        else first.reject(new Error('first failed'));
        await first.promise.catch(() => {});
        assert.deepEqual(plugin.pending, []);
        second.reject(new Error('second failed'));
        await second.promise.catch(() => {});
        assert.equal(plugin.pending.length, firstSucceeds ? 0 : 1);
        if (!firstSucceeds) assert.equal(plugin.pending[0].messageId, 'same');
    }
});

test('successful deletion purges older pending and persisted versions only for its channel/message', async t => {
    const {plugin} = fixture(t);
    const versions = [
        {channelId: 'c', messageId: 'target', type: 'edited'},
        {channelId: 'c', messageId: 'target', type: 'deleted'},
        {channelId: 'other', messageId: 'target'},
        {channelId: 'c', messageId: 'keep'}
    ];
    plugin.pending = versions.slice();
    plugin.entries = versions.slice();
    let saved;
    plugin.persist = entries => {saved = entries;};
    const request = deferred();
    plugin.withLocalDelete('c', ['target'], () => request.promise);
    assert.equal(plugin.entries.length, 4, 'Request start alone must not destroy history');
    request.resolve({status: 204});
    await request.promise;
    assert.deepEqual(plugin.entries, versions.slice(2));
    assert.deepEqual(plugin.pending, versions.slice(2));
    assert.deepEqual(saved, versions.slice(2));
});

test('account changes and stop invalidate late request callbacks', async t => {
    for (const [transition, succeeds] of [['account', true], ['account', false], ['stop', true], ['stop', false]]) {
        const {plugin, seed, capture} = fixture(t);
        let account = 'self';
        plugin.currentUserId = () => account;
        seed('late');
        const request = deferred();
        plugin.withLocalDelete('c', ['late'], () => request.promise);
        assert.deepEqual(capture('late'), []);
        const keep = {channelId: 'c', messageId: 'late'};
        plugin.entries = [keep];
        if (transition === 'account') {account = 'new-account'; plugin.pruneDeletes();}
        else {plugin.stop(); plugin.session = {};}
        if (succeeds) request.resolve({ok: true});
        else request.reject(new Error('late failure'));
        await request.promise.catch(() => {});
        assert.deepEqual(plugin.entries, [keep], `${transition} must prevent late history removal`);
        assert.deepEqual(plugin.pending, [], `${transition} must not replay old held records`);
        assert.equal(plugin.localDeletes.size, 0);
    }
});

test('HTTP deletion patches preserve this, args, return identity and unrelated traffic, then unpatch', async t => {
    const {plugin} = fixture(t);
    const previous = {getModule: BdApi.Webpack.getModule, Patcher: BdApi.Patcher};
    t.after(() => {BdApi.Webpack.getModule = previous.getModule; BdApi.Patcher = previous.Patcher;});
    const calls = [];
    const response = Promise.resolve({status: 204});
    const http = Object.fromEntries(['get', 'post', 'put', 'patch', 'del'].map(method => [method, function (...args) {
        calls.push({method, context: this, args});
        return response;
    }]));
    const originalDel = http.del, originalPost = http.post;
    BdApi.Webpack.getModule = predicate => {assert.ok(predicate(http)); return http;};
    BdApi.Patcher = {instead(_name, object, method, callback) {
        const original = object[method];
        object[method] = function (...args) {return callback(this, args, original);};
        return () => {object[method] = original;};
    }};
    plugin.patchDeletes();
    const context = {native: true};
    const extra = {extra: true};
    const del = {url: '/api/v9/channels/123/messages/456'};
    assert.equal(http.del.call(context, del, extra), response);
    assert.equal(plugin.localDeletes.has('123:456'), true);
    assert.deepEqual(calls[0], {method: 'del', context, args: [del, extra]});
    const bulk = {url: '/channels/123/messages/bulk-delete', body: {messages: ['457', '458']}};
    assert.equal(http.post.call(context, bulk, extra), response);
    assert.equal(plugin.localDeletes.has('123:457'), true);
    assert.equal(plugin.localDeletes.has('123:458'), true);
    const count = plugin.localDeletes.size;
    for (const [method, request] of [
        ['del', {url: '/channels/123/messages/999/reactions'}],
        ['post', {url: '/channels/123/messages/999'}],
        ['post', {url: '/channels/123/messages/bulk-delete', body: {messages: ['invalid']}}],
        ['del', {url: '/guilds/123'}]
    ]) {
        assert.equal(http[method].call(context, request, extra), response);
        assert.equal(plugin.localDeletes.size, count);
        assert.deepEqual(calls.at(-1), {method, context, args: [request, extra]});
    }
    await response;
    plugin.stop();
    assert.equal(http.del, originalDel);
    assert.equal(http.post, originalPost);
    assert.equal(plugin.localDeletes.size, 0);
});

test('partial hook installation rolls back and reports unavailable detection', t => {
    const {plugin} = fixture(t);
    const previous = {getModule: BdApi.Webpack.getModule, Patcher: BdApi.Patcher, UI: BdApi.UI};
    t.after(() => {BdApi.Webpack.getModule = previous.getModule; BdApi.Patcher = previous.Patcher; BdApi.UI = previous.UI;});
    const http = Object.fromEntries(['get', 'post', 'put', 'patch', 'del'].map(key => [key, () => {}]));
    const original = http.del;
    let warnings = 0;
    BdApi.Webpack.getModule = () => http;
    BdApi.UI = {showToast(_text, options) {assert.equal(options.type, 'warning'); warnings++;}};
    BdApi.Patcher = {instead(_name, object, method) {
        if (method === 'post') throw Error('unsupported patch');
        object[method] = () => {};
        return () => {object[method] = original;};
    }};
    assert.doesNotThrow(() => plugin.patchDeletes());
    assert.equal(http.del, original);
    assert.equal(plugin.unpatchDeletes, undefined);
    assert.equal(warnings, 1);
});
