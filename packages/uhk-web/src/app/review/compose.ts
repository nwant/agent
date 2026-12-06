import { defaultRgbColor, UhkBuffer, UserConfiguration } from 'uhk-common';

import type { KeyActionJson, UserConfigurationJson } from '../mcp/config-diff.js';
import {
    colourOf, defaultKeymap, exists, findChangeUnits, keymapDetails, nameMacros, pointers, ReviewUnavailableError, stableJson, withDependents,
    withNeeds, withoutColour, type ChangeUnits,
} from './change-units.js';

/*
 * The one thing that writes: build the configuration that has these changes in it, and not those. Saving a selection
 * keeps the chosen units; discarding keeps all the others. What it builds is checked before it is handed out, and it
 * throws rather than give back anything that would load differently from what was asked.
 */

export interface ComposeInput {
    /** What is on the keyboard, in the serializer's JSON shape. */
    baseline: UserConfigurationJson;
    /** What is in Agent, in the same shape. */
    current: UserConfigurationJson;
    /** findChangeUnits(baseline, current). */
    changes: ChangeUnits;
}

export interface Composed {
    config: UserConfiguration;
    /** The units the configuration has: the ones asked for and what they need. */
    kept: Set<string>;
}

type KeymapJson = UserConfigurationJson['keymaps'][number];
type LayerJson = KeymapJson['layers'][number];
type ModuleJson = LayerJson['modules'][number];

interface Build {
    /** Both sides with their macros named. */
    before: UserConfigurationJson;
    after: UserConfigurationJson;
    atoms: Set<string>;
    keptAtoms: Set<string>;
    /** Whether the result stores a colour for every key. */
    colours: boolean;
    coloursMove: boolean;
}

/** The side to take something from: Agent's when its atom is kept (or nothing differs), the keyboard's otherwise. */
function chosen<T>({ atoms, keptAtoms }: Build, atomId: string, [before, after]: [T, T]): T {
    return !atoms.has(atomId) || keptAtoms.has(atomId) ? after : before;
}

/** Both lists' names in one order: the keyboard's, with Agent's new ones after the one they follow there. */
function mergeOrder<T>(before: T[], after: T[]): T[] {
    const result = [...before];
    after.forEach((item, i) => {
        if (!result.includes(item)) {
            result.splice(i ? result.indexOf(after[i - 1]) + 1 : 0, 0, item);
        }
    });
    return result;
}

const present = <T>(item: T | undefined): item is T => item !== undefined;

function coloured(build: Build, action: KeyActionJson, colour: Record<string, number> | undefined): KeyActionJson {
    if (!action) {
        return action;
    }
    return build.colours ? { ...withoutColour(action), ...(colour ?? defaultRgbColor()) } : withoutColour(action);
}

/** A keymap, layer or module taken whole from one side, with colours as the result stores them. */
function wholeModule(build: Build, module: ModuleJson): ModuleJson {
    return { ...module, keyActions: module.keyActions.map(action => coloured(build, action, colourOf(action))) };
}

function wholeLayer(build: Build, layer: LayerJson): LayerJson {
    return { ...layer, modules: layer.modules.map(module => wholeModule(build, module)) };
}

function buildModule(build: Build, path: string, [before, after]: [ModuleJson | undefined, ModuleJson | undefined]): ModuleJson | undefined {
    if (build.atoms.has(`module:${path}`) || !before || !after) {
        const side = chosen(build, `module:${path}`, [before, after]);
        return side && wholeModule(build, side);
    }
    const keyActions = before.keyActions.map((first, keyId) => {
        const second = after.keyActions[keyId];
        const key = `${path}/${keyId}`;
        const action = chosen(build, `key:${key}`, [first, second]);
        // When colours appear or go altogether, they come from whichever side stores them as the result does.
        const source = build.coloursMove
            ? (build.colours === !!build.after.perKeyRgbPresent ? second : first)
            : chosen(build, `colour:${key}`, [first, second]);
        return coloured(build, action, colourOf(source));
    });
    return { ...after, keyActions };
}

