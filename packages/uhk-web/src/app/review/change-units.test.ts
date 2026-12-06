import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { UHK_60_USER_CONFIG, UserConfiguration } from 'uhk-common';

import { diffUserConfiguration, type KeyActionJson, type UserConfigurationJson } from '../mcp/config-diff.js';
import { findChangeUnits, nameMacros, sameValue, withDependents, type ChangeUnits } from './change-units.js';
import { getDefaultMacMouseSpeeds, MOUSE_SPEED_FIELDS } from '../services/default-mouse-speeds.js';
import { composeConfiguration, connectionChangesOnly, discardUnits, settingChangesOnly, type ComposeInput } from './compose.js';

type Json = UserConfigurationJson;

const normalize = (json: Json) => new UserConfiguration().fromJsonObject(structuredClone(json)).toJsonObject() as Json;
const factory = () => normalize(UHK_60_USER_CONFIG as unknown as Json);

const keymap = (json: Json, abbreviation = 'QWR') => json.keymaps.find(item => item.abbreviation === abbreviation)!;
const layer = (json: Json, id: string, abbreviation?: string) => keymap(json, abbreviation).layers.find(item => item.id === id)!;
const keys = (json: Json, id: string, moduleId = 0) => layer(json, id).modules.find(item => item.id === moduleId)!.keyActions;

const letter = (scancode: number, from?: KeyActionJson): KeyActionJson => ({
    keyActionType: 'keystroke', type: 'basic', scancode,
    ...(from && 'r' in from ? { r: from.r, g: from.g, b: from.b } : {}),
});

function setup(change: (json: Json) => void, prepare: (json: Json) => void = () => undefined) {
    const start = factory();
    prepare(start);
    const baseline = normalize(start);
    const next = structuredClone(baseline);
    change(next);
    const current = normalize(next);
    const changes = findChangeUnits(baseline, current);
    return { baseline, current, changes, input: { baseline, current, changes } as ComposeInput };
}

const ids = (changes: ChangeUnits) => changes.units.map(unit => unit.id);
const json = (config: UserConfiguration) => config.toJsonObject() as Json;
const differences = (first: Json, second: Json) => diffUserConfiguration(first, second).map(entry => entry.id).sort();

/** Taking all gives Agent's, taking none gives the keyboard's, and any choice builds what it says. */
function assertSound({ baseline, current, changes, input }: ReturnType<typeof setup>, tries = 40): void {
    const all = ids(changes);
    assert.deepEqual(differences(current, json(composeConfiguration(input, all).config)), []);
    assert.deepEqual(differences(baseline, json(composeConfiguration(input, []).config)), []);

    // Built piece by piece rather than copied whole.
    const piecewise = { ...changes, units: [...changes.units, { id: 'nothing', atoms: [], diffIds: [], needs: [] }] };
    assert.deepEqual(differences(current, json(composeConfiguration({ ...input, changes: piecewise }, all).config)), []);

    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const selections = [
        ...all.slice(0, tries).map(id => [id]),
        ...Array.from({ length: tries }, () => all.filter(() => random() < 0.5)),
    ];
    for (const selection of selections) {
        // composeConfiguration throws if it would load differently, point at something missing or not fit the format.
        const { config, kept } = composeConfiguration(input, selection);
        const result = json(config);
        const listed = new Set(changes.units.filter(unit => kept.has(unit.id)).flatMap(unit => unit.diffIds));
        const unexpected = differences(baseline, result).filter(id => !listed.has(id));
        assert.deepEqual(unexpected, [], `keeping ${selection.join(', ')}`);
        for (const unit of changes.units.filter(item => !kept.has(item.id))) {
            for (const atom of unit.atoms) {
                if (atom.kind === 'macro') {
                    const saved = nameMacros(baseline).macros.find(item => item.name === atom.name);
                    assert.ok(sameValue(nameMacros(result).macros.find(item => item.name === atom.name), saved), `${atom.id} stays as saved`);
                }
            }
        }
        // What was kept is no longer a difference from Agent.
        const left = findChangeUnits(result, current).units.flatMap(unit => unit.atoms.map(atom => atom.id));
        const stillThere = changes.units.filter(unit => kept.has(unit.id)).flatMap(unit => unit.atoms)
            .filter(atom => atom.kind !== 'default' && left.includes(atom.id));
        assert.deepEqual(stillThere.map(atom => atom.id), [], `keeping ${selection.join(', ')}`);
    }
}

const flat = (config: Json) => config.keymaps.flatMap(map => map.layers.flatMap(item => item.modules));

/** Gives the factory configuration a macro that three keys play. */
function withPlayedMacro(config: Json): void {
    config.macros.push({ name: 'Played', isLooped: false, isPrivate: false, macroActions: [{ macroActionType: 'command', command: 'write x' }] });
    const play = (): KeyActionJson => ({ keyActionType: 'playMacro', macroIndex: config.macros.length - 1 });
    keys(config, 'fn')[1] = play();
    keys(config, 'fn')[2] = play();
    keys(config, 'mod')[3] = play();
}

