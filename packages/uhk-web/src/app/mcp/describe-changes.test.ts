import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { LayerName, UHK_60_USER_CONFIG, UserConfiguration } from 'uhk-common';

import type { UserConfigurationJson } from './config-diff.js';
import {
    describeChanges, describeKeyAction, describeKeyChange, filterChanges, groupChanges, type ChangeLine, type ChangeNames,
} from './describe-changes.js';
import { getTaggedUnsavedChanges } from './risk-flags.js';

const SCANCODES: Record<number, string> = { 5: 'B', 29: 'Z' };
const names: ChangeNames = {
    keyLabel: (moduleId, keyId) => `key ${moduleId}/${keyId}`,
    scancode: scancode => SCANCODES[scancode] ?? `#${scancode}`,
    mac: true,
};

const keyboardJson = (): UserConfigurationJson => structuredClone(UHK_60_USER_CONFIG) as UserConfigurationJson;
const toConfig = (json: UserConfigurationJson) => new UserConfiguration().fromJsonObject(structuredClone(json));

/** Lines for a configuration changed from the factory one; `tags` are the AI's change ids. */
function linesFor(change: (json: UserConfigurationJson) => UserConfigurationJson | UserConfiguration, tags: string[] = []): ChangeLine[] {
    const baseline = toConfig(keyboardJson()).toJsonObject() as UserConfigurationJson;
    const changed = change(structuredClone(baseline));
    const config = changed instanceof UserConfiguration ? changed : toConfig(changed);
    const changes = getTaggedUnsavedChanges(baseline, config.toJsonObject(), tags);
    return describeChanges({ changes, baseline, config, names });
}

function setFnKey(json: UserConfigurationJson, action: Record<string, unknown>): UserConfigurationJson {
    json.keymaps[0].layers.find(layer => layer.id === 'fn').modules[0].keyActions[1] = action;
    return json;
}

describe('describeKeyAction', () => {
    it('says what a key does in plain words', () => {
        assert.equal(describeKeyAction(null, names), 'nothing');
        assert.equal(describeKeyAction({ keyActionType: 'none' }, names), 'nothing');
        assert.equal(describeKeyAction({ keyActionType: 'keystroke', type: 'basic', scancode: 5 }, names), 'B');
        assert.equal(describeKeyAction({ keyActionType: 'keystroke', type: 'basic', scancode: 29, modifierMask: 8 }, names), 'Cmd+Z');
        assert.equal(describeKeyAction({ keyActionType: 'keystroke', type: 'basic', scancode: 29, modifierMask: 8 }, { ...names, mac: false }), 'Win+Z');
        assert.equal(describeKeyAction({ keyActionType: 'keystroke', modifierMask: 32 }, names), 'Right Shift');
        assert.equal(describeKeyAction({ keyActionType: 'keystroke', type: 'basic', scancode: 5, secondaryRoleAction: 'fn' }, names), 'B, held: Fn layer');
        assert.equal(describeKeyAction({ keyActionType: 'keystroke', type: 'basic', scancode: 5, secondaryRoleAction: 'leftCtrl' }, names), 'B, held: Ctrl');
        assert.equal(describeKeyAction({ keyActionType: 'switchLayer', layer: 'fn2', switchLayerMode: 'hold' }, names), 'hold for Fn2 layer');
        assert.equal(describeKeyAction({ keyActionType: 'switchLayer', layer: 'mouse', switchLayerMode: 'toggle' }, names), 'toggle Mouse layer');
        assert.equal(describeKeyAction({ keyActionType: 'switchKeymap', keymapAbbreviation: 'QWM' }, names, () => 'QWERTY for Mac'), 'switch to keymap QWERTY for Mac');
        assert.equal(describeKeyAction({ keyActionType: 'mouse', mouseAction: 'scrollUp' }, names), 'mouse: scroll up');
        assert.equal(describeKeyAction({ keyActionType: 'playMacro', macroName: 'Export JPEG' }, names), 'plays macro Export JPEG');
    });

    it('says when only the colour changed, and adds it to an action change', () => {
        const red = { keyActionType: 'keystroke', type: 'basic', scancode: 5, r: 255, g: 0, b: 0 };
        const blue = { ...red, r: 0, b: 255 };
        assert.equal(describeKeyChange(red, blue, names), 'colour 255 0 0 → 0 0 255');
        assert.equal(describeKeyChange(red, { ...blue, scancode: 29 }, names), 'B → Z · colour 255 0 0 → 0 0 255');
        assert.equal(describeKeyChange(null, red, names), 'nothing → B');
    });
});

