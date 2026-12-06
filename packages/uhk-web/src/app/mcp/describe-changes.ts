import { keyActionType, LayerName, macroActionType, ModuleId, UHK_MODULES, type UserConfiguration } from 'uhk-common';

import type { KeyActionJson, MacroJson, OtherDiffEntry, UserConfigurationJson } from './config-diff.js';
import type { RiskFlag, UnsavedChange } from './risk-flags.js';
import { settingsPage } from './settings.js';

/*
 * Agent's unsaved changes (its difference from the keyboard) in plain words, for the changes list: one line per change,
 * grouped by area. No Angular here, so it's tested on its own.
 */

export const CHANGE_AREAS = ['keymaps', 'macros', 'settings'] as const;
export type ChangeArea = typeof CHANGE_AREAS[number];

export const CHANGE_AREA_LABELS: Record<ChangeArea, string> = {
    keymaps: 'Keymaps',
    macros: 'Macros',
    settings: 'Settings',
};

export interface ChangeLink {
    label: string;
    route: string[];
}

export interface ChangeLine {
    /** Stable across calls: the diff entry's id. */
    id: string;
    area: ChangeArea;
    /** The keymap's abbreviation, for a keymap's own changes and its keys. */
    keymap?: string;
    /** Where it is: "QWERTY for Mac › Fn › B", a macro's name, "Trackball". */
    title: string;
    /** What changed, in plain words: "nothing → B". */
    text: string;
    /** More lines when they help: a macro's steps. */
    details?: string[];
    aiTagged: boolean;
    riskFlags: RiskFlag[];
    /** The diff entries this line stands for. */
    entryIds: string[];
    /** The screen it lives on, for Agent's router. */
    route?: string[];
    query?: Record<string, number>;
    relatedLinks?: ChangeLink[];
}

/** What only Agent's window knows: the names of keys and scancodes. */
export interface ChangeNames {
    /** The physical key's label on the default QWERTY keymap. */
    keyLabel(moduleId: number, keyId: number): string;
    /** A scancode's label; type is the key action's `type` (basic, media, system). */
    scancode(scancode: number, type: string): string;
    mac: boolean;
}

export interface DescribeChangesInput {
    changes: UnsavedChange[];
    baseline: UserConfigurationJson;
    config: UserConfiguration;
    names: ChangeNames;
}

// ---------------------------------------------------------------------------------------------
// Words

