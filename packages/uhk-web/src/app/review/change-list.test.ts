import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { UHK_60_USER_CONFIG, UserConfiguration } from 'uhk-common';

import type { UserConfigurationJson } from '../mcp/config-diff.js';
import type { ChangeNames } from '../mcp/describe-changes.js';
import { getTaggedUnsavedChanges } from '../mcp/risk-flags.js';
import { buildChangeList, colourName, ledColour, settingArea, type ChangeRow } from './change-list.js';

type Json = UserConfigurationJson;

const names: ChangeNames = { keyLabel: (moduleId, keyId) => `key ${moduleId}/${keyId}`, scancode: scancode => `#${scancode}`, mac: true };
const normalize = (json: Json) => new UserConfiguration().fromJsonObject(structuredClone(json)).toJsonObject() as Json;
const factory = () => normalize(UHK_60_USER_CONFIG as unknown as Json);

function list(change: (json: Json) => void, tags: string[] = []) {
    const baseline = factory();
    const next = structuredClone(baseline);
    change(next);
    const config = new UserConfiguration().fromJsonObject(next);
    const changes = getTaggedUnsavedChanges(baseline, config.toJsonObject() as Json, tags);
    return buildChangeList({ changes, baseline, config, names });
}

const base = (json: Json) => json.keymaps.find(keymap => keymap.abbreviation === 'QWR')!.layers[0].modules[0].keyActions;
const every = (rows: ChangeRow[]): ChangeRow[] => rows.flatMap(row => [row, ...every(row.rows)]);

