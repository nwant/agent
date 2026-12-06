import { LayerName, macroActionType, ModuleId, UHK_MODULES, UserConfiguration } from 'uhk-common';

import type { KeyActionJson, MacroJson, UserConfigurationJson } from './config-diff.js';
import { describeChanges, layerName, type ChangeLine, type ChangeNames } from './describe-changes.js';
import type { RiskFlag, UnsavedChange } from './risk-flags.js';
import { settingsPage } from './settings.js';

/*
 * Nathan's review of Agent's unsaved changes (the earlier Review changes list) as data. Each entry keeps Nathan's title,
 * links, badges and exact detail, and adds on top what changed: a line worked out here. An entry can be discarded alone.
 */

export interface ReviewLink {
    label: string;
    route: string[];
    query?: Record<string, number>;
}

export interface ReviewMacro {
    name: string;
    change: 'added' | 'changed' | 'removed';
    looped: boolean;
    isPrivate: boolean;
    /** Each step: its type ("Command", "Text", "Key") and its exact text. Empty for a removed macro. */
    steps: Array<{ type: string; text: string }>;
    /** The macro's editor, while the macro is in Agent. */
    link?: ReviewLink;
}

export type ReviewDetail =
    /** What is on the keyboard and what saving sends, exactly (a key action or a setting); null is shown as `missing`. */
    | { kind: 'values'; before: unknown; after: unknown; missing: string }
    /** A macro with its exact steps. */
    | { kind: 'macros'; macros: ReviewMacro[] }
    | { kind: 'none' };

export interface ReviewEntry {
    /** The diff entry's id. */
    id: string;
    /** The diff entries it stands for: discarding the entry puts these back. */
    entryIds: string[];
    title: string;
    /** Where the title leads. */
    link?: ReviewLink;
    /** More links, under the entry. */
    relatedLinks?: ReviewLink[];
    /** "Macro added", "Keymap removed". */
    changeLabel?: string;
    aiTagged: boolean;
    riskFlags: RiskFlag[];
    /** What changed, worked out from the difference. */
    line?: string;
    detail: ReviewDetail;
    /** Whether this entry alone can go back to what the keyboard has. */
    discardable: boolean;
}

export interface Review {
    entries: ReviewEntry[];
    /** Unsaved changes as Agent counts them (Save to keyboard sends all of them). */
    count: number;
    aiCount: number;
}

export interface BuildReviewInput {
    changes: UnsavedChange[];
    baseline: UserConfigurationJson;
    config: UserConfiguration;
    names: ChangeNames;
}

const titleCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Nathan's setting title: "keyBacklightBrightness" → "Key Backlight Brightness". */
function settingTitle(path: string): string {
    return path.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, first => first.toUpperCase());
}

/** The key action as Nathan shows it: the serialized action, with the key's name when it has a scancode. */
function actionDetails(action: KeyActionJson, names: ChangeNames): KeyActionJson {
    if (action && typeof action.scancode === 'number') {
        return { ...action, key: names.scancode(action.scancode, typeof action.type === 'string' ? action.type : 'basic') };
    }
    return action;
}

function macroSteps(macro: MacroJson | null): ReviewMacro['steps'] {
    return (macro?.macroActions ?? []).map(action => {
        const type = titleCase(typeof action.macroActionType === 'string' ? action.macroActionType : '');
        if (action.macroActionType === macroActionType.TextMacroAction && typeof action.text === 'string') {
            return { type, text: action.text };
        }
        if (action.macroActionType === macroActionType.CommandMacroAction && typeof action.command === 'string') {
            return { type, text: action.command };
        }
        return { type, text: JSON.stringify(action, null, 2) };
    });
}

function macroLink(config: UserConfiguration, name: string): ReviewLink | undefined {
    const macro = config.macros.find(item => item.name === name);
    return macro && { label: name, route: ['/macro', String(macro.id)] };
}

function reviewMacro(change: Extract<UnsavedChange, { type: 'macro' }>, config: UserConfiguration): ReviewMacro {
    const macro = change.after ?? change.before;
    const link = macroLink(config, change.name);
    return {
        name: change.name, change: change.change,
        looped: !!macro?.isLooped, isPrivate: !!macro?.isPrivate, steps: macroSteps(change.after),
        ...(link ? { link } : {}),
    };
}

/** Whether a key in the configuration plays the macro at this index. */
function playedByAKey(json: UserConfigurationJson, macroIndex: number): boolean {
    return json.keymaps.some(keymap => keymap.layers.some(layer => layer.modules.some(module =>
        module.keyActions.some(action => action?.keyActionType === 'playMacro' && action.macroIndex === macroIndex))));
}

