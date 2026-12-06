import { keyActionType, LayerName, SecondaryRoleAction } from 'uhk-common';

import { diffUserConfiguration, resolveMacro, type KeyActionJson, type MacroJson, type UserConfigurationJson } from '../mcp/config-diff.js';
import { readCalls } from '../mcp/event-macro-calls.js';

/*
 * The unsaved changes as units: the smallest pieces that can be kept or dropped on their own, and what each one needs.
 *
 * An atom is one thing that differs between the keyboard and Agent: a key's action, a key's colour, a new or removed
 * layer, a macro, a setting. Some atoms can't be taken apart (a switch-layer key and its copy on the target layer), and
 * some need others (a key that plays a new macro needs the macro). Atoms that need each other make one unit. The
 * difference list (mcp/config-diff.ts) stays the truth: every one of its entries belongs to at least one atom.
 */

export type Existence = 'added' | 'removed';

export type Atom = { id: string; diffIds: string[] } & (
    | { kind: 'keymap'; change: Existence; abbreviation: string }
    | { kind: 'keymapInfo'; abbreviation: string }
    | { kind: 'default'; from: string; to: string }
    | { kind: 'layer'; change: Existence; abbreviation: string; layer: string }
    /** A module's keys in a layer both sides have: only on one side, or with another number of keys. */
    | { kind: 'module'; change: Existence | 'changed'; abbreviation: string; layer: string; moduleId: number }
    | { kind: 'key'; abbreviation: string; layer: string; moduleId: number; keyId: number }
    | { kind: 'colour'; abbreviation: string; layer: string; moduleId: number; keyId: number }
    /** Whether the configuration stores a colour for every key at all. */
    | { kind: 'keyColours'; on: boolean }
    | { kind: 'macro'; change: Existence | 'changed'; name: string }
    | { kind: 'setting'; field: string }
    | { kind: 'moduleSettings'; module: string; change: Existence | 'changed' }
);

/** The biggest thing first: it names a unit that holds several. */
const KIND_ORDER: Atom['kind'][] = [
    'keymap', 'layer', 'module', 'keyColours', 'macro', 'default', 'keymapInfo', 'setting', 'moduleSettings', 'key', 'colour',
];

export interface ChangeUnit {
    /** Its first atom's id: stable while the unit holds that atom. */
    id: string;
    atoms: Atom[];
    diffIds: string[];
    /** Units this one can't be kept without. */
    needs: string[];
}

export interface ChangeUnits {
    units: ChangeUnit[];
    /** Unit id by atom id. */
    unitOf: Map<string, string>;
}

export class ReviewUnavailableError extends Error {}

type KeymapJson = UserConfigurationJson['keymaps'][number];
type LayerJson = KeymapJson['layers'][number];
type ModuleJson = LayerJson['modules'][number];

const BASE = LayerName[LayerName.base];
/** The two halves: a switch-layer key on their base layer has a copy on the layer it switches to. */
const HALVES = [0, 1];

export const COLOUR_FIELDS = ['r', 'g', 'b'] as const;

/** JSON with object keys in order and without undefined, to compare values whoever built them. */
export function stableJson(value: unknown): string {
    return JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([first], [second]) => first < second ? -1 : 1))
        : item);
}

export const sameValue = (first: unknown, second: unknown) => stableJson(first) === stableJson(second);

export function withoutColour(action: KeyActionJson): KeyActionJson {
    if (!action) {
        return action;
    }
    const rest = { ...action };
    COLOUR_FIELDS.forEach(field => delete rest[field]);
    return rest;
}

export function colourOf(action: KeyActionJson): Record<string, number> | undefined {
    return action && typeof action.r === 'number' ? { r: action.r, g: Number(action.g), b: Number(action.b) } : undefined;
}

/** Keys name their macro instead of its position, which differs between two configurations. */
export function nameMacros(config: UserConfigurationJson): UserConfigurationJson {
    const copy = structuredClone(config);
    for (const keymap of copy.keymaps) {
        for (const layer of keymap.layers) {
            for (const module of layer.modules) {
                module.keyActions = module.keyActions.map(action => resolveMacro(action, config.macros));
            }
        }
    }
    return copy;
}

