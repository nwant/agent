import {
    Keymap, Macro, TextMacroAction, CommandMacroAction, MAX_ALLOWED_MACROS, US_BASIC_SCANCODE_TEXTS, UHK_80_USER_CONFIG, UserConfiguration,
    type McpToolCall,
} from 'uhk-common';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { MacroJson } from './config-diff.js';
import { readFirmwareCommands } from './firmware-commands.js';
import { handleMcpTool, type McpDeviceInfo } from './tool-handler.js';

import { getDefaultQwertyKeyLabel } from '../util/get-default-key-label.js';

const defaultUserConfiguration = new UserConfiguration().fromJsonObject(structuredClone(UHK_80_USER_CONFIG));
const keyLabel = (moduleId: number, keyId: number) => getDefaultQwertyKeyLabel({
    defaultUserConfiguration, moduleId, keyId,
    mapper: { scanCodeToText: code => US_BASIC_SCANCODE_TEXTS[code] || [String(code)] },
});
const baseState = { keyLabel, statusText: '' };
const emptyState = { ...baseState, config: new UserConfiguration() };
const call = { name: 'get_device_info', arguments: {} };

test('get_device_info serializes the current device info', () => {
    const info = {
        connected: true,
        model: 'UHK 80',
        firmwareVersion: '18.0.5',
        halves: { left: true, right: true, merged: false },
    };
    const reply = handleMcpTool({ ...emptyState, info }, call);
    assert.deepEqual(JSON.parse(reply.content[0].text), info);
    assert.notEqual(reply.isError, true);
});

test('get_device_info asks the caller to retry while Agent is still loading', () => {
    const reply = handleMcpTool(emptyState, call);
    assert.equal(reply.isError, true);
    assert.match(reply.content[0].text, /still loading/);
});

test('unknown tools return a clear error', () => {
    const reply = handleMcpTool(emptyState, { name: 'save_to_keyboard', arguments: {} });
    assert.equal(reply.isError, true);
    assert.match(reply.content[0].text, /Unknown tool/);
});

test('get_macro_errors returns firmware diagnostics and the exact cached status text', () => {
    const statusText = [
        'before: 12',
        'Error at Test macro 2/17/9: Unrecognized argument: 1/2/3:',
        '> 17 | tapKey 1/2/3:',
        '>    |         ^',
        'after:  34',
        'Warning at Old name 1/5/2: Deprecated & still supported',
        '> Position not available here.',
        'Error at Truncated report 1/2/3:',
        '',
    ].join('\n');
    const state = { ...emptyState, statusText };
    const reply = handleMcpTool(state, { name: 'get_macro_errors', arguments: {} });
    assert.equal(reply.isError, false);
    assert.deepEqual(JSON.parse(reply.content[0].text), { statusText, errors: [
        { macro: 'Test macro', action: 2, line: 17, column: 9, message: 'Unrecognized argument: 1/2/3:' },
        { macro: 'Old name', action: 1, line: 5, column: 2, message: 'Deprecated & still supported' },
        { macro: 'Truncated report', action: 1, line: 2, column: 3, message: '' },
    ] });
});

test('get_macro_errors tells the user to press the key when Agent has no cached errors', () => {
    for (const statusText of ['', 'value: 42']) {
        const reply = handleMcpTool({ ...emptyState, statusText }, { name: 'get_macro_errors', arguments: {} });
        assert.equal(reply.isError, false);
        const result = JSON.parse(reply.content[0].text) as { errors: unknown[]; statusText: string; summary: string };
        assert.deepEqual(result.errors, []);
        assert.equal(result.statusText, statusText);
        assert.match(result.summary, /macro loaded/);
        assert.match(result.summary, /press the assigned key to verify that it works/);
    }
});

test('list_keymaps reads a renamed keymap and its layers from the current configuration', () => {
    const config = new UserConfiguration().fromJsonObject(structuredClone(UHK_80_USER_CONFIG));
    config.keymaps[0].name = 'Unsaved layout';
    const reply = handleMcpTool({ ...baseState, config }, { name: 'list_keymaps', arguments: {} });
    const [first] = JSON.parse(reply.content[0].text);
    assert.equal(first.name, 'Unsaved layout');
    assert.ok(first.layers.includes('base'));
});

test('get_layer returns physical labels and the serialized actions of the requested layer', () => {
    const config = new UserConfiguration().fromJsonObject(structuredClone(UHK_80_USER_CONFIG));
    const keymap = config.keymaps[0];
    const reply = handleMcpTool({ ...baseState, config }, {
        name: 'get_layer', arguments: { keymap: keymap.name, layer: 'base' },
    });
    const keys: Array<{ moduleId: number; keyId: number; label: string; action: unknown }> = JSON.parse(reply.content[0].text).keys;
    const layers: Array<{ id: string; modules: Array<{ id: number; keyActions: unknown[] }> }> =
        config.toJsonObject().keymaps[0].layers;
    const layer = layers.find(layer => layer.id === 'base');
    assert.equal(keys.find(key => key.moduleId === 0 && key.keyId === 27).label, 'RShift');
    assert.equal(keys.find(key => key.moduleId === 0 && key.keyId === 29).label, 'Fn');
    assert.ok(keys.some(key => key.label === 'J'));
    assert.deepEqual(keys.map(({ moduleId, keyId, action }) => ({ moduleId, keyId, action })), layer.modules.flatMap(module => module.keyActions.map((action, keyId) => ({
        moduleId: module.id, keyId, action,
    }))));
});

