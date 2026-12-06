import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { UHK_60_USER_CONFIG, UserConfiguration } from 'uhk-common';

import type { UserConfigurationJson } from './config-diff.js';
import type { ChangeNames } from './describe-changes.js';
import { buildReview, discardEntries, ReviewDiscardError } from './review.js';
import { getTaggedUnsavedChanges } from './risk-flags.js';

const names: ChangeNames = {
    keyLabel: (moduleId, keyId) => `key ${moduleId}/${keyId}`,
    scancode: scancode => ({ 5: 'B', 29: 'Z' } as Record<number, string>)[scancode] ?? `#${scancode}`,
    mac: true,
};
const toConfig = (json: UserConfigurationJson) => new UserConfiguration().fromJsonObject(structuredClone(json));
const keyboard = () => toConfig(structuredClone(UHK_60_USER_CONFIG) as UserConfigurationJson).toJsonObject() as UserConfigurationJson;

function setup(change: (json: UserConfigurationJson) => UserConfigurationJson | UserConfiguration, tags: string[] = []) {
    const baseline = keyboard();
    const changed = change(structuredClone(baseline));
    const config = changed instanceof UserConfiguration ? changed : toConfig(changed);
    const changes = getTaggedUnsavedChanges(baseline, config.toJsonObject(), tags);
    const review = () => buildReview({ changes, baseline, config, names });
    const remaining = (next: UserConfiguration) => getTaggedUnsavedChanges(baseline, next.toJsonObject(), []).map(item => item.id);
    return { baseline, config, review, remaining };
}

const fnKey = (json: UserConfigurationJson, keyId: number) => json.keymaps[0].layers.find(layer => layer.id === 'fn').modules[0];

function withKeyAndBrightness(json: UserConfigurationJson): UserConfigurationJson {
    fnKey(json, 1).keyActions[1] = { keyActionType: 'keystroke', type: 'basic', scancode: 29, modifierMask: 8 };
    json.keyBacklightBrightness = 80;
    return json;
}

describe('buildReview', () => {
    it('keeps Nathan\'s entries, exact before/after with the key named, and adds a line and discard', () => {
        const { review } = setup(withKeyAndBrightness, ['key:COM/fn/0/1']);
        const { entries, count, aiCount } = review();
        assert.equal(count, 2);
        assert.equal(aiCount, 1);
        const [key, brightness] = entries;
        assert.equal(key.title, 'Colemak for Mac › Fn › key 0/1');
        assert.deepEqual(key.link.route, ['/keymap', 'COM']);
        assert.equal(key.line, 'nothing → Cmd+Z');
        assert.equal(key.discardable, true);
        assert.deepEqual(key.detail, {
            kind: 'values', missing: 'No key', before: { keyActionType: 'none' },
            after: { keyActionType: 'keystroke', type: 'basic', scancode: 29, modifierMask: 8, key: 'Z' },
        });
        assert.equal(brightness.title, 'Key Backlight Brightness');
        assert.deepEqual(brightness.link.route, ['/device', 'led-settings']);
        assert.match(brightness.line, /→ 80$/);
    });

    it('links a change to one module from its title', () => {
        const { review } = setup(json => {
            (json.moduleConfigurations as Array<Record<string, unknown>>).find(module => module.id === 'KeyClusterLeft').speed = 0.4;
            return json;
        });
        const [entry] = review().entries;
        assert.equal(entry.title, 'Key cluster');
        assert.equal(entry.relatedLinks, undefined);
        assert.ok(entry.link.route.length);
    });

});

describe('discardEntries', () => {
    it('puts one key back and keeps the other change', () => {
        const { config, baseline, review, remaining } = setup(withKeyAndBrightness);
        const key = review().entries.find(entry => entry.id.startsWith('key:'));
        assert.deepEqual(remaining(discardEntries(config, baseline, [key])), ['other:keyBacklightBrightness']);
    });

    it('puts a setting back', () => {
        const { config, baseline, review, remaining } = setup(withKeyAndBrightness);
        const setting = review().entries.find(entry => entry.id === 'other:keyBacklightBrightness');
        assert.deepEqual(remaining(discardEntries(config, baseline, [setting])), ['key:COM/fn/0/1']);
    });

    it('takes out an added macro and moves the keys that play later macros', () => {
        const { config, baseline, review, remaining } = setup(json => {
            json.macros.unshift({ name: 'AAA first', isLooped: false, isPrivate: true, macroActions: [] });
            for (const keymap of json.keymaps) for (const layer of keymap.layers) for (const module of layer.modules) {
                module.keyActions = module.keyActions.map(action => action && typeof action.macroIndex === 'number'
                    ? { ...action, macroIndex: action.macroIndex + 1 } : action);
            }
            return json;
        });
        const added = review().entries.find(entry => entry.id === 'macro:AAA first');
        assert.equal(added.discardable, true);
        assert.deepEqual(remaining(discardEntries(config, baseline, [added])), []);
    });

    it('refuses what can\'t go back alone', () => {
        const { config, baseline } = setup(json => json);
        assert.throws(() => discardEntries(config, baseline, [{ id: 'keymap:QWM', entryIds: ['keymap:QWM'] }]), ReviewDiscardError);
    });
});