export function keymapDetails(keymap: KeymapJson): Record<string, unknown> {
    const { layers, isDefault, ...details } = keymap;
    return details;
}

export const defaultKeymap = (config: UserConfigurationJson) => config.keymaps.find(keymap => keymap.isDefault)?.abbreviation ?? '';

const findKeymap = (config: UserConfigurationJson, abbreviation: string) => config.keymaps.find(item => item.abbreviation === abbreviation);
const findLayer = (keymap: KeymapJson | undefined, id: string) => keymap?.layers.find(item => item.id === id);
const findModule = (layer: LayerJson | undefined, id: number) => layer?.modules.find(item => item.id === id);

const union = <T>(first: T[], second: T[]) => [...new Set([...first, ...second])];

// ---------------------------------------------------------------------------------------------
// Atoms

/** What the atoms are read from: both sides with their macros named, and the difference list's ids. */
interface Sides {
    baseline: UserConfigurationJson;
    current: UserConfigurationJson;
    diffIds: string[];
    /** Colours appear or disappear altogether, rather than change key by key. */
    coloursMove: boolean;
}

const under = ({ diffIds }: Sides, prefix: string) => diffIds.filter(id => id.startsWith(prefix));

function keymapAtoms(sides: Sides): Atom[] {
    const { baseline, current, diffIds } = sides;
    const atoms: Atom[] = [];
    for (const abbreviation of union(baseline.keymaps.map(item => item.abbreviation), current.keymaps.map(item => item.abbreviation))) {
        const [before, after] = [findKeymap(baseline, abbreviation), findKeymap(current, abbreviation)];
        if (!before || !after) {
            const change: Existence = after ? 'added' : 'removed';
            atoms.push({ id: `keymap:${abbreviation}`, kind: 'keymap', change, abbreviation, diffIds: [`keymap:${abbreviation}`] });
            continue;
        }
        if (!sameValue(keymapDetails(before), keymapDetails(after))) {
            atoms.push({ id: `keymapInfo:${abbreviation}`, kind: 'keymapInfo', abbreviation, diffIds: [`other:keymaps.${abbreviation}`] });
        }
        for (const layer of union(before.layers.map(item => item.id), after.layers.map(item => item.id))) {
            const [first, second] = [findLayer(before, layer), findLayer(after, layer)];
            const path = `${abbreviation}/${layer}`;
            if (!first || !second) {
                const change: Existence = second ? 'added' : 'removed';
                atoms.push({ id: `layer:${path}`, kind: 'layer', change, abbreviation, layer, diffIds: under(sides, `key:${path}/`) });
                continue;
            }
            for (const moduleId of union(first.modules.map(item => item.id), second.modules.map(item => item.id))) {
                atoms.push(...moduleAtoms(sides, { abbreviation, layer, moduleId }, [findModule(first, moduleId), findModule(second, moduleId)]));
            }
        }
    }
    const [from, to] = [defaultKeymap(baseline), defaultKeymap(current)];
    if (from !== to) {
        const changed = [from, to].map(abbreviation => `other:keymaps.${abbreviation}`).filter(id => diffIds.includes(id));
        atoms.push({ id: 'default', kind: 'default', from, to, diffIds: changed });
    }
    return atoms;
}

function moduleAtoms(
    sides: Sides, { abbreviation, layer, moduleId }: Omit<Where, 'keyId'>, [before, after]: Array<ModuleJson | undefined>,
): Atom[] {
    const path = `${abbreviation}/${layer}/${moduleId}`;
    if (!before || !after || before.keyActions.length !== after.keyActions.length) {
        const change = !before ? 'added' : !after ? 'removed' : 'changed';
        return [{ id: `module:${path}`, kind: 'module', change, abbreviation, layer, moduleId, diffIds: under(sides, `key:${path}/`) }];
    }
    return before.keyActions.flatMap((action, keyId): Atom[] => {
        const other = after.keyActions[keyId];
        const at = { abbreviation, layer, moduleId, keyId, diffIds: [`key:${path}/${keyId}`] };
        const atoms: Atom[] = [];
        if (!sameValue(withoutColour(action), withoutColour(other))) {
            atoms.push({ id: `key:${path}/${keyId}`, kind: 'key', ...at });
        }
        // While colours appear or disappear altogether, they are one atom (keyColours).
        if (!sides.coloursMove && !sameValue(colourOf(action), colourOf(other))) {
            atoms.push({ id: `colour:${path}/${keyId}`, kind: 'colour', ...at });
        }
        return atoms;
    });
}