function discardable(change: UnsavedChange, baseline: UserConfigurationJson, current: UserConfigurationJson): boolean {
    switch (change.type) {
        case 'keyAction':
            return !!baselineKey(baseline, change.id);
        case 'other': {
            if (!change.path.startsWith('keymaps.')) {
                return true;
            }
            // Moving the default flag back on one keymap alone would leave two defaults or none.
            const { isDefault: before } = (change.before ?? {}) as { isDefault?: boolean };
            const { isDefault: after } = (change.after ?? {}) as { isDefault?: boolean };
            return before === after;
        }
        case 'macro':
            return change.change === 'changed'
                || (change.change === 'added' && !playedByAKey(current, current.macros.findIndex(macro => macro.name === change.name)));
        case 'keymap':
            return false;
    }
}

/** Where a change is and where its title leads: Nathan's rules, with a change to one module linking from its title. */
function locate(change: UnsavedChange, config: UserConfiguration, names: ChangeNames): Pick<ReviewEntry, 'title' | 'link' | 'relatedLinks' | 'changeLabel'> {
    switch (change.type) {
        case 'keyAction': {
            const keymap = config.keymaps.find(item => item.abbreviation === change.keymap);
            const layer = LayerName[change.layer as keyof typeof LayerName];
            const title = `${keymap?.name ?? change.keymap} › ${layerName(change.layer)} › ${names.keyLabel(change.moduleId, change.keyId)}`;
            const route = ['/keymap', change.keymap];
            if (!keymap?.layers.some(item => item.id === layer)) {
                return { title, link: { label: title, route } };
            }
            const query = change.after ? { layer, module: change.moduleId, key: change.keyId } : { layer };
            return { title, link: { label: title, route, query } };
        }
        case 'keymap':
            return {
                title: change.name, changeLabel: `Keymap ${change.change}`,
                ...(change.change === 'removed'
                    ? { relatedLinks: [{ label: 'Open keymaps', route: ['/keymap'] }] }
                    : { link: { label: change.name, route: ['/keymap', change.abbreviation] } }),
            };
        case 'macro': {
            const link = macroLink(config, change.name);
            return {
                title: change.name, changeLabel: `Macro ${change.change}`,
                ...(link
                    ? { link }
                    : { relatedLinks: [{ label: 'Open macros', route: ['/macro'] }] }),
            };
        }
        case 'other': {
            const { path, before, after } = change;
            if (path.startsWith('keymaps.')) {
                const abbreviation = path.slice('keymaps.'.length);
                const name = config.keymaps.find(keymap => keymap.abbreviation === abbreviation)?.name ?? abbreviation;
                return { title: name, link: { label: name, route: ['/keymap', abbreviation] } };
            }
            const title = settingTitle(path);
            if (path === 'moduleConfigurations' && Array.isArray(before) && Array.isArray(after)) {
                const changed = UHK_MODULES.filter(({ id, configPath }) => {
                    const name = ModuleId[id];
                    return configPath && JSON.stringify(before.find(module => module.id === name))
                        !== JSON.stringify(after.find(module => module.id === name));
                });
                if (changed.length === 1) {
                    return { title: changed[0].name, link: { label: changed[0].name, route: [changed[0].configPath] } };
                }
                if (changed.length) {
                    return { title, relatedLinks: changed.map(module => ({ label: module.name, route: [module.configPath] })) };
                }
            }
            return { title, link: { label: title, route: ['/device', settingsPage(path)] } };
        }
    }
}

function detailOf(change: UnsavedChange, config: UserConfiguration, names: ChangeNames): ReviewDetail {
    switch (change.type) {
        case 'keyAction':
            return { kind: 'values', before: actionDetails(change.before, names), after: actionDetails(change.after, names), missing: 'No key' };
        case 'other':
            return { kind: 'values', before: change.before, after: change.after, missing: 'Not set' };
        case 'macro':
            return change.after ? { kind: 'macros', macros: [reviewMacro(change, config)] } : { kind: 'none' };
        case 'keymap':
            return { kind: 'none' };
    }
}

/** Nathan's review of the unsaved changes, each entry with what changed. */
export function buildReview({ changes, baseline, config, names }: BuildReviewInput): Review {
    const current = config.toJsonObject() as UserConfigurationJson;
    const lines = describeChanges({ changes, baseline, config, names });
    const lineOf = (id: string): ChangeLine | undefined => lines.find(line => line.id === id);

    const entries: ReviewEntry[] = [];
    for (const change of changes) {
        entries.push({
            id: change.id,
            entryIds: [change.id],
            ...locate(change, config, names),
            aiTagged: change.aiTagged,
            riskFlags: change.riskFlags,
            line: lineOf(change.id)?.text,
            detail: detailOf(change, config, names),
            discardable: discardable(change, baseline, current),
        });
    }
    return { entries, count: changes.length, aiCount: changes.filter(change => change.aiTagged).length };
}