function buildLayer(build: Build, path: string, [before, after]: [LayerJson | undefined, LayerJson | undefined]): LayerJson | undefined {
    if (!before || !after) {
        const side = chosen(build, `layer:${path}`, [before, after]);
        return side && wholeLayer(build, side);
    }
    const modules = mergeOrder(before.modules.map(item => item.id), after.modules.map(item => item.id))
        .map(id => buildModule(build, `${path}/${id}`, [before.modules.find(item => item.id === id), after.modules.find(item => item.id === id)]))
        .filter(present);
    return { ...after, modules };
}

function buildKeymap(build: Build, abbreviation: string): KeymapJson | undefined {
    const [before, after] = [build.before, build.after].map(config => config.keymaps.find(item => item.abbreviation === abbreviation));
    if (!before || !after) {
        const side = chosen(build, `keymap:${abbreviation}`, [before, after]);
        return side && { ...side, layers: side.layers.map(layer => wholeLayer(build, layer)) };
    }
    const details = chosen(build, `keymapInfo:${abbreviation}`, [keymapDetails(before), keymapDetails(after)]);
    const layers = mergeOrder(before.layers.map(item => item.id), after.layers.map(item => item.id))
        .map(id => buildLayer(build, `${abbreviation}/${id}`, [before.layers.find(item => item.id === id), after.layers.find(item => item.id === id)]))
        .filter(present);
    return { ...details, abbreviation, layers } as KeymapJson;
}

function buildKeymaps(build: Build): KeymapJson[] {
    const { before, after } = build;
    const defaultAbbreviation = chosen(build, 'default', [defaultKeymap(before), defaultKeymap(after)]);
    return mergeOrder(before.keymaps.map(item => item.abbreviation), after.keymaps.map(item => item.abbreviation))
        .map(abbreviation => buildKeymap(build, abbreviation))
        .filter(present)
        .map(keymap => ({ ...keymap, isDefault: keymap.abbreviation === defaultAbbreviation }));
}

function buildMacros(build: Build): UserConfigurationJson['macros'] {
    const { before, after } = build;
    return mergeOrder(before.macros.map(item => item.name), after.macros.map(item => item.name))
        .map(name => chosen(build, `macro:${name}`, [before.macros.find(item => item.name === name), after.macros.find(item => item.name === name)]))
        .filter(present);
}

function buildModuleSettings(build: Build): unknown[] {
    const [before, after] = [build.before, build.after].map(config => (config.moduleConfigurations ?? []) as Array<{ id: string }>);
    return mergeOrder(before.map(item => item.id), after.map(item => item.id))
        .map(id => chosen(build, `moduleSettings:${id}`, [before.find(item => item.id === id), after.find(item => item.id === id)]))
        .filter(present);
}

function buildJson(build: Build): UserConfigurationJson {
    const { before, after } = build;
    const fields = mergeOrder(Object.keys(before), Object.keys(after));
    const settings = Object.fromEntries(fields.map(field => [field, chosen(build, `setting:${field}`, [before[field], after[field]])]));
    const json: UserConfigurationJson = {
        ...settings,
        perKeyRgbPresent: build.colours,
        moduleConfigurations: buildModuleSettings(build),
        keymaps: buildKeymaps(build),
        macros: buildMacros(build),
    };
    return json;
}

/** Keys point at macros by position again. */
function numberMacros(config: UserConfigurationJson): UserConfigurationJson {
    const copy = structuredClone(config);
    for (const keymap of copy.keymaps) {
        for (const layer of keymap.layers) {
            for (const module of layer.modules) {
                module.keyActions = module.keyActions.map(action => {
                    if (!action || !('macroName' in action)) {
                        return action;
                    }
                    const { macroName, ...rest } = action;
                    const macroIndex = copy.macros.findIndex(macro => macro.name === macroName);
                    if (macroIndex < 0) {
                        throw new ReviewUnavailableError(`A key would play the macro ${macroName as string}, which wouldn't be there.`);
                    }
                    return { ...rest, macroIndex };
                });
            }
        }
    }
    return copy;
}