function macroAtoms(baseline: UserConfigurationJson, current: UserConfigurationJson): Atom[] {
    return union(baseline.macros.map(item => item.name), current.macros.map(item => item.name)).flatMap((name): Atom[] => {
        const before = baseline.macros.find(item => item.name === name);
        const after = current.macros.find(item => item.name === name);
        if (sameValue(before, after)) {
            return [];
        }
        const change = !before ? 'added' : !after ? 'removed' : 'changed';
        return [{ id: `macro:${name}`, kind: 'macro', change, name, diffIds: [`macro:${name}`] }];
    });
}

interface ModuleSettingsJson { id: string }

function settingAtoms({ baseline, current, diffIds }: Sides): Atom[] {
    return diffIds.filter(id => id.startsWith('other:') && !id.startsWith('other:keymaps.')).flatMap((id): Atom[] => {
        const field = id.slice('other:'.length);
        if (field === 'perKeyRgbPresent') {
            return [];
        }
        if (field !== 'moduleConfigurations') {
            return [{ id: `setting:${field}`, kind: 'setting', field, diffIds: [id] }];
        }
        const [before, after] = [baseline[field], current[field]].map(value => (value ?? []) as ModuleSettingsJson[]);
        return union(before.map(item => item.id), after.map(item => item.id)).flatMap((module): Atom[] => {
            const [first, second] = [before.find(item => item.id === module), after.find(item => item.id === module)];
            if (sameValue(first, second)) {
                return [];
            }
            const change = !first ? 'added' : !second ? 'removed' : 'changed';
            return [{ id: `moduleSettings:${module}`, kind: 'moduleSettings', module, change, diffIds: [id] }];
        });
    });
}

/** The one atom for colours appearing or going, with every key difference that is (also) about that. */
function keyColoursAtom({ current, diffIds }: Sides, atoms: Atom[]): Atom {
    const whole = new Set(atoms.filter(atom => atom.kind === 'layer' || atom.kind === 'module').flatMap(atom => atom.diffIds));
    return {
        id: 'keyColours', kind: 'keyColours', on: !!current.perKeyRgbPresent,
        diffIds: ['other:perKeyRgbPresent', ...diffIds.filter(id => id.startsWith('key:') && !whole.has(id))],
    };
}

// ---------------------------------------------------------------------------------------------
// What a configuration points at

interface Where {
    abbreviation: string;
    layer: string;
    moduleId: number;
    keyId: number;
}

type Pointer = { target: string } & ({ key: Where } | { macro: string });

const LAYER_ROLES = new Set(Object.keys(SecondaryRoleAction).filter(name => typeof LayerName[name as keyof typeof LayerName] === 'number'));

/** What a key needs to exist: `layer:QWM/fn2`, `keymap:QWR`, `macro:Name`, `host:3`. The action names its macro. */
export function keyTargets(action: KeyActionJson, abbreviation: string): string[] {
    switch (action?.keyActionType) {
        case keyActionType.SwitchLayerAction:
            return [`layer:${abbreviation}/${action.layer as string}`];
        case keyActionType.SwitchKeymapAction:
            return [`keymap:${action.keymapAbbreviation as string}`];
        case keyActionType.PlayMacroAction:
            return [`macro:${action.macroName as string}`];
        case keyActionType.ConnectionsAction:
            return typeof action.hostConnectionId === 'number' ? [`host:${action.hostConnectionId}`] : [];
        case keyActionType.KeystrokeAction:
            return typeof action.secondaryRoleAction === 'string' && LAYER_ROLES.has(action.secondaryRoleAction)
                ? [`layer:${abbreviation}/${action.secondaryRoleAction}`]
                : [];
        default:
            return [];
    }
}

