import assert from 'node:assert/strict';
import { test } from 'node:test';
import { require as loadTs } from 'tsx/cjs/api';
import { UHK_80_USER_CONFIG, UserConfiguration } from 'uhk-common';
import type { UserConfigurationJson } from '../../mcp/config-diff.js';
import { SaveToKeyboardSuccessAction } from '../actions/device.js';

test('an AI write marks AI changes as pending until a save succeeds', () => {
    // The renderer reducer reads the current theme at module initialization.
    Object.assign(globalThis, { window: { getUhkTheme: () => 'light' } });
    const { initialState, reducer }: typeof import('./user-configuration.js') =
        loadTs('./user-configuration.ts', import.meta.url);
    const { ApplyAiUserConfigurationAction }: typeof import('../actions/user-config.js') =
        loadTs('../actions/user-config.ts', import.meta.url);

    const current = new UserConfiguration().fromJsonObject(structuredClone(UHK_80_USER_CONFIG));
    const baseline = current.toJsonObject();
    const start = { ...initialState, keyboardBaseline: baseline, userConfiguration: current };
    const next = current.clone();
    next.macros[0].isPrivate = !next.macros[0].isPrivate;
    const proposed = reducer(start, new ApplyAiUserConfigurationAction({ userConfiguration: next }));
    assert.equal(proposed.aiChangesPending, true);

    // The save sends the configuration Agent holds.
    const saved = proposed.userConfiguration.toJsonObject() as UserConfigurationJson;
    const state = reducer(proposed, new SaveToKeyboardSuccessAction(saved));
    assert.equal(state.keyboardBaseline, saved);
    assert.equal(state.aiChangesPending, false);
});

test('an AI write made while a save runs stays pending after that save succeeds', () => {
    Object.assign(globalThis, { window: { getUhkTheme: () => 'light' } });
    const { initialState, reducer }: typeof import('./user-configuration.js') =
        loadTs('./user-configuration.ts', import.meta.url);
    const { ApplyAiUserConfigurationAction }: typeof import('../actions/user-config.js') =
        loadTs('../actions/user-config.ts', import.meta.url);

    const current = new UserConfiguration().fromJsonObject(structuredClone(UHK_80_USER_CONFIG));
    const sent = current.toJsonObject() as UserConfigurationJson;
    const next = current.clone();
    next.macros[0].isPrivate = !next.macros[0].isPrivate;
    const proposed = reducer({ ...initialState, userConfiguration: current }, new ApplyAiUserConfigurationAction({ userConfiguration: next }));
    assert.equal(reducer(proposed, new SaveToKeyboardSuccessAction(sent)).aiChangesPending, true);
});

test('an AI write follows the selected keymap through a rename of its name and abbreviation and falls back to the default when it is deleted', () => {
    Object.assign(globalThis, { window: { getUhkTheme: () => 'light' } });
    const { initialState, reducer }: typeof import('./user-configuration.js') =
        loadTs('./user-configuration.ts', import.meta.url);
    const { ApplyAiUserConfigurationAction }: typeof import('../actions/user-config.js') =
        loadTs('../actions/user-config.ts', import.meta.url);
    const current = new UserConfiguration().fromJsonObject(structuredClone(UHK_80_USER_CONFIG));
    const state = { ...initialState, userConfiguration: current, selectedKeymapAbbr: 'COL' };
    const apply = (edit: (config: UserConfiguration) => void, from = state, renamedKeymap?: { from: string; to: string }) => {
        const next = current.clone();
        edit(next);
        return reducer(from, new ApplyAiUserConfigurationAction({ userConfiguration: next, renamedKeymap })).selectedKeymapAbbr;
    };

    assert.equal(apply(config => {
        Object.assign(config.keymaps.find(keymap => keymap.abbreviation === 'COL'), { abbreviation: 'CPC', name: 'Colemak' });
    }, state, { from: 'COL', to: 'CPC' }), 'CPC');
    assert.equal(apply(config => {
        config.keymaps = config.keymaps.filter(keymap => keymap.abbreviation !== 'COL');
    }), undefined);
    assert.equal(apply(config => {
        config.keymaps.find(keymap => keymap.abbreviation === 'QWR').name = 'Work';
    }), 'COL');
    assert.equal(apply(() => undefined, { ...state, selectedKeymapAbbr: 'XYZ' }), undefined);
});