describe('buildChangeList', () => {
    it('shows a removed layer as one row under its keymap', () => {
        const result = list(json => {
            const keymap = json.keymaps.find(item => item.abbreviation === 'QWR')!;
            keymap.layers = keymap.layers.filter(layer => layer.id !== 'mouse');
            for (const layer of keymap.layers) {
                for (const module of layer.modules) {
                    module.keyActions = module.keyActions.map(action => action?.layer === 'mouse' ? { keyActionType: 'none' } : action);
                }
            }
        });
        assert.equal(result.changes, 1);
        assert.ok(result.differences > 50);
        const [area] = result.areas;
        assert.equal(area.title, 'Keymaps');
        assert.deepEqual(area.rows.map(row => [row.title, row.holds, row.change]), [['QWERTY for PC', 'keymap', undefined]]);
        const [layer] = area.rows[0].rows;
        assert.deepEqual([layer.title, layer.change], ['Mouse layer', 'removed']);
        assert.match(layer.line, /key differences inside, and \d+ linked changes? outside it$/);
        assert.match(layer.rows[0].title, /^Goes with it: Base › /);
    });

    it('rolls several keys of a layer into one row, with the AI tag on what was tagged', () => {
        const result = list(json => {
            base(json)[1] = { keyActionType: 'keystroke', type: 'basic', scancode: 4 };
            base(json)[2] = { keyActionType: 'keystroke', type: 'basic', scancode: 5 };
        }, ['key:QWR/base/0/1']);
        const [keymap] = result.areas[0].rows;
        assert.deepEqual(keymap.rows.map(row => row.title), ['Base layer: 2 keys']);
        // The keymap subheader is only a name; the layer's keys roll up their tags as AI and User badges.
        assert.deepEqual([keymap.aiTagged, keymap.riskFlags], [false, []]);
        assert.deepEqual([keymap.rows[0].aiTagged, keymap.rows[0].aiMixed], [true, true]);
        assert.deepEqual(keymap.rows[0].rows.map(row => row.aiTagged), [true, false]);
    });

    it('shows a keymap abbreviation change as one change, each difference in its own words', () => {
        const result = list(json => {
            json.keymaps.find(keymap => keymap.abbreviation === 'DVO')!.abbreviation = 'DVP';
            for (const keymap of json.keymaps) {
                for (const layer of keymap.layers) {
                    for (const module of layer.modules) {
                        module.keyActions = module.keyActions.map(action => action?.keymapAbbreviation === 'DVO' ? { ...action, keymapAbbreviation: 'DVP' } : action);
                    }
                }
            }
        }, ['keymap:DVO', 'keymap:DVP']);
        const rename = result.areas[0].rows.find(row => row.change)!;
        assert.equal(result.changes, 1);
        assert.deepEqual([rename.title, rename.change, rename.aiTagged, rename.aiMixed], ['Dvorak for PC: abbreviation DVO → DVP', 'changed', true, true]);
        const [gone, coming, ...keys] = rename.rows;
        assert.deepEqual([gone.title, coming.title, coming.line], ["The keyboard's keymap DVO goes away", 'Keymap DVP takes its place', 'Same layers and keys as DVO']);
        assert.ok(keys.length > 0 && keys.every(key => key.line === 'Switches to DVP (was DVO)'), keys.map(key => key.line).join('; '));
        // Mixed: the AI tag says which parts the AI touched.
        assert.deepEqual([gone.aiTagged, keys[0].aiTagged], [true, false]);
        assert.ok(rename.rows.every(item => !item.change));
    });

    it('names what changed about a keymap, and leaves differences untagged in an all-AI change', () => {
        const result = list(json => {
            json.keymaps.find(keymap => keymap.abbreviation === 'QWR')!.name = 'Work';
            const keymap = json.keymaps.find(item => item.abbreviation === 'QWR')!;
            keymap.layers = keymap.layers.filter(layer => layer.id !== 'mouse');
            for (const layer of keymap.layers) {
                for (const module of layer.modules) {
                    module.keyActions = module.keyActions.map(action => action?.layer === 'mouse' ? { keyActionType: 'none' } : action);
                }
            }
        }, ['other:keymaps.QWR']);
        const rows = every(result.areas[0].rows);
        assert.ok(rows.some(row => row.title === 'Name' && row.line === 'QWERTY for PC → Work' && row.aiTagged && !row.aiMixed));
        const layer = rows.find(row => row.title === 'Mouse layer')!;
        assert.ok(layer.rows.every(row => !row.aiTagged));
    });

    it('files settings by area and keeps one no area claims', () => {
        const result = list(json => {
            json.mouseMoveBaseSpeed = 40;
            json.doubletapTimeout = 300;
            json.keyBacklightBrightness = 80;
            json.deviceName = 'Mine';
        });
        assert.deepEqual(result.areas.map(area => area.title), ['Lighting', 'Typing behavior', 'Mouse key speed', 'Configuration']);
        assert.equal(settingArea('somethingNew'), 'configuration');
    });

    it('says which keymap a needed key is in', () => {
        const result = list(json => {
            json.keymaps = json.keymaps.filter(keymap => keymap.abbreviation !== 'QWR');
            json.keymaps[0].isDefault = true;
            for (const keymap of json.keymaps) {
                for (const layer of keymap.layers) {
                    for (const module of layer.modules) {
                        module.keyActions = module.keyActions.map(action => action?.keymapAbbreviation === 'QWR' ? { keyActionType: 'none' } : action);
                    }
                }
            }
        });
        const removed = result.areas[0].rows.find(row => row.title === 'Keymap QWERTY for PC')!;
        assert.ok(removed.needs.length > 2);
        assert.equal(new Set(removed.needs).size, removed.needs.length);
        assert.ok(removed.needs.every(title => title === 'Default keymap' || / › Fn › /.test(title)), removed.needs.join('; '));
    });

    it('pictures a removed layer as it is on the keyboard, and a new one as it will be', () => {
        const removed = list(json => {
            const keymap = json.keymaps.find(item => item.abbreviation === 'QWR')!;
            keymap.layers = keymap.layers.filter(layer => layer.id !== 'mouse');
            for (const layer of keymap.layers) {
                for (const module of layer.modules) {
                    module.keyActions = module.keyActions.map(action => action?.layer === 'mouse' ? { keyActionType: 'none' } : action);
                }
            }
        });
        const gone = removed.areas[0].rows[0].rows[0].picture!;
        assert.deepEqual([gone.keymap, gone.layer, gone.side], ['QWR', 'mouse', 'keyboard']);
        assert.ok(gone.marks.length > 10 && gone.marks.every(item => item.mark === 'removed'));
        assert.ok(gone.places.length > 1, 'the keys that switched to it are on other layers');

        const added = list(json => {
            const keymap = json.keymaps.find(item => item.abbreviation === 'QWR')!;
            const copy = structuredClone(keymap.layers.find(layer => layer.id === 'fn')!);
            copy.id = 'fn3';
            keymap.layers.push(copy);
        });
        const made = added.areas[0].rows[0].rows[0].picture!;
        assert.deepEqual([made.layer, made.side, made.places.length], ['fn3', 'agent', 1]);
        assert.ok(made.marks.length > 10 && made.marks.every(item => item.mark === 'added'));
    });

    it('pictures a new keymap on every layer, in its own order, starting on Base', () => {
        const result = list(json => {
            const copy = structuredClone(json.keymaps.find(item => item.abbreviation === 'QWR')!);
            copy.abbreviation = 'NEW';
            copy.name = 'New one';
            json.keymaps.push(copy);
        });
        const row = result.areas.flatMap(area => every(area.rows)).find(item => item.picture?.keymap === 'NEW')!;
        const picture = row.picture!;
        const layers = picture.places.map(place => place.layer);
        assert.equal(picture.layer, 'base');
        assert.ok(layers.length > 2, layers.join());
        assert.ok(picture.places.every(place => place.keymapName === 'New one' && place.side === 'agent'));
        assert.equal(layers[0], 'base');
        assert.ok(layers.indexOf('mouse') < layers.indexOf('fn'), 'in the order of Agent\'s layer bar');
    });

    it('pictures a renamed keymap by the keys that switch to it, in each keymap', () => {
        const result = list(json => {
            const keymap = json.keymaps.find(item => item.abbreviation === 'DVO')!;
            keymap.abbreviation = 'DVP';
            for (const other of json.keymaps) {
                for (const layer of other.layers) {
                    for (const module of layer.modules) {
                        module.keyActions = module.keyActions.map(action => action?.keymapAbbreviation === 'DVO' ? { ...action, keymapAbbreviation: 'DVP' } : action);
                    }
                }
            }
        });
        const picture = result.areas.flatMap(area => every(area.rows)).find(item => item.picture && item.picture.places.length > 1)!.picture!;
        const keymaps = new Set(picture.places.map(place => place.keymap));
        assert.ok(keymaps.size > 1, [...keymaps].join());
        assert.ok(picture.places.every(place => place.marks.every(mark => mark.mark === 'changed')));
    });

    it('pictures a key change on its layer, a played macro on its keys, and a setting not at all', () => {
        const result = list(json => {
            base(json)[1] = { keyActionType: 'keystroke', type: 'basic', scancode: 4 };
            json.macros[0].macroActions = [];
            json.doubletapTimeout = 300;
        });
        const rows = result.areas.flatMap(area => every(area.rows));
        const key = rows.find(row => row.title.startsWith('Base › '))!.picture!;
        assert.deepEqual([key.layer, key.side, key.marks], ['base', 'agent', [{ moduleId: 0, keyId: 1, mark: 'changed' }]]);
        const macro = rows.find(row => row.title.startsWith('Macro '))!;
        assert.ok(!macro.picture || macro.picture.marks.every(item => item.mark === 'uses'));
        assert.equal(rows.find(row => row.title === 'Doubletap timeout')?.picture, undefined);
    });

    it('flags a layer deleted while keys still switch to it: Deletes on the change, Dead key on those keys', () => {
        const result = list(json => {
            const keymap = json.keymaps.find(item => item.abbreviation === 'QWR')!;
            keymap.layers = keymap.layers.filter(layer => layer.id !== 'mouse');
        });
        const rows = result.areas.flatMap(area => every(area.rows));
        const layer = rows.find(row => row.title === 'Mouse layer')!;
        assert.ok(layer.riskFlags.includes('deletes') && layer.riskFlags.includes('deadKey'), layer.riskFlags.join());
        assert.match(layer.flagNotes.deletes!, /^Deletes the Mouse layer of QWERTY for PC\.$/);
        assert.match(layer.flagNotes.deadKey!, /points to the Mouse layer of QWERTY for PC, which won't be there\./);
        // Both are about the change, not its keys: the keys inside carry neither.
        assert.ok(layer.rows.every(item => !item.riskFlags.includes('deletes') && !item.riskFlags.includes('deadKey')));
    });

    it('flags a deleted macro, but not a renamed one', () => {
        const deleted = list(json => {
            json.macros = json.macros.filter((_, index) => index !== json.macros.length - 1);
        });
        const name = factory().macros.at(-1)!.name;
        const gone = deleted.areas.flatMap(area => every(area.rows)).find(row => row.riskFlags.includes('deletes'));
        assert.equal(gone?.flagNotes.deletes, `Deletes the macro “${name}”.`);

        const renamed = list(json => {
            json.macros[0].name = 'Renamed';
        });
        assert.ok(renamed.areas.flatMap(area => every(area.rows)).every(row => !row.riskFlags.includes('deletes')));
    });

    it('flags what nothing leads to: a new keymap, layer or macro', () => {
        const result = list(json => {
            const qwr = json.keymaps.find(item => item.abbreviation === 'QWR')!;
            json.keymaps.push({ ...structuredClone(qwr), abbreviation: 'NEW', name: 'New one', isDefault: false } as typeof qwr);
            const fn3 = structuredClone(qwr.layers.find(layer => layer.id === 'fn')!);
            fn3.id = 'fn3';
            qwr.layers.push(fn3);
            json.macros.push({ name: 'Lonely', isLooped: false, isPrivate: false, macroActions: [{ macroActionType: 'text', text: 'hi' }] });
        });
        const notes = result.areas.flatMap(area => every(area.rows)).map(row => row.flagNotes.unreachable).filter(Boolean);
        assert.ok(notes.some(note => /switches to New one, and it isn't the default keymap/.test(note!)), notes.join(' | '));
        assert.ok(notes.some(note => /No key switches to the Fn3 layer of QWERTY for PC/.test(note!)), notes.join(' | '));
        assert.ok(notes.some(note => /starts “Lonely”/.test(note!)), notes.join(' | '));
    });

    it('flags a macro an event macro calls as Auto-run, and doesn\'t call it unreachable', () => {
        const result = list(json => {
            json.macros.push({ name: 'Helper', isLooped: false, isPrivate: false, macroActions: [{ macroActionType: 'text', text: 'hi' }] });
            json.macros.push({ name: '$onInit', isLooped: false, isPrivate: false, macroActions: [{ macroActionType: 'command', command: 'call Helper' }] });
        });
        const helper = result.areas.flatMap(area => every(area.rows)).find(row => /Helper/.test(row.title) && !row.holds)!;
        assert.ok(helper.riskFlags.includes('runsWithoutKeyPress'), helper.riskFlags.join());
        assert.ok(!helper.riskFlags.includes('unreachable'));
        assert.equal(helper.flagNotes.runsWithoutKeyPress, 'An event macro starts “Helper”.');
    });

    it('covers every difference', () => {
        const result = list(json => {
            base(json)[1] = { keyActionType: 'keystroke', type: 'basic', scancode: 4 };
            json.macros.push({ name: 'Zzz', isLooped: false, isPrivate: false, macroActions: [] });
            json.deviceName = 'Mine';
        });
        const shown = new Set(result.areas.flatMap(area => every(area.rows)).flatMap(row => row.diffIds));
        assert.equal(shown.size, result.differences);
    });

    it('claims every setting the configuration has for an area, but the device name', () => {
        const unclaimed = Object.keys(factory()).filter(field => settingArea(field) === 'configuration')
            .filter(field => !['keymaps', 'macros', 'moduleConfigurations'].includes(field) && !field.startsWith('userConfig') && !field.startsWith('lastSave'));
        assert.deepEqual(unclaimed, ['deviceName']);
    });

    describe('LED settings pictures', () => {
        const only = (result: ReturnType<typeof list>, field: string) =>
            every(result.areas.flatMap(area => area.rows)).find(row => row.change && row.unitIds.some(id => id.endsWith(field)))!;

        it('picks a key\'s colour the way the firmware does', () => {
            assert.equal(ledColour({ keyActionType: 'keystroke', scancode: 4 }), 'scancode');
            assert.equal(ledColour({ keyActionType: 'keystroke', modifierMask: 2 }), 'modifier');
            assert.equal(ledColour({ keyActionType: 'keystroke', scancode: 4, modifierMask: 8 }), 'shortcut');
            assert.equal(ledColour({ keyActionType: 'switchLayer', layer: 'fn' }), 'switchLayer');
            assert.equal(ledColour({ keyActionType: 'connections' }), 'device');
            assert.equal(ledColour(null), 'noneAction');
        });

        it('lights a functional colour\'s keys in the default keymap, in its new colour, the rest dim', () => {
            const row = only(list(json => {
                json.backlightingMode = 'FunctionalBacklighting';
                json.backlightingModifierColor = { r: 255, g: 120, b: 0 };
            }), 'backlightingModifierColor');
            const picture = row.picture!;
            const keymap = (factory().keymaps.find(item => (item as { isDefault?: boolean }).isDefault) ?? factory().keymaps[0]).abbreviation;
            assert.equal(picture.keymap, keymap);
            assert.equal(picture.layer, 'base');
            assert.ok(picture.marks.length > 0);
            const lit = new Map(picture.lighting!.fills.map(fill => [`${fill.moduleId}/${fill.keyId}`, fill.colour]));
            for (const mark of picture.marks) {
                assert.equal(lit.get(`${mark.moduleId}/${mark.keyId}`), '#ff7800');
            }
            assert.equal(picture.lighting!.dimOthers, true);
            assert.equal(picture.lighting!.note, undefined);
        });

        it('says when the keyboard is not in functional backlighting', () => {
            const row = only(list(json => {
                json.backlightingMode = 'PerKeyBacklighting';
                json.backlightingMacroColor = { r: 1, g: 2, b: 3 };
            }), 'backlightingMacroColor');
            const picture = row.picture!;
            assert.match(picture.lighting!.note ?? '', /per-key backlighting/);
        });

        it('draws the board as bright as the key backlight', () => {
            const row = only(list(json => {
                json.backlightingMode = 'FunctionalBacklighting';
                json.keyBacklightBrightness = 40;
            }), 'keyBacklightBrightness');
            assert.equal(row.picture!.lighting!.brightness, 40);
            assert.equal(row.picture!.marks.length, 0);
        });

        it('says a colour change with swatches and plain names', () => {
            const row = only(list(json => {
                json.backlightingModifierColor = { r: 255, g: 120, b: 0 };
            }), 'backlightingModifierColor');
            assert.deepEqual(row.colours?.after, { hex: '#ff7800', name: 'orange', rgb: 'Red 255, green 120, blue 0' });
            assert.equal(row.colours?.before.name, colourName(factory().backlightingModifierColor as { r: number; g: number; b: number }));
        });

        it('names colours plainly', () => {
            const cases: Array<[number, number, number, string]> = [
                [0, 0, 0, 'off (black)'], [255, 255, 255, 'white'], [128, 128, 128, 'grey'], [255, 0, 0, 'red'],
                [255, 120, 0, 'orange'], [255, 255, 0, 'yellow'], [0, 255, 0, 'green'], [0, 255, 255, 'cyan'],
                [0, 0, 255, 'blue'], [140, 0, 255, 'purple'], [255, 0, 255, 'pink'], [0, 0, 90, 'dark blue'],
                [255, 136, 68, 'orange'], [255, 180, 200, 'pink'], [180, 200, 255, 'light blue'],
            ];
            for (const [r, g, b, name] of cases) {
                assert.equal(colourName({ r, g, b }), name, `${r} ${g} ${b}`);
            }
        });

        it('leaves timeouts and the display to words', () => {
            const row = only(list(json => {
                json.keyBacklightFadeOutTimeout = 600;
            }), 'keyBacklightFadeOutTimeout');
            assert.equal(row.picture, undefined);
        });
    });
});