/** Every pointer in a configuration whose keys name their macros. */
export function pointers(config: UserConfigurationJson): Pointer[] {
    const keys = config.keymaps.flatMap(({ abbreviation, layers }) => layers.flatMap(layer => layer.modules.flatMap(module =>
        module.keyActions.flatMap((action, keyId) => keyTargets(action, abbreviation)
            .map(target => ({ target, key: { abbreviation, layer: layer.id, moduleId: module.id, keyId } }))))));
    const calls = config.macros.flatMap(macro => [...readCalls(macro as MacroJson).names]
        .map(name => ({ target: `macro:${name}`, macro: macro.name })));
    return [...keys, ...calls];
}

export function exists(config: UserConfigurationJson, target: string): boolean {
    const at = target.indexOf(':');
    const [kind, name] = [target.slice(0, at), target.slice(at + 1)];
    switch (kind) {
        case 'keymap':
            return !!findKeymap(config, name);
        case 'layer': {
            const slash = name.lastIndexOf('/');
            return !!findLayer(findKeymap(config, name.slice(0, slash)), name.slice(slash + 1));
        }
        case 'macro':
            return config.macros.some(macro => macro.name === name);
        case 'host': {
            const host = (config.hostConnections as Array<{ type: string }> | undefined)?.[Number(name)];
            return !!host && host.type !== 'Empty';
        }
        default:
            return false;
    }
}

// ---------------------------------------------------------------------------------------------
// What goes with what

interface Links {
    /** `from` can't be kept without `to`. */
    needs(from: Atom | undefined, to: Atom | undefined): void;
    /** Neither can be kept without the other. */
    together(atoms: Atom[]): void;
}

/** The atom that changes the key at this place, whichever way: its keymap, layer, module or the key itself. */
function atomAt(byId: Map<string, Atom>, { abbreviation, layer, moduleId, keyId }: Where): Atom | undefined {
    return byId.get(`keymap:${abbreviation}`) ?? byId.get(`layer:${abbreviation}/${layer}`)
        ?? byId.get(`module:${abbreviation}/${layer}/${moduleId}`) ?? byId.get(`key:${abbreviation}/${layer}/${moduleId}/${keyId}`);
}

function creatorOrRemover(byId: Map<string, Atom>, target: string): Atom | undefined {
    if (target.startsWith('host:')) {
        return byId.get('setting:hostConnections');
    }
    // A layer comes and goes with its keymap.
    const keymap = target.startsWith('layer:') ? byId.get(`keymap:${target.slice('layer:'.length, target.lastIndexOf('/'))}`) : undefined;
    return byId.get(target) ?? keymap;
}

function linkPointers(baseline: UserConfigurationJson, current: UserConfigurationJson, byId: Map<string, Atom>, links: Links): void {
    const holder = (pointer: Pointer) => 'key' in pointer ? atomAt(byId, pointer.key) : byId.get(`macro:${pointer.macro}`);
    // Keeping something that points at a new target needs the target.
    for (const pointer of pointers(current)) {
        if (exists(current, pointer.target) && !exists(baseline, pointer.target)) {
            links.needs(holder(pointer), creatorOrRemover(byId, pointer.target));
        }
    }
    // Removing a target needs whatever pointed at it to change too.
    for (const pointer of pointers(baseline)) {
        if (exists(baseline, pointer.target) && !exists(current, pointer.target)) {
            links.needs(creatorOrRemover(byId, pointer.target), holder(pointer));
        }
    }
}

/**
 * Agent copies a half's base-layer switch-layer key onto the layer it switches to, and undoes any other switch-layer key
 * above the base when it loads a configuration. So the changes at one such place are one piece.
 */
function linkSwitchPlaces(sides: UserConfigurationJson[], byId: Map<string, Atom>, links: Links): void {
    const isSwitch = (action: KeyActionJson | undefined) => action?.keyActionType === keyActionType.SwitchLayerAction;
    const places = new Map<string, Atom[]>();
    for (const config of sides) {
        for (const keymap of config.keymaps) {
            for (const module of findLayer(keymap, BASE)?.modules.filter(item => HALVES.includes(item.id)) ?? []) {
                module.keyActions.forEach((action, keyId) => {
                    if (isSwitch(action)) {
                        places.set(`${keymap.abbreviation}/${module.id}/${keyId}`, []);
                    }
                });
            }
        }
    }
    for (const config of sides) {
        for (const keymap of config.keymaps) {
            for (const layer of keymap.layers) {
                for (const module of layer.modules) {
                    module.keyActions.forEach((action, keyId) => {
                        const atoms = places.get(`${keymap.abbreviation}/${module.id}/${keyId}`);
                        if (!atoms || !(layer.id === BASE || isSwitch(action))) {
                            return;
                        }
                        const atom = atomAt(byId, { abbreviation: keymap.abbreviation, layer: layer.id, moduleId: module.id, keyId });
                        // A whole keymap is one atom already.
                        if (atom && atom.kind !== 'keymap') {
                            atoms.push(atom);
                        }
                    });
                }
            }
        }
    }
    places.forEach(atoms => links.together(atoms));
}

