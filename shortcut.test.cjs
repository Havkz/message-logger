const assert = require('node:assert/strict');
const {test} = require('node:test');
const Plugin = require('./MessageLogger.plugin.js');

function fixture(t) {
    const settings = {bindingsState: {Delete_Message: true}, bindings: {Delete_Message: {click: 0, keycombo: [17]}}};
    const api = {Plugins: {
        isEnabled: name => name === 'MessageUtilities',
        get: name => name === 'MessageUtilities' ? {instance: {settings}} : undefined
    }};
    const previous = global.BdApi;
    global.BdApi = api;
    t.after(() => {
        if (previous === undefined) delete global.BdApi;
        else global.BdApi = previous;
    });
    const plugin = new Plugin();
    plugin.session = {};
    plugin.storage = {};
    const snapshots = [];
    plugin.save = async snapshot => {snapshots.push(structuredClone(snapshot));};
    const deleted = {type: 'deleted', channelId: 'c', messageId: 'm'};
    const edit = {...deleted, type: 'edited', before: 'first'};
    const otherEdit = {...edit};
    const otherChannel = {...edit, channelId: 'other'};
    const otherMessage = {...deleted, messageId: 'other'};
    plugin.entries = [deleted, edit, otherEdit, otherChannel, otherMessage];
    const pending = {...edit, before: 'pending'};
    plugin.pending = [pending];
    return {plugin, api, settings, snapshots, deleted, edit, otherEdit, otherChannel, otherMessage, pending};
}

function click(plugin, row, overrides = {}) {
    const event = {
        target: {closest: selector => selector === 'li[data-lml-native]' ? row : null},
        button: 0, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false,
        defaultPrevented: false, propagationStopped: false,
        preventDefault() {this.defaultPrevented = true;},
        stopPropagation() {this.propagationStopped = true;},
        ...overrides
    };
    plugin.onLoggedMessageClick(event);
    return [event.defaultPrevented, event.propagationStopped];
}

test('Ctrl+left click on a deleted copy removes only its channel-scoped history', async t => {
    const {plugin, snapshots, deleted, otherChannel, otherMessage} = fixture(t);
    assert.deepEqual(click(plugin, {lmlEntry: deleted}), [true, true]);
    assert.deepEqual(plugin.pending, []);
    assert.deepEqual(plugin.entries, [otherChannel, otherMessage]);
    await plugin.flush();
    assert.deepEqual(snapshots, [[otherChannel, otherMessage]]);
});

test('Ctrl+left click on an edited copy removes only that entry, including while pending', async t => {
    const {plugin, snapshots, deleted, edit, otherEdit, otherChannel, otherMessage, pending} = fixture(t);
    const remaining = [deleted, otherEdit, otherChannel, otherMessage];
    assert.deepEqual(click(plugin, {lmlEntry: edit}), [true, true]);
    assert.deepEqual(plugin.entries, remaining);
    assert.equal(plugin.entries[1], otherEdit, 'The value-identical sibling must survive by reference');
    assert.deepEqual(plugin.pending, [pending]);
    assert.deepEqual(click(plugin, {lmlEntry: pending}), [true, true]);
    assert.deepEqual(plugin.pending, []);
    await plugin.flush();
    assert.deepEqual(snapshots, [remaining]);
});

test('other clicks, inactive bindings and non-log rows are not intercepted', async t => {
    const {plugin, api, settings, snapshots, deleted} = fixture(t);
    const entries = [...plugin.entries];
    const pending = [...plugin.pending];
    const row = {lmlEntry: deleted};
    for (const [label, overrides] of Object.entries({
        'plain click': {ctrlKey: false}, 'right click': {button: 2},
        'Ctrl+Alt': {altKey: true}, 'Ctrl+Shift': {shiftKey: true}, 'Ctrl+Meta': {metaKey: true}
    })) assert.deepEqual(click(plugin, row, overrides), [false, false], label);
    assert.deepEqual(click(plugin, null), [false, false], 'real Discord row');
    assert.deepEqual(click(plugin, {lmlEntry: {...deleted}}), [false, false], 'stale entry reference');
    settings.bindings.Delete_Message.keycombo = [17, 16];
    assert.deepEqual(click(plugin, row), [false, false], 'different key binding');
    settings.bindings.Delete_Message = {click: 1, keycombo: [17]};
    assert.deepEqual(click(plugin, row), [false, false], 'different mouse binding');
    settings.bindings.Delete_Message.click = 0;
    settings.bindingsState.Delete_Message = false;
    assert.deepEqual(click(plugin, row), [false, false], 'disabled binding');
    settings.bindingsState.Delete_Message = true;
    api.Plugins.isEnabled = () => false;
    assert.deepEqual(click(plugin, row), [false, false], 'disabled MessageUtilities');
    assert.deepEqual(plugin.entries, entries);
    assert.deepEqual(plugin.pending, pending);
    await plugin.lastWrite;
    assert.deepEqual(snapshots, []);
});