function addFn2(config: Json): void {
    const copy = structuredClone(layer(config, 'fn'));
    copy.id = 'fn2';
    for (const module of copy.modules) {
        module.keyActions = module.keyActions.map(action => ({ ...(action!.r === undefined ? {} : { r: 255, g: 255, b: 255 }), keyActionType: 'none' }));
    }
    keymap(config).layers.push(copy);
    const target: KeyActionJson = { keyActionType: 'switchLayer', layer: 'fn2', switchLayerMode: 'holdAndDoubleTapToggle' };
    keys(config, 'base')[31] = { ...target };
    keys(config, 'fn2')[31] = { ...target };
}

describe('findChangeUnits', () => {
    it('makes one unit of a removed layer and the keys that switched to it', () => {
        const run = setup(config => {
            keymap(config).layers = keymap(config).layers.filter(item => item.id !== 'fn2');
            keys(config, 'base')[31] = { keyActionType: 'none' };
        }, addFn2);
        assert.deepEqual(ids(run.changes), ['layer:QWR/fn2']);
        assert.deepEqual(run.changes.units[0].atoms.map(atom => atom.id), ['layer:QWR/fn2', 'key:QWR/base/0/31']);
        assert.equal(run.changes.units[0].diffIds.length, differences(run.baseline, run.current).length);
        assert.deepEqual(differences(run.baseline, json(discardUnits(run.input, ['layer:QWR/fn2']).config)), []);
    });

    it('keeps a new layer and its switch key together', () => {
        const run = setup(addFn2);
        assert.deepEqual(ids(run.changes), ['layer:QWR/fn2']);
        assertSound(run);
    });

    it('keeps plain keys apart', () => {
        const run = setup(config => {
            keys(config, 'base')[1] = letter(4);
            keys(config, 'base')[2] = letter(5);
        });
        assert.equal(run.changes.units.length, 2);
        const one = json(composeConfiguration(run.input, ['key:QWR/base/0/1']).config);
        assert.deepEqual(differences(run.baseline, one), ['key:QWR/base/0/1']);
        assertSound(run);
    });

    it('needs a new macro for the key that plays it, and renumbers the rest', () => {
        const run = setup(config => {
            config.macros.unshift({ name: 'Aaa new', isLooped: false, isPrivate: false, macroActions: [{ macroActionType: 'command', command: 'write hi' }] });
            for (const map of config.keymaps) {
                for (const item of map.layers) {
                    for (const module of item.modules) {
                        module.keyActions = module.keyActions.map(action => action && typeof action.macroIndex === 'number'
                            ? { ...action, macroIndex: action.macroIndex + 1 } : action);
                    }
                }
            }
            keys(config, 'fn')[1] = { keyActionType: 'playMacro', macroIndex: 0 };
        });
        const key = run.changes.units.find(unit => unit.id === 'key:QWR/fn/0/1')!;
        assert.deepEqual(key.needs, ['macro:Aaa new']);
        assert.deepEqual([...withDependents(run.changes, ['macro:Aaa new'])].sort(), ['key:QWR/fn/0/1', 'macro:Aaa new']);
        assert.deepEqual([...composeConfiguration(run.input, [key.id]).kept].sort(), ['key:QWR/fn/0/1', 'macro:Aaa new']);
        assertSound(run);
    });

    it('treats a renamed macro and the keys that play it as one unit', () => {
        const run = setup(config => {
            config.macros[config.macros.length - 1].name = 'Zzz renamed';
        }, withPlayedMacro);
        assert.equal(run.changes.units.length, 1);
        assert.equal(run.changes.units[0].atoms.length, 5);
        assertSound(run);
    });

    it('lets a deleted macro come back without its keys, but not stay deleted without them', () => {
        const run = setup(config => {
            const used = config.macros.length - 1;
            config.macros.pop();
            for (const module of flat(config)) {
                module.keyActions = module.keyActions.map(action => action?.macroIndex === used ? { keyActionType: 'none' } : action);
            }
        }, withPlayedMacro);
        const removed = run.changes.units.find(unit => unit.id === 'macro:Played')!;
        assert.equal(removed.needs.length, 3);
        // Dropping the removal brings only the macro back; dropping a key's change brings the macro back too.
        assert.equal(discardUnits(run.input, [removed.id]).kept.size, 3);
        assert.equal(discardUnits(run.input, ['key:QWR/fn/0/1']).kept.size, 2);
        assertSound(run);
    });

    it('makes switching to per-key colours one unit', () => {
        const run = setup(config => {
            config.backlightingMode = 'PerKeyBacklighting';
            config.perKeyRgbPresent = true;
            for (const map of config.keymaps) {
                for (const item of map.layers) {
                    for (const module of item.modules) {
                        module.keyActions = module.keyActions.map(action => ({ ...action, r: 1, g: 2, b: 3 }));
                    }
                }
            }
        }, config => {
            config.backlightingMode = 'FunctionalBacklighting';
            config.perKeyRgbPresent = false;
        });
        assert.ok(differences(run.baseline, run.current).length > 1000);
        assert.deepEqual(ids(run.changes).sort(), ['keyColours', 'setting:backlightingMode']);
        assertSound(run);
    });

    it('splits a key\'s colour from its action', () => {
        const run = setup(config => {
            keys(config, 'base')[1] = { ...letter(4), r: 9, g: 9, b: 9 };
        }, config => {
            config.perKeyRgbPresent = true;
            for (const map of config.keymaps) {
                for (const item of map.layers) {
                    for (const module of item.modules) {
                        module.keyActions = module.keyActions.map(action => ({ ...action, r: 1, g: 2, b: 3 }));
                    }
                }
            }
        });
        assert.deepEqual(ids(run.changes), ['key:QWR/base/0/1', 'colour:QWR/base/0/1']);
        const action = keys(json(composeConfiguration(run.input, ['key:QWR/base/0/1']).config), 'base')[1]!;
        assert.deepEqual([action.scancode, action.r], [4, 1]);
        assertSound(run);
    });

    it('handles keymaps added, removed, renamed and made default', () => {
        const run = setup(config => {
            const copy = structuredClone(keymap(config));
            Object.assign(copy, { abbreviation: 'NEW', name: 'A new one', isDefault: true });
            keymap(config).isDefault = false;
            config.keymaps.forEach(map => map.isDefault = false);
            config.keymaps.push(copy);
            keys(config, 'fn')[1] = { keyActionType: 'switchKeymap', keymapAbbreviation: 'NEW' };
            config.keymaps = config.keymaps.filter(map => map.abbreviation !== 'DVO');
            for (const map of config.keymaps) {
                for (const item of map.layers) {
                    for (const module of item.modules) {
                        module.keyActions = module.keyActions.map(action => action?.keymapAbbreviation === 'DVO' ? { keyActionType: 'none' } : action);
                    }
                }
            }
        });
        assertSound(run);
    });

    it('holds for a mix of everything', () => {
        const run = setup(config => {
            addFn2(config);
            keys(config, 'base')[1] = letter(4);
            keys(config, 'mod', 1)[2] = letter(5);
            config.mouseMoveBaseSpeed = 40;
            config.deviceName = 'Mine';
            (config.moduleConfigurations as Array<{ pointerSpeedMultiplier?: number }>)[0].pointerSpeedMultiplier = 1.5;
            config.macros.push({ name: 'Zzz', isLooped: false, isPrivate: false, macroActions: [] });
            keymap(config).name = 'Renamed';
        });
        assertSound(run);
    });

    it('lists every difference in some unit', () => {
        const { changes, baseline, current } = setup(config => {
            addFn2(config);
            config.doubletapTimeout = 300;
            config.perKeyRgbPresent = true;
        });
        const listed = new Set(changes.units.flatMap(unit => unit.diffIds));
        assert.deepEqual(differences(baseline, current).filter(id => !listed.has(id)), []);
    });
});