/** A removal and an addition that look like one rename are kept or dropped together. */
function linkRenames(baseline: UserConfigurationJson, current: UserConfigurationJson, atoms: Atom[], links: Links): void {
    const pair = (kind: 'macro' | 'keymap', alike: (removed: string, added: string) => boolean) => {
        const of = (change: Existence) => atoms.filter(atom => atom.kind === kind && atom.change === change);
        const nameOf = (atom: Atom) => atom.kind === 'macro' ? atom.name : atom.kind === 'keymap' ? atom.abbreviation : '';
        const added = of('added');
        for (const removed of of('removed')) {
            const matches = added.filter(atom => alike(nameOf(removed), nameOf(atom)));
            if (matches.length === 1) {
                links.together([removed, matches[0]]);
            }
        }
    };
    const content = (macro: MacroJson | undefined) => {
        const { name, ...rest } = macro!;
        return stableJson(rest);
    };
    pair('macro', (removed, added) => content(baseline.macros.find(item => item.name === removed))
        === content(current.macros.find(item => item.name === added)));
    pair('keymap', (removed, added) => findKeymap(baseline, removed)!.name === findKeymap(current, added)!.name);
}

function linkBacklighting(baseline: UserConfigurationJson, current: UserConfigurationJson, byId: Map<string, Atom>, links: Links): void {
    const [colours, mode] = [byId.get('keyColours'), byId.get('setting:backlightingMode')];
    // Per-key backlighting can't be without stored colours.
    const perKey = (config: UserConfigurationJson) => config.backlightingMode === 'PerKeyBacklighting';
    if (colours && perKey(current) && !baseline.perKeyRgbPresent) {
        links.needs(mode, colours);
    }
    if (colours && perKey(baseline) && !current.perKeyRgbPresent) {
        links.needs(colours, mode);
    }
}

// ---------------------------------------------------------------------------------------------
// Units

/** Atoms that need each other, directly or round a circle, found as the strongly connected parts of the needs. */
function stronglyConnected(ids: string[], needs: Map<string, Set<string>>): string[][] {
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const stacked = new Set<string>();
    const parts: string[][] = [];
    // An explicit stack: a big paste or keymap change links hundreds of atoms in a row.
    for (const root of ids) {
        if (index.has(root)) {
            continue;
        }
        const work: Array<{ id: string; next: string[] }> = [];
        const enter = (id: string) => {
            index.set(id, index.size);
            low.set(id, index.get(id)!);
            stack.push(id);
            stacked.add(id);
            work.push({ id, next: [...needs.get(id) ?? []] });
        };
        enter(root);
        while (work.length) {
            const frame = work[work.length - 1];
            const to = frame.next.pop();
            if (to !== undefined) {
                if (!index.has(to)) {
                    enter(to);
                } else if (stacked.has(to)) {
                    low.set(frame.id, Math.min(low.get(frame.id)!, index.get(to)!));
                }
                continue;
            }
            work.pop();
            const parent = work[work.length - 1];
            if (parent) {
                low.set(parent.id, Math.min(low.get(parent.id)!, low.get(frame.id)!));
            }
            if (low.get(frame.id) === index.get(frame.id)) {
                const part = stack.splice(stack.indexOf(frame.id));
                part.forEach(id => stacked.delete(id));
                parts.push(part);
            }
        }
    }
    return parts;
}