function macroFixture() {
    const config = new UserConfiguration().fromJsonObject(structuredClone(UHK_80_USER_CONFIG));
    const text = '🧪abc';
    const command = 'write visible';
    config.macros = [Object.assign(new Macro(), { name: 'Mixed', macroActions: [
        Object.assign(new TextMacroAction(), { text }),
        Object.assign(new CommandMacroAction(), { command }),
    ] })];
    return { config, text, command };
}

test('get_macro returns text and smart-macro commands as they are', () => {
    const { config, text, command } = macroFixture();
    const reply = handleMcpTool({ ...baseState, config }, { name: 'get_macro', arguments: { name: 'Mixed' } });
    const actions = JSON.parse(reply.content[0].text).macroActions;
    assert.equal(actions[0].text, text);
    assert.equal(actions[1].command, command);
});

test('list_macros only lists names and action types', () => {
    const { config } = macroFixture();
    const reply = handleMcpTool({ ...baseState, config }, { name: 'list_macros', arguments: {} });
    assert.deepEqual(JSON.parse(reply.content[0].text), [{ name: 'Mixed', actionTypes: ['text', 'command'] }]);
});

test('unknown names identify the failed lookup without echoing input', () => {
    const { config, text } = macroFixture();
    for (const [call, message] of [
        [{ name: 'get_macro', arguments: { name: text } }, /Unknown macro/],
        [{ name: 'get_layer', arguments: { keymap: text, layer: 'base' } }, /Unknown keymap/],
        [{ name: 'get_layer', arguments: { keymap: config.keymaps[0].name, layer: text } }, /Unknown layer/],
    ] as const) {
        const reply = handleMcpTool({ ...baseState, config }, call);
        assert.equal(reply.isError, true);
        assert.match(reply.content[0].text, message);
        assert.equal(reply.content[0].text.includes(text), false);
    }
});

test('get_layer resolves the listed abbreviation when keymap names coincide', () => {
    const config = new UserConfiguration().fromJsonObject(structuredClone(UHK_80_USER_CONFIG));
    const [first, second] = config.keymaps;
    second.name = first.name;
    first.layers = [];
    const read = (keymap: string) => handleMcpTool({ ...baseState, config }, {
        name: 'get_layer', arguments: { keymap, layer: 'base' },
    });
    assert.match(read(first.name).content[0].text, /ambiguous/i);
    assert.ok(!read(second.abbreviation).isError);
});

test('a one-character text action leaves names, labels and errors intact', () => {
    const { config } = macroFixture();
    const macro = config.macros[0];
    macro.name = 'Email';
    (macro.macroActions[0] as TextMacroAction).text = 'a';
    config.keymaps[0].name = 'Work layout';
    const state = { ...baseState, config, keyLabel: () => 'Space' };

    const macros = handleMcpTool(state, { name: 'list_macros', arguments: {} });
    const [listedMacro] = JSON.parse(macros.content[0].text);
    assert.equal(listedMacro.name, 'Email');
    const keymaps = handleMcpTool(state, { name: 'list_keymaps', arguments: {} });
    const [listedKeymap] = JSON.parse(keymaps.content[0].text);
    assert.equal(listedKeymap.name, 'Work layout');

    const layer = handleMcpTool(state, {
        name: 'get_layer', arguments: { keymap: listedKeymap.name, layer: 'base' },
    });
    assert.equal(JSON.parse(layer.content[0].text).keys[0].label, 'Space');
    const details = handleMcpTool(state, { name: 'get_macro', arguments: { name: listedMacro.name } });
    assert.equal(JSON.parse(details.content[0].text).macroActions[0].text, 'a');

    const error = handleMcpTool(state, { name: 'get_macro', arguments: { name: 'missing' } });
    assert.equal(error.isError, true);
    assert.equal(error.content[0].text, 'Unknown macro. Use list_macros to see available names.');
});

test('unexpected serialization errors return a generic message', () => {
    const { config, text } = macroFixture();
    config.macros[0].toJsonObject = () => { throw new Error(text); };
    const reply = handleMcpTool({ ...baseState, config }, { name: 'get_macro', arguments: { name: 'Mixed' } });
    assert.equal(reply.isError, true);
    assert.equal(reply.content[0].text, 'Could not read the user configuration.');
});