// ---------------------------------------------------------------------------------------------
// Discarding one entry

export class ReviewDiscardError extends Error {}

/** `key:QWM/fn/0/7` → the key action on the keyboard, with its macro named (macro indexes differ between the two). */
function baselineKey(baseline: UserConfigurationJson, id: string): { keymap: string; layer: string; moduleId: number; keyId: number; action: KeyActionJson } | undefined {
    const match = /^key:([^/]+)\/([^/]+)\/(\d+)\/(\d+)$/.exec(id);
    if (!match) {
        return undefined;
    }
    const [, keymap, layer, moduleId, keyId] = match;
    const action = baseline.keymaps.find(item => item.abbreviation === keymap)
        ?.layers.find(item => item.id === layer)
        ?.modules.find(item => item.id === Number(moduleId))
        ?.keyActions[Number(keyId)];
    return action === undefined ? undefined : { keymap, layer, moduleId: Number(moduleId), keyId: Number(keyId), action };
}

function discardKey(json: UserConfigurationJson, baseline: UserConfigurationJson, id: string): void {
    const saved = baselineKey(baseline, id);
    const module = saved && json.keymaps.find(item => item.abbreviation === saved.keymap)
        ?.layers.find(item => item.id === saved.layer)
        ?.modules.find(item => item.id === saved.moduleId);
    if (!saved || !module) {
        throw new ReviewDiscardError('This key isn\'t on the keyboard the same way. Discard it in Agent.');
    }
    let action = saved.action;
    if (action && typeof action.macroIndex === 'number') {
        const name = baseline.macros[action.macroIndex]?.name;
        const macroIndex = json.macros.findIndex(macro => macro.name === name);
        if (macroIndex < 0) {
            throw new ReviewDiscardError(`This key plays the macro ${name}, which isn't in Agent any more. Discard that macro's change first.`);
        }
        action = { ...action, macroIndex };
    }
    module.keyActions[saved.keyId] = action;
}

function discardMacro(json: UserConfigurationJson, baseline: UserConfigurationJson, name: string): void {
    const index = json.macros.findIndex(macro => macro.name === name);
    const saved = baseline.macros.find(macro => macro.name === name);
    if (index >= 0 && saved) {
        json.macros[index] = structuredClone(saved);
        return;
    }
    if (index >= 0 && !saved) {
        if (playedByAKey(json, index)) {
            throw new ReviewDiscardError(`A key plays ${name}, so it can't be taken out alone. Discard it in Agent.`);
        }
        json.macros.splice(index, 1);
        // Keys point at macros by position: the ones after it move up one.
        for (const keymap of json.keymaps) {
            for (const layer of keymap.layers) {
                for (const module of layer.modules) {
                    module.keyActions = module.keyActions.map(action => action && typeof action.macroIndex === 'number' && action.macroIndex > index
                        ? { ...action, macroIndex: action.macroIndex - 1 }
                        : action);
                }
            }
        }
        return;
    }
    throw new ReviewDiscardError(`${name} was removed. Discard it in Agent.`);
}

function discardSetting(json: UserConfigurationJson, baseline: UserConfigurationJson, path: string): void {
    if (path.startsWith('keymaps.')) {
        const abbreviation = path.slice('keymaps.'.length);
        const keymap = json.keymaps.find(item => item.abbreviation === abbreviation);
        const saved = baseline.keymaps.find(item => item.abbreviation === abbreviation);
        if (!keymap || !saved || keymap.isDefault !== saved.isDefault) {
            throw new ReviewDiscardError('This keymap change can\'t be undone alone. Discard it in Agent.');
        }
        const { layers, ...details } = saved;
        Object.assign(keymap, structuredClone(details));
        return;
    }
    json[path] = structuredClone(baseline[path]);
}

/** The configuration with these entries put back to what the keyboard has, the rest kept. */
export function discardEntries(config: UserConfiguration, baseline: UserConfigurationJson, entries: Array<Pick<ReviewEntry, 'id' | 'entryIds'>>): UserConfiguration {
    const json = config.toJsonObject() as UserConfigurationJson;
    for (const id of entries.flatMap(entry => entry.entryIds)) {
        if (id.startsWith('key:')) {
            discardKey(json, baseline, id);
        } else if (id.startsWith('macro:')) {
            discardMacro(json, baseline, id.slice('macro:'.length));
        } else if (id.startsWith('other:')) {
            discardSetting(json, baseline, id.slice('other:'.length));
        } else {
            throw new ReviewDiscardError('This change can\'t be undone alone. Discard it in Agent.');
        }
    }
    return new UserConfiguration().fromJsonObject(json);
}