describe('automatic saves', () => {
    const renameHost = (json: Json) => {
        (json.hostConnections as Array<{ name: string }>)[0].name = 'Work Mac';
    };

    it('writes only the host connection change and leaves the rest unsaved', () => {
        const run = setup(json => {
            renameHost(json);
            keys(json, 'base')[1] = letter(4);
        });
        const written = connectionChangesOnly(run.baseline, run.current)!;
        assert.ok(written);
        assert.deepEqual(differences(run.baseline, normalize(written)).filter(id => id.includes('hostConnections')).length > 0, true);
        assert.deepEqual(differences(normalize(written), run.current), ['key:QWR/base/0/1']);
    });

    it('leaves the usual save alone when nothing else is unsaved', () => {
        const run = setup(renameHost);
        assert.equal(connectionChangesOnly(run.baseline, run.current), undefined);
    });

    it('saves only the default speeds after Reset default speeds, and leaves the rest unsaved', () => {
        const speeds = getDefaultMacMouseSpeeds();
        const run = setup(json => {
            Object.assign(json, speeds);
            keys(json, 'base')[1] = letter(4);
        });
        const written = settingChangesOnly(run.baseline, run.current, MOUSE_SPEED_FIELDS)!;
        assert.ok(written);
        for (const [field, value] of Object.entries(speeds)) {
            assert.deepEqual(normalize(written)[field], value, field);
        }
        assert.deepEqual(differences(normalize(written), run.current), ['key:QWR/base/0/1']);
    });
});