/** "mouseMoveInitialSpeed" → "Mouse move initial speed". */
export function humanize(name: string): string {
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

const LAYER_NAMES: Record<string, string> = { control: 'Ctrl', super: 'Super' };

export function layerName(layer: string): string {
    return LAYER_NAMES[layer] ?? layer.charAt(0).toUpperCase() + layer.slice(1);
}

function modifierNames(mask: number, mac: boolean): string[] {
    const names = mac ? ['Ctrl', 'Shift', 'Option', 'Cmd'] : ['Ctrl', 'Shift', 'Alt', 'Win'];
    const result: string[] = [];
    names.forEach((name, bit) => {
        if (mask & (1 << bit)) result.push(name);
        if (mask & (1 << (bit + 4))) result.push(`Right ${name}`);
    });
    return result;
}

const SECONDARY_MODIFIERS: Record<string, number> = {
    leftCtrl: 1, leftShift: 2, leftAlt: 4, leftSuper: 8, rightCtrl: 16, rightShift: 32, rightAlt: 64, rightSuper: 128,
};

function secondaryRole(role: string, mac: boolean): string {
    const mask = SECONDARY_MODIFIERS[role];
    return mask ? modifierNames(mask, mac)[0] : `${layerName(role)} layer`;
}

const COLOUR_FIELDS = ['r', 'g', 'b'];

function withoutColour(action: KeyActionJson): KeyActionJson {
    if (!action) {
        return action;
    }
    const rest = { ...action };
    COLOUR_FIELDS.forEach(field => delete rest[field]);
    return rest;
}

function colour(action: KeyActionJson): string {
    return action && typeof action.r === 'number' ? [action.r, action.g, action.b].map(Number).join(' ') : 'none';
}

const text = (value: unknown) => typeof value === 'string' ? value : '';

/** What a key does, in plain words: "Cmd+Z", "B, held: Fn layer", "hold for Fn layer", "plays macro Export". */
export function describeKeyAction(action: KeyActionJson, names: Pick<ChangeNames, 'scancode' | 'mac'>, keymapName = (abbreviation: string) => abbreviation): string {
    switch (action?.keyActionType) {
        case undefined:
        case keyActionType.NoneAction:
        case keyActionType.NoneBlockAction:
            return 'nothing';
        case keyActionType.KeystrokeAction: {
            const parts = modifierNames(Number(action.modifierMask) || 0, names.mac);
            if (typeof action.scancode === 'number') {
                parts.push(names.scancode(action.scancode, text(action.type) || 'basic'));
            }
            const keys = parts.join('+') || 'nothing';
            return action.secondaryRoleAction ? `${keys}, held: ${secondaryRole(text(action.secondaryRoleAction), names.mac)}` : keys;
        }
        case keyActionType.SwitchLayerAction: {
            const layer = layerName(text(action.layer));
            switch (action.switchLayerMode) {
                case 'hold': return `hold for ${layer} layer`;
                case 'toggle': return `toggle ${layer} layer`;
                default: return `${layer} layer (hold, double tap to lock)`;
            }
        }
        case keyActionType.SwitchKeymapAction:
            return `switch to keymap ${keymapName(text(action.keymapAbbreviation))}`;
        case keyActionType.MouseAction:
            return `mouse: ${humanize(text(action.mouseAction)).toLowerCase()}`;
        case keyActionType.PlayMacroAction:
            return typeof action.macroName === 'string' ? `plays macro ${action.macroName}` : 'plays a missing macro';
        case keyActionType.OtherAction:
            return humanize(text(action.actionSubtype));
        case keyActionType.ConnectionsAction:
            return humanize(text(action.command)) + (typeof action.hostConnectionId === 'number' ? ` ${action.hostConnectionId + 1}` : '');
        case keyActionType.KeyLabelAction:
            return `label ${text(action.label)}`;
        case keyActionType.MacroArgumentAction:
            return `macro argument ${text(action.value)}`;
        default:
            return humanize(text(action.keyActionType));
    }
}

/** A key's change: "nothing → B"; only its colour: "colour 0 0 0 → 255 0 0". */
export function describeKeyChange(before: KeyActionJson, after: KeyActionJson, names: Pick<ChangeNames, 'scancode' | 'mac'>, keymapName?: (abbreviation: string) => string): string {
    const colourChange = colour(before) !== colour(after) ? `colour ${colour(before)} → ${colour(after)}` : '';
    if (JSON.stringify(withoutColour(before)) === JSON.stringify(withoutColour(after))) {
        return colourChange || 'changed';
    }
    const actionChange = `${describeKeyAction(before, names, keymapName)} → ${describeKeyAction(after, names, keymapName)}`;
    return colourChange && before && after ? `${actionChange} · ${colourChange}` : actionChange;
}

function settingValue(value: unknown): string {
    if (value === null || value === undefined) return 'not set';
    if (typeof value === 'boolean') return value ? 'on' : 'off';
    if (isColour(value)) return `${value.r} ${value.g} ${value.b}`;
    if (typeof value === 'object') return JSON.stringify(value);
    // Speeds are stored as 32-bit floats: 0.699999988 is 0.7.
    if (typeof value === 'number') return String(Math.round(value * 1000) / 1000);
    return typeof value === 'string' ? value : JSON.stringify(value);
}

function isColour(value: unknown): value is { r: number; g: number; b: number } {
    return !!value && typeof value === 'object' && COLOUR_FIELDS.every(field => typeof (value as Record<string, unknown>)[field] === 'number');
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function moduleName(id: unknown): string {
    const module = UHK_MODULES.find(item => ModuleId[item.id] === id);
    return module?.name ?? humanize(typeof id === 'string' ? id : JSON.stringify(id));
}

interface SettingChange { path: string[]; before: unknown; after: unknown }

/** The single values that differ, with where they are: modules by name, colours as one value. */
function settingChanges(before: unknown, after: unknown, path: string[] = []): SettingChange[] {
    if (JSON.stringify(before) === JSON.stringify(after)) {
        return [];
    }
    if (isObject(before) && isObject(after) && !isColour(before) && !isColour(after)) {
        return [...new Set([...Object.keys(before), ...Object.keys(after)])]
            .flatMap(key => settingChanges(before[key], after[key], [...path, humanize(key)]));
    }
    const byId = (items: unknown) => Array.isArray(items) && items.every(item => isObject(item) && 'id' in item);
    if (byId(before) && byId(after)) {
        const [first, second] = [before as Array<Record<string, unknown>>, after as Array<Record<string, unknown>>];
        const ids = [...new Set([...first, ...second].map(item => item.id))];
        return ids.flatMap(id => {
            const [one, other] = [first.find(item => item.id === id), second.find(item => item.id === id)];
            const { id: _a, ...oneRest } = one ?? {};
            const { id: _b, ...otherRest } = other ?? {};
            return one && other
                ? settingChanges(oneRest, otherRest, [...path, moduleName(id)])
                : [{ path: [...path, moduleName(id)], before: one ? 'present' : null, after: other ? 'present' : null }];
        });
    }
    return [{ path, before, after }];
}

function settingsText(changes: SettingChange[]): string {
    return changes
        .map(({ path, before, after }) => `${path.length ? path.join(' › ') + ' ' : ''}${settingValue(before)} → ${settingValue(after)}`)
        .join('; ') || 'changed';
}

// ---------------------------------------------------------------------------------------------
// One line per change

function macroSteps(macro: MacroJson): string[] {
    return macro.macroActions.map(action => {
        if (action.macroActionType === macroActionType.TextMacroAction && typeof action.text === 'string') {
            return `Type: ${action.text}`;
        }
        if (action.macroActionType === macroActionType.CommandMacroAction && typeof action.command === 'string') {
            return action.command;
        }
        const { macroActionType: type, ...rest } = action;
        return `${humanize(text(type))}: ${JSON.stringify(rest)}`;
    });
}

function describeOne(change: UnsavedChange, { config, names }: DescribeChangesInput): ChangeLine {
    const common = { id: change.id, aiTagged: change.aiTagged, riskFlags: change.riskFlags, entryIds: [change.id] };
    const keymapName = (abbreviation: string) => config.keymaps.find(keymap => keymap.abbreviation === abbreviation)?.name ?? abbreviation;
    switch (change.type) {
        case 'keyAction': {
            const keymap = config.keymaps.find(item => item.abbreviation === change.keymap);
            const layer = LayerName[change.layer as keyof typeof LayerName];
            const title = `${keymap?.name ?? change.keymap} › ${layerName(change.layer)} › ${names.keyLabel(change.moduleId, change.keyId)}`;
            const route = ['/keymap', change.keymap];
            const hasLayer = !!keymap?.layers.some(item => item.id === layer);
            return {
                ...common, area: 'keymaps', keymap: change.keymap, title, route,
                text: describeKeyChange(change.before, change.after, names, keymapName),
                ...(hasLayer ? { query: change.after ? { layer, module: change.moduleId, key: change.keyId } : { layer } } : {}),
            };
        }
        case 'keymap':
            return {
                ...common, area: 'keymaps', keymap: change.abbreviation, title: change.name, text: `keymap ${change.change}`,
                ...(change.change === 'removed'
                    ? { relatedLinks: [{ label: 'Open keymaps', route: ['/keymap'] }] }
                    : { route: ['/keymap', change.abbreviation] }),
            };
        case 'macro': {
            const macro = config.macros.find(item => item.name === change.name);
            const steps = change.after ? macroSteps(change.after) : [];
            const words = change.change === 'added' ? `macro added, ${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`
                : change.change === 'removed' ? 'macro removed' : 'macro changed';
            return {
                ...common, area: 'macros', title: change.name,
                text: words,
                ...(steps.length ? { details: steps } : {}),
                ...(macro ? { route: ['/macro', String(macro.id)] } : { relatedLinks: [{ label: 'Open macros', route: ['/macro'] }] }),
            };
        }
        case 'other':
            return describeSetting(change, common, keymapName);
    }
}

function describeSetting(change: OtherDiffEntry, common: Pick<ChangeLine, 'id' | 'aiTagged' | 'riskFlags' | 'entryIds'>, keymapName: (abbreviation: string) => string): ChangeLine {
    const { path, before, after } = change;
    if (path.startsWith('keymaps.')) {
        const abbreviation = path.slice('keymaps.'.length);
        return {
            ...common, area: 'keymaps', keymap: abbreviation, title: keymapName(abbreviation),
            text: settingsText(settingChanges(before, after)), route: ['/keymap', abbreviation],
        };
    }
    if (path === 'moduleConfigurations') {
        const changes = settingChanges(before, after);
        const modules = [...new Set(changes.map(item => item.path[0]))];
        const links = UHK_MODULES.filter(module => module.configPath && modules.includes(module.name))
            .map(module => ({ label: module.name, route: [module.configPath] }));
        return {
            ...common, area: 'settings', title: modules.join(', ') || 'Modules',
            text: settingsText(changes.map(item => modules.length === 1 ? { ...item, path: item.path.slice(1) } : item)),
            ...(links.length ? { relatedLinks: links } : {}),
        };
    }
    return {
        ...common, area: 'settings', title: humanize(path),
        text: settingsText(settingChanges(before, after)), route: ['/device', settingsPage(path)],
    };
}

/** A setting's old and new value in plain words: "40 → 55", or each value that differs inside it. */
export function describeValueChange(before: unknown, after: unknown): string {
    return settingsText(settingChanges(before, after));
}

/** Agent's unsaved changes as lines, in area order (keymaps, macros, settings). */
export function describeChanges(input: DescribeChangesInput): ChangeLine[] {
    const lines = input.changes.map(change => describeOne(change, input));
    return CHANGE_AREAS.flatMap(area => lines.filter(line => line.area === area));
}

// ---------------------------------------------------------------------------------------------
// Filtering and grouping, for the component

/**
 * Which lines a place shows: '' for all, an area ('keymaps', 'macros', 'settings'), or one keymap
 * ('keymap:QWM', its keys and the keymap itself).
 */
export type ChangeScope = '' | ChangeArea | `keymap:${string}`;

export function filterChanges(lines: readonly ChangeLine[], scope: string = ''): ChangeLine[] {
    if (!scope) {
        return [...lines];
    }
    if (scope.startsWith('keymap:')) {
        const abbreviation = scope.slice('keymap:'.length);
        return lines.filter(line => line.area === 'keymaps' && line.keymap === abbreviation);
    }
    return lines.filter(line => line.area === scope);
}

export interface ChangeGroup {
    area: ChangeArea;
    label: string;
    lines: ChangeLine[];
}

export function groupChanges(lines: readonly ChangeLine[]): ChangeGroup[] {
    return CHANGE_AREAS
        .map(area => ({ area, label: CHANGE_AREA_LABELS[area], lines: lines.filter(line => line.area === area) }))
        .filter(group => group.lines.length);
}