describe('describeChanges', () => {
    it('describes a key with where it is, the AI badge and a link to it', () => {
        const id = 'key:COM/fn/0/1';
        const [line] = linesFor(json => setFnKey(json, { keyActionType: 'keystroke', type: 'basic', scancode: 5 }), [id]);
        assert.equal(line.id, id);
        assert.equal(line.area, 'keymaps');
        assert.equal(line.keymap, 'COM');
        assert.equal(line.title, 'Colemak for Mac › Fn › key 0/1');
        assert.equal(line.text, 'nothing → B');
        assert.equal(line.aiTagged, true);
        assert.deepEqual(line.route, ['/keymap', 'COM']);
        assert.deepEqual(line.query, { layer: LayerName.fn, module: 0, key: 1 });
    });

    it('describes settings as before → after, modules by name and speeds rounded', () => {
        const lines = linesFor(json => {
            (json.moduleConfigurations as Array<Record<string, unknown>>).find(module => module.id === 'TrackballRight').speed = 0.6;
            json.keyBacklightBrightness = 80;
            return json;
        });
        const trackball = lines.find(line => line.id === 'other:moduleConfigurations');
        assert.equal(trackball.area, 'settings');
        assert.equal(trackball.title, 'Trackball');
        assert.equal(trackball.text, 'Speed 0.5 → 0.6');
        const brightness = lines.find(line => line.id === 'other:keyBacklightBrightness');
        assert.equal(brightness.title, 'Key backlight brightness');
        assert.match(brightness.text, /^\d+ → 80$/);
        assert.deepEqual(brightness.route, ['/device', 'led-settings']);
    });

    it('describes a new macro with its steps', () => {
        const [line] = linesFor(json => {
            json.macros.push({ name: 'Export JPEG', isLooped: false, isPrivate: true, macroActions: [{ macroActionType: 'text', text: 'hello' }] });
            return json;
        });
        assert.equal(line.area, 'macros');
        assert.equal(line.title, 'Export JPEG');
        assert.equal(line.text, 'macro added, 1 step');
        assert.deepEqual(line.details, ['Type: hello']);
        assert.deepEqual(line.riskFlags, ['typesIntoHost']);
    });

    it('lists lines in area order: keymaps, macros, settings', () => {
        const lines = linesFor(json => {
            json.keyBacklightBrightness = 80;
            json.macros.push({ name: 'Export JPEG', isLooped: false, isPrivate: true, macroActions: [{ macroActionType: 'text', text: 'hello' }] });
            setFnKey(json, { keyActionType: 'keystroke', type: 'basic', scancode: 5 });
            return json;
        });
        assert.deepEqual(lines.map(line => line.area), ['keymaps', 'macros', 'settings']);
    });
});

describe('filterChanges and groupChanges', () => {
    const line = (id: string, area: ChangeLine['area'], keymap?: string): ChangeLine =>
        ({ id, area, keymap, title: id, text: '', aiTagged: false, riskFlags: [], entryIds: [id] });
    const lines = [line('a', 'keymaps', 'QWM'), line('b', 'keymaps', 'COL'), line('c', 'macros'), line('d', 'settings')];

    it('filters to an area, to one keymap, or not at all', () => {
        assert.deepEqual(filterChanges(lines, 'macros').map(item => item.id), ['c']);
        assert.deepEqual(filterChanges(lines, 'keymaps').map(item => item.id), ['a', 'b']);
        assert.deepEqual(filterChanges(lines, 'keymap:QWM').map(item => item.id), ['a']);
        assert.deepEqual(filterChanges(lines, '').map(item => item.id), ['a', 'b', 'c', 'd']);
        assert.deepEqual(filterChanges(lines, 'keymap:XYZ'), []);
    });

    it('groups by area with labels, leaving out empty areas', () => {
        assert.deepEqual(groupChanges(lines).map(group => [group.label, group.lines.length]),
            [['Keymaps', 2], ['Macros', 1], ['Settings', 1]]);
        assert.deepEqual(groupChanges(filterChanges(lines, 'macros')).map(group => group.area), ['macros']);
    });
});