test('short text actions preserve serializer vocabulary and full smart commands', () => {
    const { config, command } = macroFixture();
    (config.macros[0].macroActions[0] as TextMacroAction).text = 'e';
    const reply = handleMcpTool({ ...baseState, config }, { name: 'get_macro', arguments: { name: 'Mixed' } });
    const [typed, smart] = JSON.parse(reply.content[0].text).macroActions;
    assert.equal(typed.macroActionType, 'text');
    assert.equal(typed.text, 'e');
    assert.equal(smart.command, command);
    const list = handleMcpTool({ ...baseState, config }, { name: 'list_macros', arguments: {} });
    assert.deepEqual(JSON.parse(list.content[0].text)[0].actionTypes, ['text', 'command']);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function unsavedFixture(edit: (json: any) => void = () => {}, setup: (json: any) => void = () => {}) {
    const json = structuredClone(UHK_80_USER_CONFIG);
    setup(json);
    const baseline = new UserConfiguration().fromJsonObject(json).toJsonObject();
    const edited = structuredClone(baseline);
    edit(edited);
    const config = new UserConfiguration().fromJsonObject(edited);
    const read = (state: Partial<Parameters<typeof handleMcpTool>[0]> = {}) => {
        const reply = handleMcpTool({ ...baseState, config, baseline, ...state }, { name: 'get_unsaved_changes', arguments: {} });
        return { reply, body: reply.isError ? reply.content[0].text : JSON.parse(reply.content[0].text) };
    };
    return { baseline, config, read };
}

test('get_unsaved_changes says there are none when Agent matches the keyboard', () => {
    const { read } = unsavedFixture();
    const { reply, body } = read();
    assert.ok(!reply.isError);
    assert.deepEqual(body.changes, []);
    assert.match((body as { summary: string }).summary, /no unsaved changes/i);
});

test('get_unsaved_changes reports that the keyboard configuration is unknown without a baseline', () => {
    const { read } = unsavedFixture();
    const { reply } = read({ baseline: undefined });
    assert.equal(reply.isError, true);
    assert.match(reply.content[0].text, /does not know the keyboard's configuration/);
});

test('get_unsaved_changes lists an edited key with its label and both actions', () => {
    const none = { keyActionType: 'none' };
    let abbreviation: string;
    let before: unknown;
    const { read } = unsavedFixture(json => {
        abbreviation = json.keymaps[0].abbreviation;
        const keyActions = json.keymaps[0].layers.find(layer => layer.id === 'base').modules.find(module => module.id === 0).keyActions;
        before = keyActions[27];
        keyActions[27] = none;
    });
    const { body } = read();
    assert.deepEqual(body.changes, [{
        id: `key:${abbreviation}/base/0/27`,
        type: 'keyAction',
        keymap: abbreviation,
        layer: 'base',
        moduleId: 0,
        keyId: 27,
        label: 'RShift',
        before,
        after: none,
    }]);
    assert.match((body as { summary: string }).summary, /^1 unsaved change\. A save would send all of them\./);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const baseKeys = (json: any) => json.keymaps[0].layers.find(layer => layer.id === 'base').modules.find(module => module.id === 0).keyActions;
const newMacro = { isLooped: false, isPrivate: true, name: 'AAA first', macroActions: [{ macroActionType: 'delay', delay: 50 }] };

test('get_unsaved_changes lists an added macro without reporting keys whose macro index shifted', () => {
    const { read } = unsavedFixture(json => {
        json.macros.unshift(newMacro);
        baseKeys(json)[27] = { keyActionType: 'playMacro', macroIndex: 3, macroArguments: [] };
    }, json => {
        baseKeys(json)[27] = { keyActionType: 'playMacro', macroIndex: 2, macroArguments: [] };
    });
    const { body } = read();
    assert.deepEqual(body.changes, [{
        id: 'macro:AAA first', type: 'macro', name: 'AAA first', change: 'added', before: null, after: newMacro,
    }]);
});

test('get_unsaved_changes reports a key that now plays a different macro by name', () => {
    const { read } = unsavedFixture(json => {
        baseKeys(json)[27] = { keyActionType: 'playMacro', macroIndex: 1, macroArguments: [] };
    }, json => {
        baseKeys(json)[27] = { keyActionType: 'playMacro', macroIndex: 2, macroArguments: [] };
    });
    const [entry] = read().body.changes;
    assert.equal(entry.before.macroName, "Type Silent Bob's address");
    assert.equal(entry.after.macroName, 'God mode in Doom');
    assert.equal('macroIndex' in entry.after, false);
});

test('get_unsaved_changes lists changed and removed macros with both versions', () => {
    let changedBefore: unknown;
    let removedBefore: unknown;
    let changedAfter: unknown;
    const { read } = unsavedFixture(json => {
        changedBefore = structuredClone(json.macros[0]);
        json.macros[0].macroActions.push({ macroActionType: 'delay', delay: 10 });
        changedAfter = json.macros[0];
        removedBefore = json.macros.pop();
    });
    const changes = read({}, true).body.changes;
    assert.deepEqual(changes, [
        { id: 'macro:Go to UHK site in browser', type: 'macro', name: 'Go to UHK site in browser', change: 'changed', before: changedBefore, after: changedAfter },
        { id: "macro:Type Silent Bob's address", type: 'macro', name: "Type Silent Bob's address", change: 'removed', before: removedBefore, after: null },
    ]);
});

test('get_unsaved_changes lists keymap details and settings as other changes, ignoring save metadata', () => {
    let abbreviation: string;
    let speed: number;
    let name: string;
    const { read } = unsavedFixture(json => {
        abbreviation = json.keymaps[0].abbreviation;
        name = json.keymaps[0].name;
        json.keymaps[0].name = 'Renamed';
        speed = json.mouseMoveInitialSpeed;
        json.mouseMoveInitialSpeed = speed + 1;
        json.lastSaveAgentTag = 'elsewhere/v0';
        json.userConfigPatchVersion += 1;
    });
    const changes = read().body.changes;
    assert.deepEqual(changes.map(({ id, type }) => ({ id, type })), [
        { id: `other:keymaps.${abbreviation}`, type: 'other' },
        { id: 'other:mouseMoveInitialSpeed', type: 'other' },
    ]);
    assert.equal(changes[0].path, `keymaps.${abbreviation}`);
    assert.equal(changes[0].before.name, name);
    assert.equal(changes[0].after.name, 'Renamed');
    assert.equal('layers' in changes[0].after, false);
    assert.deepEqual([changes[1].before, changes[1].after], [speed, speed + 1]);
});

test('get_unsaved_changes lists host connection names and types and never their addresses', () => {
    const { read } = unsavedFixture(json => {
        json.hostConnections[1] = { type: 'BLE', address: '11:22:33:44:55:66', switchover: true, name: 'Tablet' };
    }, json => {
        json.hostConnections[1] = { type: 'BLE', address: 'a1:b2:c3:d4:e5:f6', switchover: false, name: 'Phone' };
    });
    const { reply, body } = read();
    const [entry] = body.changes;
    assert.equal(entry.path, 'hostConnections');
    assert.deepEqual(entry.before[1], { name: 'Phone', type: 'BLE' });
    assert.deepEqual(entry.after[1], { name: 'Tablet', type: 'BLE' });
    assert.equal(entry.after.length, UHK_80_USER_CONFIG.hostConnections.length);
    const text = reply.content[0].text;
    assert.equal(text.includes('a1:b2:c3:d4:e5:f6'), false);
    assert.equal(text.includes('11:22:33:44:55:66'), false);
    assert.equal(/address|switchover/i.test(text), false);
});

test('get_unsaved_changes reports a duplicated keymap as one added entry without its keys', () => {
    const { read } = unsavedFixture(json => {
        json.keymaps.push({ ...structuredClone(json.keymaps[0]), abbreviation: 'NEW', name: 'New', isDefault: false });
    });
    assert.deepEqual(read().body.changes, [
        { id: 'keymap:NEW', type: 'keymap', change: 'added', abbreviation: 'NEW', name: 'New' },
    ]);
});

test('get_unsaved_changes reports a deleted keymap as one removed entry without its keys', () => {
    let abbreviation: string;
    let name: string;
    const { read } = unsavedFixture(json => {
        // Deleting a keymap in Agent also rewrites keys that switch to it, so pick one no key switches to.
        const targets = new Set<string>();
        for (const keymap of json.keymaps) for (const layer of keymap.layers) for (const module of layer.modules) for (const action of module.keyActions) {
            if (action?.keyActionType === 'switchKeymap') {
                targets.add(String(action.keymapAbbreviation));
            }
        }
        const index = json.keymaps.findIndex(keymap => !keymap.isDefault && !targets.has(String(keymap.abbreviation)));
        ({ abbreviation, name } = json.keymaps[index]);
        json.keymaps.splice(index, 1);
    });
    assert.deepEqual(read().body.changes, [
        { id: `keymap:${abbreviation}`, type: 'keymap', change: 'removed', abbreviation, name },
    ]);
});

test('get_unsaved_changes names no macro for a key whose macro index is out of range', () => {
    const { baseline, read } = unsavedFixture(json => {
        baseKeys(json)[27] = { keyActionType: 'none' };
    });
    baseKeys(baseline)[27] = { keyActionType: 'playMacro', macroIndex: 99, macroArguments: [] };
    const [entry] = read().body.changes;
    assert.equal(entry.before.macroName, null);
});

const connected: McpDeviceInfo = { connected: true, model: 'UHK 80', firmwareVersion: '18.0.5', halves: { left: true, right: true, merged: true } };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function writeFixture(edit: (json: any) => void = () => {}) {
    const json = structuredClone(UHK_80_USER_CONFIG);
    edit(json);
    const config = new UserConfiguration().fromJsonObject(json);
    const baseline = config.toJsonObject();
    const abbreviation: string = config.keymaps[0].abbreviation;
    const setKey = (action: unknown, args: Record<string, unknown> = {}, state: Partial<Parameters<typeof handleMcpTool>[0]> = {}) => {
        const before = JSON.stringify(config.toJsonObject());
        const result = handleMcpTool({ ...baseState, config, baseline, info: connected, ...state }, {
            name: 'set_key_action', arguments: { keymap: abbreviation, layer: 'base', moduleId: 0, keyId: 27, action, ...args },
        });
        assert.equal(JSON.stringify(config.toJsonObject()), before, 'the input configuration is not mutated');
        return { result, body: result.isError ? result.content[0].text : JSON.parse(result.content[0].text) };
    };
    return { config, baseline, abbreviation, setKey };
}

const keystrokeA = { keyActionType: 'keystroke', type: 'basic', scancode: 4 };

test('set_key_action returns the resulting action and a next configuration with only that key changed', () => {
    const { abbreviation, baseline, setKey } = writeFixture();
    const { result, body } = setKey(keystrokeA);
    assert.ok(!result.isError);
    assert.equal(body.keymap, abbreviation);
    assert.equal(body.layer, 'base');
    assert.equal(body.moduleId, 0);
    assert.equal(body.keyId, 27);
    assert.equal(body.label, 'RShift');
    assert.equal(body.action.keyActionType, 'keystroke');
    assert.equal(body.action.scancode, 4);
    assert.deepEqual(body.errors, []);
    assert.match(body.summary as string, /checks prove the configuration loads, not that it works/i);
    assert.match(body.summary as string, /save to keyboard/i);
    assert.match(body.summary as string, /press the key/i);
    assert.ok(result.next);
    const changes = handleMcpTool({ ...baseState, baseline, config: result.next.config }, { name: 'get_unsaved_changes', arguments: {} });
    const entries = JSON.parse(changes.content[0].text).changes;
    assert.deepEqual(entries.map(entry => entry.id), [`key:${abbreviation}/base/0/27`]);
    assert.equal(entries[0].after.scancode, 4);
    assert.equal(JSON.stringify(result.next).includes('content'), false, 'the next state is kept apart from the reply');
});

test('set_key_action with none clears the key', () => {
    const { setKey } = writeFixture();
    for (const action of ['none', { keyActionType: 'none' }]) {
        const { result, body } = setKey(action);
        assert.ok(!result.isError);
        assert.equal(body.action.keyActionType, 'none');
        assert.equal(result.next.config.keymaps[0].layers[0].modules.find(module => module.id === 0).keyActions[27].constructor.name, 'NoneAction');
    }
});

test('set_key_action refuses a write that fails a structural check and leaves the configuration unchanged', () => {
    const { setKey, abbreviation } = writeFixture();
    for (const [action, args, message] of [
        [keystrokeA, { keymap: 'missing' }, /Unknown keymap/],
        [keystrokeA, { layer: 'missing' }, /Unknown layer/],
        [keystrokeA, { moduleId: 99 }, /Unknown module/],
        [keystrokeA, { keyId: 999 }, /Unknown key/],
        [keystrokeA, { keyId: -1 }, /Unknown key/],
        [keystrokeA, { keyId: 1.5 }, /Unknown key/],
        [keystrokeA, { keyId: '27' }, /Unknown key/],
        [null, {}, /serializer JSON shape/],
        [[keystrokeA], {}, /serializer JSON shape/],
        [{ keyActionType: 'playMacro', macroIndex: '0', macroArguments: [] }, {}, /Unknown macro/],
        [{ keyActionType: 'playMacro', macroIndex: 0.5, macroArguments: [] }, {}, /Unknown macro/],
        [{ keyActionType: 'playMacro', macroIndex: 99, macroArguments: [] }, {}, /Unknown macro/],
        [{ keyActionType: 'switchKeymap', keymapAbbreviation: 'NOPE' }, {}, /Unknown keymap abbreviation/],
        [{ keyActionType: 'teleport' }, {}, /not a valid key action/],
        [{ keyActionType: 'keystroke', type: 'basic', scancode: 0 }, {}, /does nothing/],
        ['clear', {}, /serializer JSON shape/],
        [{ keyActionType: 'switchLayer', layer: 'nowhere', switchLayerMode: 'toggle' }, {}, /did not recognize the value of layer/],
        [{ keyActionType: 'mouse', mouseAction: 'fly' }, {}, /did not recognize the value of mouseAction/],
    ] as const) {
        const { result } = setKey(action, args);
        assert.equal(result.isError, true, `${JSON.stringify(action)} ${JSON.stringify(args)}`);
        assert.match(result.content[0].text, message);
        assert.equal(result.next, undefined);
    }
    assert.ok(abbreviation);
});

test('set_key_action is refused while Agent loads the configuration, which would replace the change', () => {
    const { setKey } = writeFixture();
    const { result } = setKey(keystrokeA, {}, { configurationLoading: true });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /loading the configuration/);
    assert.equal(result.next, undefined);
});

test('set_key_action reports a clear error when no keyboard is connected', () => {
    const { setKey } = writeFixture();
    const disconnected = { ...connected, connected: false, model: null, firmwareVersion: null };
    const { result } = setKey(keystrokeA, {}, { info: disconnected });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /No keyboard is connected/);
    assert.equal(result.next, undefined);
    assert.match(setKey(keystrokeA, {}, { info: undefined }).result.content[0].text, /still loading/);
});

test('set_key_action accepts every action of the default configuration as get_layer returns it', () => {
    const { config, abbreviation, setKey } = writeFixture();
    for (const layer of ['base', 'fn', 'mod', 'mouse']) {
        const read = handleMcpTool({ ...baseState, config }, { name: 'get_layer', arguments: { keymap: abbreviation, layer } });
        for (const { moduleId, keyId, action } of JSON.parse(read.content[0].text).keys) {
            const { result, body } = setKey(action, { layer, moduleId, keyId });
            assert.ok(!result.isError, `${layer}/${moduleId}/${keyId}: ${JSON.stringify(body)}`);
            assert.deepEqual(body.action, action);
        }
    }
});

test('set_key_action refuses a layer switch or secondary role to a layer the keymap does not have', () => {
    const { setKey } = writeFixture(json => {
        json.keymaps[0].layers = json.keymaps[0].layers.filter(layer => layer.id !== 'fn4');
    });
    for (const action of [
        { keyActionType: 'switchLayer', layer: 'fn4', switchLayerMode: 'hold' },
        { keyActionType: 'keystroke', type: 'basic', scancode: 4, secondaryRoleAction: 'fn4' },
    ]) {
        const { result } = setKey(action);
        assert.equal(result.isError, true, JSON.stringify(action));
        assert.match(result.content[0].text, /keymap has no fn4 layer/);
    }
});

test('set_key_action keeps a key label and accepts a macro key with arguments', () => {
    const { setKey } = writeFixture();
    const labeled = setKey({ ...keystrokeA, label: 'Mail' });
    assert.ok(!labeled.result.isError);
    assert.equal(labeled.body.action.label, 'Mail');
    const macro = { keyActionType: 'playMacro', macroIndex: 0, macroArguments: [] };
    const played = setKey(macro);
    assert.ok(!played.result.isError, JSON.stringify(played.body));
    assert.equal(played.body.action.macroIndex, 0);
});

test('an unexpected failure during a write says nothing was changed', () => {
    const { setKey } = writeFixture();
    const { result } = setKey(keystrokeA, {}, { keyLabel: () => { throw new Error('boom'); } });
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, 'Could not change the user configuration. Nothing was changed.');
    assert.equal(result.next, undefined);
});

interface MacroWriteReply {
    name?: string;
    macro: MacroJson | null;
    errors: unknown[];
    summary: string;
}

function callMacroTool(state: Parameters<typeof handleMcpTool>[0], name: string, args: Record<string, unknown>) {
    const before = state.config.toJsonObject();
    const result = handleMcpTool(state, { name, arguments: args });
    assert.deepEqual(state.config.toJsonObject(), before, 'the input configuration is not mutated');
    const body = result.isError ? undefined : JSON.parse(result.content[0].text) as MacroWriteReply;
    return { result, body };
}

function assertMacroWriteReply(body: MacroWriteReply) {
    assert.deepEqual(body.errors, []);
    assert.match(body.summary, /checks prove the configuration loads, not that it works/i);
    assert.match(body.summary, /save to keyboard/i);
    assert.match(body.summary, /press the key/i);
}

const firmware = { firmwareGitRepo: 'UltimateHackingKeyboard/firmware', firmwareGitTag: 'v18.0.3' };
const referenceManual = readFileSync(new URL('./fixtures/firmware-v18.0.3/reference-manual.md', import.meta.url), 'utf8');

test('macro writes refuse a command missing from the connected firmware manual before changing the configuration', () => {
    const { config, baseline } = writeFixture();
    const state = { ...baseState, config, baseline, info: connected, firmware, commandManual: {
        ...firmware, commands: readFirmwareCommands(referenceManual),
    } };
    for (const [tool, name, command] of [
        ['create_macro', 'New macro', 'noSuchCommand 1'],
        ['update_macro', config.macros[0].name, '// Comment\nretry: ifShift noSuchCommand 1'],
        ['update_macro', config.macros[0].name, 'if ($battery.chargeLimit == 1) noSuchCommand'],
        ['update_macro', config.macros[0].name, 'if $active noSuchCommand'],
        ['update_macro', config.macros[0].name, 'while true noSuchCommand'],
        ['update_macro', config.macros[0].name, 'ifLayer fn final noSuchCommand'],
        ['update_macro', config.macros[0].name, "ifShortcut ' noSuchCommand // ' is a key ID here"],
        ['update_macro', config.macros[0].name, 'final nested: noSuchCommand'],
    ]) {
        const { result } = callMacroTool(state, tool, {
            name, macroActions: [{ macroActionType: 'command', command }],
        });
        assert.equal(result.isError, true, command);
        assert.match(result.content[0].text, /noSuchCommand.*not in the reference manual.*connected firmware.*v18\.0\.3/);
        assert.equal(result.next, undefined);
    }

    const command = [
        'start: ifShift {',
        '  //note: noSuchCommand',
        '  ifShift // noSuchCommand',
        '  notify "noSuchCommand // literal" // noSuchCommand',
        '  ifShortcut a leftShift goTo start',
        '  ifPrimary advancedStrategy ignoreTriggersFromSameHalf notify "Ready"',
        '  final nested: notify "Ready"',
        '  ifLayer misspelledLayer', // Firmware checks the layer argument.
        '  set invalidSetting invalidValue',
        '  final &macroArg.1',
        '}',
        'else {',
        '  tapKey invalidScancode',
        '}',
    ].join('\n');
    const { result, body } = callMacroTool(state, 'create_macro', {
        name: 'New macro', macroActions: [{ macroActionType: 'command', command }],
    });
    assert.equal(result.isError, false, result.content[0].text);
    assert.doesNotMatch(body.summary, /skipped/i);
    assert.ok(result.next);
});

test('macro writes disclose a skipped command check when the renderer has no usable matching manual', () => {
    const { config, baseline } = writeFixture();
    const changedManual = referenceManual.replace(/COMMAND = /g, 'INSTRUCTION = ');
    const commands = readFirmwareCommands(referenceManual);
    for (const commandManual of [
        undefined,
        { ...firmware, commands: readFirmwareCommands(changedManual) },
        { ...firmware, firmwareGitTag: 'v18.0.2', commands },
        { ...firmware, firmwareGitRepo: 'another/firmware', commands },
    ]) {
        const state = { ...baseState, config, baseline, info: connected, firmware, commandManual };
        for (const [tool, name] of [['create_macro', 'New macro'], ['update_macro', config.macros[0].name]]) {
            const { result, body } = callMacroTool(state, tool, {
                name, macroActions: [{ macroActionType: 'command', command: 'noSuchCommand' }],
            });
            assert.equal(result.isError, false, result.content[0].text);
            assert.match(body.summary, /command name check skipped.*reference manual.*connected firmware/i);
            assert.ok(result.next);
        }
    }
});

test('macro writes without smart-macro source need no reference manual', () => {
    const { config, baseline } = writeFixture(json => {
        json.macros[0].macroActions = [{ macroActionType: 'command', command: 'legacyCommand' }];
    });
    const state = { ...baseState, config, baseline, info: connected, firmware,
        get commandManual(): never { assert.fail('No supplied smart-macro command to check'); },
    };
    for (const [tool, args] of [
        ['create_macro', { name: 'New macro', macroActions: [{ macroActionType: 'text', text: 'fixture' }] }],
        ['update_macro', { name: config.macros[0].name, isPrivate: true }],
    ] as const) {
        const { result, body } = callMacroTool(state, tool, args);
        assert.equal(result.isError, false, result.content[0].text);
        assert.doesNotMatch(body.summary, /skipped/i);
        assert.ok(result.next);
    }
});

test('create_macro adds a proposed change and preserves existing macro key assignments', () => {
    const { config, baseline, abbreviation } = writeFixture(json => {
        baseKeys(json)[27] = { keyActionType: 'playMacro', macroIndex: 0, macroArguments: [] };
    });
    const state = { ...baseState, config, baseline, info: connected };
    const { result, body } = callMacroTool(state, 'create_macro', newMacro);
    assert.equal(result.isError, false, result.content[0].text);
    assert.ok(result.next);
    assert.deepEqual(body.macro, newMacro);
    assertMacroWriteReply(body);
    const changes = handleMcpTool({ ...state, ...result.next }, { name: 'get_unsaved_changes', arguments: {} });
    assert.deepEqual(JSON.parse(changes.content[0].text).changes.map(({ id }) => id), ['macro:AAA first']);

    const layer = handleMcpTool({ ...state, ...result.next }, {
        name: 'get_layer', arguments: { keymap: abbreviation, layer: 'base' },
    });
    const { action } = JSON.parse(layer.content[0].text).keys.find(key => key.moduleId === 0 && key.keyId === 27);
    assert.equal(result.next.config.macros[action.macroIndex].name, config.macros[0].name);
});

test('update_macro replaces text in an assigned macro and preserves its other fields and assignments', () => {
    const original = 'fixture-text-before';
    const replacement = 'fixture-text-after 🔑';
    const { config, baseline } = writeFixture(json => {
        json.macros[0].isPrivate = true;
        json.macros[0].macroActions = [{ macroActionType: 'text', text: original }];
        baseKeys(json)[27] = { keyActionType: 'playMacro', macroIndex: 0, macroArguments: [] };
    });
    const state = { ...baseState, config, baseline, info: connected };
    const { name } = config.macros[0];
    const { result, body } = callMacroTool(state, 'update_macro', {
        name, macroActions: [{ macroActionType: 'text', text: replacement }],
    });
    assert.equal(result.isError, false, result.content[0].text);
    assert.ok(result.next);
    assert.equal(body.macro.name, name);
    assert.equal(body.macro.isPrivate, true);
    assert.deepEqual(body.macro.macroActions, [{ macroActionType: 'text', text: replacement }]);
    assertMacroWriteReply(body);
    const changes = handleMcpTool({ ...state, ...result.next }, { name: 'get_unsaved_changes', arguments: {} });
    assert.deepEqual(JSON.parse(changes.content[0].text).changes.map(({ id }) => id), [`macro:${name}`]);
});

test('update_macro changes only the supplied flag on a macro loaded from an older export', () => {
    const { config, baseline } = writeFixture(json => {
        delete json.macros[0].isPrivate;
        json.macros[0].macroActions = [{ macroActionType: 'delay', delay: 18 }];
    });
    const [macro] = config.macros;
    const state = { ...baseState, config, baseline, info: connected };
    const { result, body } = callMacroTool(state, 'update_macro', { name: macro.name, isLooped: false });
    assert.equal(result.isError, false, result.content[0].text);
    assert.equal(body.macro.isLooped, false);
    assert.equal(result.next.config.getMacro(macro.id).isPrivate, undefined);
    assert.deepEqual(body.macro.macroActions, [{ macroActionType: 'delay', delay: 18 }]);
});

test('a refusal that names nothing to fix leaves out the press-the-key advice', () => {
    const { config, baseline } = writeFixture();
    const state = { ...baseState, config, baseline, info: connected };
    const { result } = callMacroTool(state, 'delete_macro', { name: 'missing' });
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, 'Unknown macro. Use list_macros to see available names.');
});

test('rename_macro keeps key assignments and reports the renamed macro and its changed diff entries', () => {
    const { config, baseline, abbreviation } = writeFixture(json => {
        json.macros[0].macroActions = [{ macroActionType: 'delay', delay: 100 }];
        baseKeys(json)[27] = { keyActionType: 'playMacro', macroIndex: 0, macroArguments: [] };
    });
    const state = { ...baseState, config, baseline, info: connected };
    const { name } = config.macros[0];
    const newName = 'Renamed macro';
    const { result, body } = callMacroTool(state, 'rename_macro', { name, newName });
    assert.equal(result.isError, false, result.content[0].text);
    assert.ok(result.next);
    assert.deepEqual(body.macro, { ...config.macros[0].toJsonObject(), name: newName });
    assertMacroWriteReply(body);
    const changes = handleMcpTool({ ...state, ...result.next }, { name: 'get_unsaved_changes', arguments: {} });
    const [key, removed, added] = JSON.parse(changes.content[0].text).changes;
    assert.equal(key.id, `key:${abbreviation}/base/0/27`);
    assert.equal(key.after.macroName, newName);
    assert.equal(removed.id, `macro:${name}`);
    assert.equal(added.id, `macro:${newName}`);
});

test('delete_macro lists every assigned key and removes the macro only after its assignments are cleared', () => {
    const { config, baseline, abbreviation, setKey } = writeFixture(json => {
        const assignment = { keyActionType: 'playMacro', macroIndex: 0, macroArguments: [] };
        baseKeys(json)[27] = assignment;
        baseKeys(json)[28] = assignment;
    });
    const state = { ...baseState, config, baseline, info: connected };
    const { name } = config.macros[0];
    const refused = callMacroTool(state, 'delete_macro', { name });
    assert.equal(refused.result.isError, true);
    assert.equal(refused.result.next, undefined);
    const { message, keys } = JSON.parse(refused.result.content[0].text) as { message: string; keys: unknown[] };
    assert.match(message, /assigned to/);
    assert.match(message, /a corrected change passes agent's checks.*save to keyboard.*press the key/i);
    assert.deepEqual(keys, [27, 28].map(keyId => ({
        keymap: abbreviation, layer: 'base', moduleId: 0, keyId, label: keyLabel(0, keyId),
    })));

    const first = setKey('none').result.next;
    const second = setKey('none', { keyId: 28 }, first).result.next;
    const deleted = callMacroTool({ ...state, ...second }, 'delete_macro', { name });
    assert.equal(deleted.result.isError, false, deleted.result.content[0].text);
    assert.deepEqual({ name: deleted.body.name, macro: deleted.body.macro }, { name, macro: null });
    assertMacroWriteReply(deleted.body);
    assert.ok(deleted.result.next);
    const after = handleMcpTool({ ...state, ...deleted.result.next }, { name: 'get_macro', arguments: { name } });
    assert.equal(after.isError, true);
});

test('invalid macro writes leave the current configuration unchanged', () => {
    const { config, baseline } = writeFixture();
    const [existing, duplicate] = config.macros;
    const state = { ...baseState, config, baseline, info: connected };
    for (const [name, args, message] of [
        ['create_macro', { ...newMacro, name: '  ' }, /non-empty macro name/i],
        ['create_macro', { ...newMacro, name: 42 }, /non-empty macro name/i],
        ['create_macro', { ...newMacro, name: existing.name }, /already exists/i],
        ['create_macro', { name: newMacro.name, macroActions: null }, /array of macro actions/],
        ['create_macro', { ...newMacro, isLooped: 'false' }, /must be booleans/],
        ['rename_macro', { name: existing.name, newName: duplicate.name }, /already exists/i],
        ['rename_macro', { name: 'missing', newName: newMacro.name }, /unknown macro/i],
        ['delete_macro', { name: 'missing' }, /unknown macro/i],
        ['update_macro', { name: existing.name }, /provide macroActions/i],
        ['update_macro', { name: existing.name, isPrivate: 1 }, /must be booleans/],
        ['update_macro', { name: existing.name, macroActions: [{ macroActionType: 'delay', delay: 2.5 }] }, /invalid macro action/i],
        ['update_macro', { name: existing.name, macroActions: [{ macroActionType: 'delay' }] }, /invalid macro action/i],
        ['update_macro', { name: existing.name, macroActions: [{ macroActionType: 'key', action: 'unknown' }] }, /invalid macro action/i],
        ['update_macro', { name: existing.name, macroActions: [null] }, /invalid macro action at position 1/i],
        ['update_macro', { name: existing.name, macroActions: [{ macroActionType: 'text', text: 12 }] }, /invalid macro action/i],
        ['update_macro', { name: existing.name, macroActions: [{ macroActionType: 'delay', delay: 2, ignored: true }] }, /invalid macro action/i],
        ['update_macro', { name: existing.name, macroActions: [{ macroActionType: 'text', text: 'x'.repeat(65536) }] }, /would not serialize/i],
    ] as const) {
        const { result } = callMacroTool(state, name, args);
        assert.equal(result.isError, true, name);
        assert.match(result.content[0].text, message);
        assert.equal(result.next, undefined);
    }
});

test('rename_macro to the current name records no change', () => {
    const { config, baseline } = writeFixture();
    const state = { ...baseState, config, baseline, info: connected };
    const { name } = config.macros[0];
    const { result, body } = callMacroTool(state, 'rename_macro', { name, newName: ` ${name} ` });
    assert.equal(result.isError, false, result.content[0].text);
    assert.equal(result.next, undefined);
    assert.match(body.summary, /already has that name\. Nothing was changed\./);
});

test('macro writes refuse an ambiguous macro name', () => {
    const { config, baseline } = writeFixture(json => {
        json.macros[1].name = json.macros[0].name;
    });
    const state = { ...baseState, config, baseline, info: connected };
    const { result } = callMacroTool(state, 'delete_macro', { name: config.macros[0].name });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /more than one macro has that name/i);
    assert.equal(result.next, undefined);
});

test('create_macro refuses to exceed the keyboard macro limit', () => {
    const { config, baseline } = writeFixture(json => {
        const count = MAX_ALLOWED_MACROS - json.macros.length;
        json.macros.push(...Array.from({ length: count }, (_, index) => ({
            ...newMacro, name: `Extra macro ${index}`,
        })));
    });
    const state = { ...baseState, config, baseline, info: connected };
    const { result } = callMacroTool(state, 'create_macro', newMacro);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /no more than 255 macros/i);
    assert.equal(result.next, undefined);
});

test('macro writes refuse a configuration with a dangling key-to-macro reference', () => {
    const { config, baseline } = writeFixture(json => {
        baseKeys(json)[27] = { keyActionType: 'playMacro', macroIndex: 0, macroArguments: [] };
    });
    config.macros.shift();
    const state = { ...baseState, config, baseline, info: connected };
    const { result } = callMacroTool(state, 'create_macro', newMacro);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /would not serialize/i);
    assert.equal(result.next, undefined);
});

test('macro writes require a connected keyboard', () => {
    const { config, baseline } = writeFixture();
    const info = { ...connected, connected: false, model: null, firmwareVersion: null };
    for (const name of ['create_macro', 'update_macro', 'rename_macro', 'delete_macro']) {
        const { result } = callMacroTool({ ...baseState, config, baseline, info }, name, {});
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /No keyboard is connected/);
        assert.equal(result.next, undefined);
    }
});

