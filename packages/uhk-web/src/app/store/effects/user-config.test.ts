import assert from 'node:assert/strict';
import { test } from 'node:test';
import { require as loadTs } from 'tsx/cjs/api';
import { UHK_80_USER_CONFIG, UserConfiguration } from 'uhk-common';
import { ActionTypes } from '../actions/device.js';

// Initialize the renderer globals before loading the effects and their store selectors.
Object.assign(globalThis, { window: { getUhkTheme: () => 'light' } });
const { saveButtonAfterApply }: typeof import('../../../../test/user-config-effects.js') =
    loadTs('../../../../test/user-config-effects.ts', import.meta.url);

const keyboard = () => new UserConfiguration().fromJsonObject(structuredClone(UHK_80_USER_CONFIG));
const changed = () => {
    const config = keyboard();
    config.keymaps[0].name = 'Renamed';
    return config;
};

test('Save to keyboard shows while something is unsaved', async () => {
    assert.deepEqual(await saveButtonAfterApply({ baseline: keyboard().toJsonObject(), userConfiguration: changed() }),
        [ActionTypes.ShowSaveToKeyboardButton]);
});

test('Save to keyboard goes away when the last unsaved change is put back', async () => {
    assert.deepEqual(await saveButtonAfterApply({ baseline: keyboard().toJsonObject(), userConfiguration: keyboard() }),
        [ActionTypes.HideSaveToKeyboardButton]);
});

test('Save to keyboard stays while a save is running, and when Agent has not read the keyboard', async () => {
    assert.deepEqual(await saveButtonAfterApply({ baseline: keyboard().toJsonObject(), userConfiguration: keyboard(), saving: true }),
        [ActionTypes.ShowSaveToKeyboardButton]);
    assert.deepEqual(await saveButtonAfterApply({ baseline: undefined, userConfiguration: keyboard() }),
        [ActionTypes.ShowSaveToKeyboardButton]);
});
