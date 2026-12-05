import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { UserConfigurationJson } from './config-diff.js';
import { aiSaveRefusal, type AiSaveState } from './ai-save.js';
import type { McpDeviceInfo } from './tool-handler.js';

const macro = (name: string, ...commands: string[]) => ({
    name, macroActions: commands.map(command => ({ macroActionType: 'command', command })),
});
const configuration = (...macros: Array<ReturnType<typeof macro>>): UserConfigurationJson => ({ keymaps: [], macros });

const baseline = configuration(macro('Plain', 'write old'));
const changed = configuration(macro('Plain', 'write new'));
const ready: AiSaveState = {
    allowed: true, info: { connected: true, model: 'UHK 80', firmwareVersion: '18.0.3', halves: { left: true, right: true, merged: false } },
    baseline, configuration: changed, busy: false, outOfSpace: false, saveBlock: undefined,
};

test('a ready keyboard with ordinary changes can be saved', () => {
    assert.equal(aiSaveRefusal(ready), undefined);
});

for (const [name, change, message] of [
    ['the setting is off', { allowed: false }, /Let AI clients save to the keyboard/],
    ['keyboard information is loading', { info: undefined as McpDeviceInfo }, /still loading/],
    ['no keyboard is connected', { info: { ...ready.info, connected: false } }, /Connect a keyboard/],
    ['Agent is busy', { busy: true }, /busy/],
    ['the keyboard configuration is unknown', { baseline: undefined as UserConfigurationJson }, /does not know/],
    ['there are no changes', { configuration: baseline }, /no unsaved changes/i],
    ['the firmware must be updated', { saveBlock: 'firmwareUpgrade' }, /firmware/],
    ['there are too many host connections', { saveBlock: 'hostConnections' }, /connections/],
    ['the configuration is too new', { saveBlock: 'configurationVersion' }, /too new/],
    ['the changes do not fit', { outOfSpace: true }, /space/],
] as const) {
    test(`an AI save is refused when ${name}`, () => {
        assert.match(aiSaveRefusal({ ...ready, ...change }).message, message);
    });
}

test('the setting is checked before anything about the keyboard is told', () => {
    assert.match(aiSaveRefusal({ ...ready, allowed: false, info: undefined, baseline: undefined }).message, /Let AI clients save/);
});

test('a startup macro is saved like any other change', () => {
    assert.equal(aiSaveRefusal({ ...ready, configuration: configuration(macro('$onInit', 'set x 1')) }), undefined);
});
