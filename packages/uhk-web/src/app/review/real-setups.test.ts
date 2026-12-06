import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';

import { UhkBuffer, UserConfiguration } from 'uhk-common';

import { diffUserConfiguration, type UserConfigurationJson as Json } from '../mcp/config-diff.js';
import { findChangeUnits, withDependents } from './change-units.js';
import { composeConfiguration, discardUnits } from './compose.js';

/*
 * The engine on real saved setups: Agent's history of saves (one .bin per save). Skipped unless UHK_SAVED_SETUPS names
 * that folder, e.g. "~/Library/Application Support/Electron/user-configs/<serial>". Pairs of saves stand in for
 * "keyboard" and "Agent"; for each, several selections are built and checked to change only what they list.
 */

const folder = process.env['UHK_SAVED_SETUPS'];

const normalize = (json: Json) => new UserConfiguration().fromJsonObject(structuredClone(json)).toJsonObject() as Json;
const differences = (first: Json, second: Json) => diffUserConfiguration(first, second).map(entry => entry.id).sort();

/** Without key colours, for comparing when colours appear or go altogether. */
function withoutColours(json: Json): Json {
    const copy = structuredClone(json);
    for (const keymap of copy.keymaps) {
        for (const layer of keymap.layers) {
            for (const module of layer.modules) {
                module.keyActions = module.keyActions.map(action => {
                    const rest = { ...action };
                    delete rest.r;
                    delete rest.g;
                    delete rest.b;
                    return rest;
                });
            }
        }
    }
    return copy;
}

function read(dir: string, file: string): Json {
    const config = new UserConfiguration();
    config.fromBinary(UhkBuffer.fromArray([...readFileSync(join(dir, file))]));
    return normalize(config.toJsonObject() as Json);
}

it('builds any selection of real saved setups as listed', { skip: !folder && 'UHK_SAVED_SETUPS is not set' }, () => {
    const configs: Array<[string, Json]> = [];
    for (const file of readdirSync(folder!).filter(name => name.endsWith('.bin')).sort()) {
        try {
            configs.push([file.slice(0, 15), read(folder!, file)]);
        } catch {
            // Saved by an Agent too old for this one to read.
        }
    }
    assert.ok(configs.length > 1, 'needs at least two saves');
    const last = configs.length - 1;
    const pairs: Array<[number, number]> = [];
    for (let i = 1; i <= last; i += 1) {
        pairs.push([i - 1, i]);
    }
    for (let i = 0; i < last; i += 9) {
        pairs.push([i, last], [last, i]);
    }

    let seed = 11;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const failures: string[] = [];
    let builds = 0;
    for (const [from, to] of pairs) {
        const [baseline, current] = [configs[from][1], configs[to][1]];
        const label = `${configs[from][0]} > ${configs[to][0]}`;
        try {
            const changes = findChangeUnits(baseline, current);
            const input = { baseline, current, changes };
            const all = changes.units.map(unit => unit.id);
            const selections = [all, [], ...all.slice(0, 6).map(id => [id]), ...Array.from({ length: 4 }, () => all.filter(() => random() < 0.5))];
            for (const selection of selections) {
                const { config, kept } = composeConfiguration(input, selection);
                builds += 1;
                const listed = new Set(changes.units.filter(unit => kept.has(unit.id)).flatMap(unit => unit.diffIds));
                const result = config.toJsonObject() as Json;
                const [first, second] = kept.has('keyColours') ? [withoutColours(baseline), withoutColours(result)] : [baseline, result];
                assert.deepEqual(differences(first, second).filter(id => !listed.has(id)), [], `keeping ${selection.join(', ')}`);
            }
            for (const id of all.slice(0, 4)) {
                // Discarding puts back only what goes with it.
                const { config } = discardUnits(input, [id]);
                builds += 1;
                const dropped = withDependents(changes, [id]);
                const allowed = new Set(changes.units.filter(unit => dropped.has(unit.id)).flatMap(unit => unit.diffIds));
                const result = config.toJsonObject() as Json;
                const [first, second] = dropped.has('keyColours') ? [withoutColours(current), withoutColours(result)] : [current, result];
                assert.deepEqual(differences(first, second).filter(item => !allowed.has(item)), [], `discarding ${id}`);
            }
        } catch (error) {
            failures.push(`${label}: ${(error as Error).message.slice(0, 300)}`);
        }
    }
    console.log(`${configs.length} setups, ${pairs.length} pairs, ${builds} builds, ${failures.length} failures`);
    assert.deepEqual(failures, []);
});