/** The unsaved changes between the keyboard and Agent, both in the serializer's JSON shape. */
export function findChangeUnits(baseline: UserConfigurationJson, current: UserConfigurationJson): ChangeUnits {
    for (const config of [baseline, current]) {
        if (new Set(config.macros.map(macro => macro.name)).size !== config.macros.length) {
            throw new ReviewUnavailableError('Two macros have the same name, so changes can\'t be told apart. Rename one.');
        }
    }
    const diffIds = diffUserConfiguration(baseline, current).map(entry => entry.id);
    const [before, after] = [nameMacros(baseline), nameMacros(current)];
    const coloursMove = !!baseline.perKeyRgbPresent !== !!current.perKeyRgbPresent;
    const sides: Sides = { baseline: before, current: after, diffIds, coloursMove };
    const atoms = [...keymapAtoms(sides), ...macroAtoms(before, after), ...settingAtoms(sides)];
    if (coloursMove) {
        atoms.push(keyColoursAtom(sides, atoms));
    }
    const covered = new Set(atoms.flatMap(atom => atom.diffIds));
    const missed = diffIds.filter(id => !covered.has(id));
    if (missed.length) {
        throw new ReviewUnavailableError(`These changes can't be listed: ${missed.slice(0, 5).join(', ')}.`);
    }

    const byId = new Map(atoms.map(atom => [atom.id, atom]));
    const needs = new Map<string, Set<string>>();
    const links: Links = {
        needs: (from, to) => {
            if (from && to && from !== to) {
                needs.set(from.id, (needs.get(from.id) ?? new Set()).add(to.id));
            }
        },
        // A chain both ways links them all.
        together: list => list.slice(1).forEach((atom, i) => {
            links.needs(list[i], atom);
            links.needs(atom, list[i]);
        }),
    };
    linkPointers(before, after, byId, links);
    linkSwitchPlaces([before, after], byId, links);
    linkRenames(before, after, atoms, links);
    linkBacklighting(before, after, byId, links);
    const defaultAtom = byId.get('default');
    if (defaultAtom?.kind === 'default') {
        links.needs(defaultAtom, byId.get(`keymap:${defaultAtom.to}`));
        links.needs(byId.get(`keymap:${defaultAtom.from}`), defaultAtom);
    }

    const order = new Map(atoms.map((atom, i) => [atom.id, i]));
    const rank = (id: string) => KIND_ORDER.indexOf(byId.get(id)!.kind) * atoms.length + order.get(id)!;
    const parts = stronglyConnected(atoms.map(atom => atom.id), needs)
        .map(part => part.sort((first, second) => rank(first) - rank(second)))
        .sort((first, second) => order.get(first[0])! - order.get(second[0])!);
    const unitOf = new Map(parts.flatMap(part => part.map(id => [id, part[0]] as const)));
    const units = parts.map((part): ChangeUnit => {
        const members = part.map(id => byId.get(id)!);
        return {
            id: part[0],
            atoms: members,
            diffIds: [...new Set(members.flatMap(atom => atom.diffIds))],
            needs: [...new Set(part.flatMap(id => [...needs.get(id) ?? []]).map(id => unitOf.get(id)!))].filter(id => id !== part[0]),
        };
    });
    return { units, unitOf };
}

/** What withNeeds and withDependents read: each unit's id and what it needs. */
export interface NeedsGraph {
    units: ReadonlyArray<Pick<ChangeUnit, 'id' | 'needs'>>;
}

function follow(start: Iterable<string>, next: (id: string) => string[]): Set<string> {
    const found = new Set(start);
    for (const id of found) {
        next(id).forEach(other => found.add(other));
    }
    return found;
}

/** These units and everything they can't be kept without. */
export function withNeeds({ units }: NeedsGraph, ids: Iterable<string>): Set<string> {
    const byId = new Map(units.map(unit => [unit.id, unit]));
    return follow(ids, id => byId.get(id)?.needs ?? []);
}

/** These units and everything that can't be kept without them: what goes when they are dropped. */
export function withDependents({ units }: NeedsGraph, ids: Iterable<string>): Set<string> {
    const dependents = new Map<string, string[]>();
    for (const unit of units) {
        unit.needs.forEach(id => dependents.set(id, [...dependents.get(id) ?? [], unit.id]));
    }
    return follow(ids, id => dependents.get(id) ?? []);
}
