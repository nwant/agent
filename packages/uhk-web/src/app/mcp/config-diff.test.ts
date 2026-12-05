import assert from 'node:assert/strict';
import { test } from 'node:test';

import { diffUserConfiguration, type UserConfigurationJson } from './config-diff.js';

const keyId = 'key:QWR/base/0/0';

function configuration(scancode = 4): UserConfigurationJson {
    return {
        keymaps: [{
            abbreviation: 'QWR',
            name: 'QWERTY',
            isDefault: true,
            layers: [{ id: 'base', modules: [{ id: 0, keyActions: [{ keyActionType: 'keystroke', scancode }] }] }],
        }],
        macros: [],
    };
}

test('a changed key is one unsaved change, and reverting it leaves none', () => {
    const baseline = configuration();
    assert.deepEqual(diffUserConfiguration(baseline, configuration(5)).map(entry => entry.id), [keyId]);
    assert.deepEqual(diffUserConfiguration(baseline, configuration()), []);
});

test('an edit to the second of two macros with the same name is an unsaved change', () => {
    const macro = (delay: number) => ({ name: 'Test', isLooped: false, isPrivate: false, macroActions: [{ macroActionType: 'delay', delay }] });
    const baseline = { ...configuration(), macros: [macro(10), macro(20)] };
    const current = { ...configuration(), macros: [macro(10), macro(30)] };
    assert.deepEqual(diffUserConfiguration(baseline, current).map(entry => entry.id), ['macro:Test#2']);
});
