import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    Keymap, KeystrokeAction, KeystrokeType, Layer, LayerName, Module, NoneAction, SwitchLayerAction, SwitchLayerMode,
    UserConfiguration,
} from 'uhk-common';

import { getDefaultQwertyKeyLabel } from './get-default-key-label.js';

function keystroke(scancode: number, modifierMask: number): KeystrokeAction {
    const action = new KeystrokeAction();
    action.type = KeystrokeType.basic;
    action.scancode = scancode;
    action.modifierMask = modifierMask;
    return action;
}

function switchLayer(layer: LayerName): SwitchLayerAction {
    const action = new SwitchLayerAction();
    action.layer = layer;
    action.switchLayerMode = SwitchLayerMode.holdAndDoubleTapToggle;
    return action;
}

function defaultConfiguration(): UserConfiguration {
    const module = new Module();
    module.id = 0;
    module.keyActions = [
        keystroke(4, 0),
        switchLayer(LayerName.fn),
        keystroke(0, 0b10),
        keystroke(0, 0b101),
        new NoneAction(),
    ];
    const layer = new Layer();
    layer.id = LayerName.base;
    layer.modules = [module];
    const keymap = new Keymap();
    keymap.abbreviation = 'QWR';
    keymap.layers = [layer];
    const configuration = new UserConfiguration();
    configuration.keymaps = [keymap];
    return configuration;
}

const mapper = { scanCodeToText: () => ['A'] };

function label(keyId: number): string {
    return getDefaultQwertyKeyLabel({ defaultUserConfiguration: defaultConfiguration(), moduleId: 0, keyId, mapper });
}

describe('getDefaultQwertyKeyLabel', () => {
    it('names a key by its keystroke', () => {
        assert.equal(label(0), 'A');
    });

    it('names a layer-switch key by its layer', () => {
        assert.equal(label(1), 'Fn');
    });

    it('names a modifier-only key by its modifiers', () => {
        assert.equal(label(2), 'LShift');
        assert.equal(label(3), 'LCtrl + LAlt');
    });

    it('falls back to the key number for other actions', () => {
        assert.equal(label(4), 'Key 4');
    });
});