const load = (json: UserConfigurationJson) => new UserConfiguration().fromJsonObject(structuredClone(json));

/** The configuration loads as asked, can be written to a keyboard, and has nothing newly pointing at what isn't there. */
function checked(intended: UserConfigurationJson, build: Build): UserConfiguration {
    const config = load(numberMacros(intended));
    const loaded = nameMacros(config.toJsonObject() as UserConfigurationJson);
    if (stableJson(loaded) !== stableJson(intended)) {
        throw new ReviewUnavailableError('Agent would load this selection differently, so it can\'t be made.');
    }
    // A pointer that was already broken on either side is the user's, not this selection's.
    const alreadyBroken = new Set([build.before, build.after]
        .flatMap(side => pointers(side).filter(pointer => !exists(side, pointer.target)))
        .map(pointer => stableJson(pointer)));
    const broken = pointers(loaded).filter(pointer => !exists(loaded, pointer.target) && !alreadyBroken.has(stableJson(pointer)));
    if (broken.length) {
        throw new ReviewUnavailableError(`This selection would leave something pointing at a missing ${broken[0].target}.`);
    }
    config.toBinary(new UhkBuffer());
    return config;
}

/** The keyboard's configuration with these units from Agent, and everything they need. */
export function composeConfiguration({ baseline, current, changes }: ComposeInput, keep: Iterable<string>): Composed {
    const kept = withNeeds(changes, keep);
    if (!kept.size) {
        return { config: load(baseline), kept };
    }
    if (kept.size === changes.units.length) {
        return { config: load(current), kept };
    }
    const [before, after] = [nameMacros(baseline), nameMacros(current)];
    const atoms = new Set(changes.units.flatMap(unit => unit.atoms.map(atom => atom.id)));
    const keptAtoms = new Set(changes.units.filter(unit => kept.has(unit.id)).flatMap(unit => unit.atoms.map(atom => atom.id)));
    const coloursMove = atoms.has('keyColours');
    const colours = !!(coloursMove && !keptAtoms.has('keyColours') ? before : after).perKeyRgbPresent;
    const build: Build = { before, after, atoms, keptAtoms, colours, coloursMove };
    return { config: checked(buildJson(build), build), kept };
}

/** Agent's configuration with these units, and everything that can't stay without them, put back to the keyboard's. */
export function discardUnits(input: ComposeInput, drop: Iterable<string>): Composed {
    const dropped = withDependents(input.changes, drop);
    return composeConfiguration(input, input.changes.units.map(unit => unit.id).filter(id => !dropped.has(id)));
}

const unique = <T>(items: T[]) => [...new Set(items)];

/**
 * For saves Agent makes by itself, without a Save press: the keyboard's configuration with only the changes to these
 * top-level settings, and what they need. Undefined when nothing is changed but them (the whole configuration is the
 * same thing), or when they can't be taken apart from the rest.
 */
export function settingChangesOnly(baseline: UserConfigurationJson, current: UserConfigurationJson, fields: readonly string[]): UserConfigurationJson | undefined {
    try {
        const changes = findChangeUnits(baseline, current);
        const units = unique(fields.map(field => changes.unitOf.get(`setting:${field}`)).filter(unit => !!unit));
        if (!units.length || units.length >= changes.units.length) {
            return undefined;
        }
        const { config, kept } = composeConfiguration({ baseline, current, changes }, units);
        return kept.size < changes.units.length ? config.toJsonObject() as UserConfigurationJson : undefined;
    } catch (error) {
        if (error instanceof ReviewUnavailableError) {
            return undefined;
        }
        throw error;
    }
}

/** Pairing or removing a host connection (an automatic save) writes only the connection change. */
export function connectionChangesOnly(baseline: UserConfigurationJson, current: UserConfigurationJson): UserConfigurationJson | undefined {
    return settingChangesOnly(baseline, current, ['hostConnections']);
}
