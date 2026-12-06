import { ModuleId, UHK_MODULES, type McpSettingsGroupName } from 'uhk-common';

import type { KeyActionJson, UserConfigurationJson } from '../mcp/config-diff.js';
import { describeKeyChange, describeValueChange, humanize, layerName } from '../mcp/describe-changes.js';
import { buildReview, type BuildReviewInput, type ReviewDetail, type ReviewEntry, type ReviewLink } from '../mcp/review.js';
import type { RiskFlag } from '../mcp/risk-flags.js';
import { SETTINGS_GROUPS } from '../mcp/settings.js';
import { findEventMacroCalls, isEventMacro } from '../mcp/event-macro-calls.js';
import { colourOf, exists, findChangeUnits, nameMacros, pointers, ReviewUnavailableError, withoutColour, type Atom, type ChangeUnit } from './change-units.js';

/*
 * The change units as the list Review changes shows: by area, keys rolled up under their keymap and layer, one big change
 * as one row with its differences inside. Words, links, badges and exact detail come from the existing review
 * (mcp/review.ts), so Agent's risk badges show as before.
 */

export type ChangeType = 'added' | 'changed' | 'removed';

/** A colour as Review changes says it: a swatch and a plain name, with its numbers for a hover. */
export interface ColourWord {
    hex: string;
    name: string;
    rgb: string;
}

/** How a key is marked on the keyboard picture: by type of change, or as using something that changed. */
export type KeyMark = ChangeType | 'uses';

/** One keymap layer the keyboard picture can show, with its marked keys. */
export interface PicturePlace {
    keymap: string;
    layer: string;
    /** 'agent' = as it will be after saving; 'keyboard' = as it is on the keyboard now, going away. */
    side: 'agent' | 'keyboard';
    marks: Array<{ moduleId: number; keyId: number; mark: KeyMark }>;
    /** "QWERTY for Mac" and "Fn3". */
    keymapName: string;
    layerName: string;
    /** LED settings pictures: the keys lit as the keyboard lights them after saving. */
    lighting?: PictureLighting;
}

/**
 * The keys lit as the keyboard lights them: in functional backlighting each key takes its action's colour (as the
 * firmware picks it, ledmap.c), in per-key backlighting its own. The marks are the keys a change touches; with
 * dimOthers the rest are drawn dim, so the keys keep their colours.
 */
export interface PictureLighting {
    fills: Array<{ moduleId: number; keyId: number; colour: string }>;
    dimOthers: boolean;
    /** The key backlight brightness after saving, 0 to 255, when the change is to it: the keyboard drawn that bright. */
    brightness?: number;
    /** Said over the keyboard, such as why the colours don't show on the keyboard yet. */
    note?: string;
}

/**
 * What the keyboard picture shows for a row: the layer it starts on, and every keymap layer the row touches (in the
 * keymaps' own order), which the picture's keymap and layer strips let you step between.
 */
export interface RowPicture extends PicturePlace {
    places: PicturePlace[];
}

/**
 * A flag on a row: Agent's risk flags (mcp/risk-flags.ts) and those only Review changes raises, which need the whole
 * change: a key left pointing at nothing, something deleted, something nothing leads to.
 */
export type ReviewFlag = RiskFlag | 'deadKey' | 'deletes' | 'unreachable';

export interface ChangeRow {
    /** Stable while the changes under it stay the same. */
    id: string;
    title: string;
    /** Absent on a row that only holds others. */
    change?: ChangeType;
    /**
     * A row that isn't a change itself, only holds them: a keymap (always open) or a layer's keys (open at first).
     * Rows open down to the first real change.
     */
    holds?: 'keymap' | 'keys';
    /** The change units under this row. */
    unitIds: string[];
    /** The differences under this row (mcp/config-diff.ts ids). */
    diffIds: string[];
    /**
     * Whether an AI client touched it. On a change: its own tag. On a difference: only set inside a mixed change, to say
     * which part the AI touched. On a holder: rolled up from what it holds.
     */
    aiTagged: boolean;
    /** Some of it touched by an AI client and some not: AI and User badges. */
    aiMixed: boolean;
    riskFlags: ReviewFlag[];
    /** What a flag is about here, in words, for the flags Review changes raises: "Deletes the macro “X”." */
    flagNotes: Partial<Record<ReviewFlag, string>>;
    /** What changed, worked out from the difference. */
    line: string;
    /** A colour change, drawn as swatches with plain colour names instead of numbers. */
    colours?: { before: ColourWord; after: ColourWord };
    link?: ReviewLink;
    /** Rows this one can't be kept without. */
    needs: string[];
    rows: ChangeRow[];
    /** The exact values or macro steps, on the innermost rows. */
    detail?: ReviewDetail;
    /** What the keyboard shows when the row is selected; absent when nothing can be shown (the keyboard greys). */
    picture?: RowPicture;
}

export interface ChangeArea {
    id: AreaId;
    title: string;
    rows: ChangeRow[];
}

export interface ChangeList {
    areas: ChangeArea[];
    /** Separate changes: what could be kept or dropped on its own. */
    changes: number;
    /** Differences from the keyboard, as Agent counts them. */
    differences: number;
    aiCount: number;
    /** Why there is no list, when the changes can't be taken apart safely. */
    problem: string;
    /** Each change (by its row id), what it can't be kept without, and how it's named when it goes along with another. */
    links: ChangeLink[];
}

export interface ChangeLink {
    id: string;
    needs: string[];
    title: string;
}

const AREA_TITLES = {
    keymaps: 'Keymaps',
    macros: 'Macros',
    lighting: 'Lighting',
    typingBehavior: 'Typing behavior',
    mouseKeySpeed: 'Mouse key speed',
    modules: 'Modules',
    battery: 'Battery',
    connections: 'Connections',
    configuration: 'Configuration',
};

export type AreaId = keyof typeof AREA_TITLES;

const SETTINGS_AREAS: Record<McpSettingsGroupName, AreaId> = {
    typingBehavior: 'typingBehavior', mouseKeySpeed: 'mouseKeySpeed', led: 'lighting', battery: 'battery',
    connections: 'connections', modules: 'modules',
};

/** The area a top-level setting belongs to. One no area claims still shows, under Configuration. */
export function settingArea(field: string): AreaId {
    const group = (Object.keys(SETTINGS_GROUPS) as McpSettingsGroupName[]).find(name => SETTINGS_GROUPS[name].fields.includes(field));
    return group ? SETTINGS_AREAS[group] : 'configuration';
}

function unitArea(unit: ChangeUnit): AreaId {
    const atom = unit.atoms[0];
    switch (atom.kind) {
        case 'macro':
            return 'macros';
        case 'colour':
        case 'keyColours':
            return 'lighting';
        case 'setting':
            return settingArea(atom.field);
        case 'moduleSettings':
            return 'modules';
        default:
            return 'keymaps';
    }
}

interface Context {
    input: BuildReviewInput;
    /** Both sides with their macros named. */
    before: UserConfigurationJson;
    after: UserConfigurationJson;
    /** The review entry that covers each difference. */
    entries: Map<string, ReviewEntry>;
    /** What points at what after saving, and the pointers whose target won't be there. */
    pointers: ReturnType<typeof pointers>;
    dead: ReturnType<typeof pointers>;
    /** The macros event macros start, and every smart-macro command, for what leads to a layer or keymap. */
    eventCalls: ReturnType<typeof findEventMacroCalls>;
    commands: string;
}

type KeyAtom = Extract<Atom, { kind: 'key' | 'colour' }>;

const unique = <T>(items: T[]) => [...new Set(items)];

function keymapName({ before, after }: Context, abbreviation: string): string {
    return [after, before].flatMap(config => config.keymaps).find(keymap => keymap.abbreviation === abbreviation)?.name ?? abbreviation;
}

function keyAt(config: UserConfigurationJson, { abbreviation, layer, moduleId, keyId }: KeyAtom): KeyActionJson {
    return config.keymaps.find(keymap => keymap.abbreviation === abbreviation)
        ?.layers.find(item => item.id === layer)
        ?.modules.find(item => item.id === moduleId)
        ?.keyActions[keyId] ?? null;
}

/** A row over these differences: what any of them is flagged or tagged with, and an AI client's words if they're one entry. */
function row(context: Context, fields: Pick<ChangeRow, 'id' | 'title' | 'diffIds'> & Partial<ChangeRow>): ChangeRow {
    const covering = unique(fields.diffIds.map(id => context.entries.get(id)).filter(entry => !!entry));
    const tagged = covering.filter(entry => entry!.aiTagged).length;
    return {
        unitIds: [], needs: [], rows: [], line: '', flagNotes: {},
        aiTagged: tagged > 0,
        aiMixed: tagged > 0 && tagged < covering.length,
        riskFlags: unique(covering.flatMap(entry => entry!.riskFlags)),
        ...fields,
    };
}

const isNothing = (action: KeyActionJson) => !action || action.keyActionType === 'none';

function keyType(before: KeyActionJson, after: KeyActionJson): ChangeType {
    if (isNothing(before) && !isNothing(after)) {
        return 'added';
    }
    return isNothing(after) && !isNothing(before) ? 'removed' : 'changed';
}

const keyTitle = (context: Context, atom: KeyAtom) => `${layerName(atom.layer)} › ${context.input.names.keyLabel(atom.moduleId, atom.keyId)}`;

function keyWords(context: Context, atom: KeyAtom): string {
    const [before, after] = [keyAt(context.before, atom), keyAt(context.after, atom)];
    const name = (abbreviation: string) => keymapName(context, abbreviation);
    if (atom.kind === 'colour') {
        const colour = (action: KeyActionJson) => ({ keyActionType: 'none', ...colourOf(action) });
        return describeKeyChange(colour(before), colour(after), context.input.names, name);
    }
    return describeKeyChange(withoutColour(before), withoutColour(after), context.input.names, name);
}

/** A unit named for a keymap, layer or module, and the differences that come with it from outside. */
function linkedElsewhere(unit: ChangeUnit): string[] {
    const atom = unit.atoms[0];
    return ['keymap', 'layer', 'module'].includes(atom.kind) ? unit.diffIds.filter(id => !atom.diffIds.includes(id)) : [];
}

/** A keymap or macro removed and added again under another abbreviation or name: one rename. */
interface Rename {
    kind: 'keymap' | 'macro';
    from: string;
    to: string;
    /** The differences for the old and the new name. */
    fromId: string;
    toId: string;
}

function renameOf(unit: ChangeUnit): Rename | undefined {
    const atom = unit.atoms[0];
    if (atom.kind !== 'keymap' && atom.kind !== 'macro') {
        return undefined;
    }
    const nameOf = (item: Atom) => item.kind === 'keymap' ? item.abbreviation : item.kind === 'macro' ? item.name : '';
    const alike = unit.atoms.filter(item => item.kind === atom.kind);
    const removed = alike.find(item => 'change' in item && item.change === 'removed');
    const added = alike.find(item => 'change' in item && item.change === 'added');
    if (!removed || !added || alike.length !== 2) {
        return undefined;
    }
    return { kind: atom.kind, from: nameOf(removed), to: nameOf(added), fromId: removed.diffIds[0], toId: added.diffIds[0] };
}

const switchesTo = (action: KeyActionJson) => action?.keyActionType === 'switchKeymap' ? action.keymapAbbreviation as string : undefined;

/**
 * A rename's differences, each said once and in its own words: the old name going, the new one coming, and keys that
 * follow it. The AI client's words are on the change, not repeated here.
 */
function renameRows(context: Context, unit: ChangeUnit, rename: Rename, mixed: boolean): ChangeRow[] {
    const covering = unique(unit.diffIds.map(id => context.entries.get(id)).filter(entry => !!entry)) as ReviewEntry[];
    const sameKeymap = () => {
        const layers = (config: UserConfigurationJson, abbreviation: string) =>
            JSON.stringify(config.keymaps.find(keymap => keymap.abbreviation === abbreviation)?.layers ?? null);
        return layers(context.before, rename.from) === layers(context.after, rename.to);
    };
    const words = (entry: ReviewEntry): Pick<ChangeRow, 'title' | 'line'> => {
        if (entry.id === rename.fromId) {
            return rename.kind === 'keymap'
                ? { title: `The keyboard's keymap ${rename.from} goes away`, line: '' }
                : { title: `The macro named “${rename.from}” goes away`, line: '' };
        }
        if (entry.id === rename.toId) {
            return rename.kind === 'keymap'
                ? { title: `Keymap ${rename.to} takes its place`, line: sameKeymap() ? `Same layers and keys as ${rename.from}` : `Its keys differ from ${rename.from}'s` }
                : { title: `A macro named “${rename.to}” takes its place`, line: 'Same steps' };
        }
        const match = /^key:([^/]+)\/([^/]+)\/(\d+)\/(\d+)$/.exec(entry.id);
        if (match) {
            const atom: KeyAtom = { id: '', diffIds: [], kind: 'key', abbreviation: match[1], layer: match[2], moduleId: Number(match[3]), keyId: Number(match[4]) };
            const [before, after] = [switchesTo(keyAt(context.before, atom)), switchesTo(keyAt(context.after, atom))];
            const title = `${keymapName(context, atom.abbreviation)} › ${keyTitle(context, atom)}`;
            if (before && after) {
                return { title, line: `Switches to ${after} (was ${before})` };
            }
            return { title, line: entry.line ?? '' };
        }
        return { title: entry.title, line: entry.line ?? '' };
    };
    const order = (entry: ReviewEntry) => entry.id === rename.fromId ? 0 : entry.id === rename.toId ? 1 : 2;
    return [...covering].sort((a, b) => order(a) - order(b)).map(entry => {
        const base = row(context, { id: `${unit.id}|${entry.id}`, title: '', diffIds: entry.entryIds });
        return {
            ...base,
            ...words(entry),
            aiTagged: mixed && base.aiTagged, aiMixed: false,
            link: entry.link, detail: entry.detail,
            picture: picture(context, markedKeys(context, entry.entryIds)),
        };
    });
}

/**
 * The innermost rows of a unit: each review entry it touches once, empty keys left out. What comes with the unit from
 * outside is listed first, so it isn't lost among a layer's keys. An AI tag shows on them only when the change is mixed.
 */
function detailRows(context: Context, unit: ChangeUnit, mixed: boolean): ChangeRow[] {
    const rename = renameOf(unit);
    if (rename) {
        return renameRows(context, unit, rename, mixed);
    }
    const atom = unit.atoms[0];
    const own = 'abbreviation' in atom ? `${keymapName(context, atom.abbreviation)} › ` : '';
    const elsewhere = new Set(linkedElsewhere(unit));
    const covering = unique(unit.diffIds.map(id => context.entries.get(id)).filter(entry => !!entry)) as ReviewEntry[];
    const linked = (entry: ReviewEntry) => elsewhere.has(entry.id);
    return [...covering.filter(linked), ...covering.filter(entry => !linked(entry))]
        .filter(entry => entry.line !== 'nothing → nothing')
        .map(entry => {
            const title = own && entry.title.startsWith(own) ? entry.title.slice(own.length) : entry.title;
            const base = row(context, { id: `${unit.id}|${entry.id}`, title: linked(entry) ? `Goes with it: ${title}` : title, diffIds: entry.entryIds });
            return {
                ...base,
                aiTagged: mixed && base.aiTagged, aiMixed: false,
                line: entry.line ?? '', link: entry.link, detail: entry.detail,
                picture: picture(context, markedKeys(context, entry.entryIds)),
            };
        });
}

function insideWords(unit: ChangeUnit): string {
    const linked = linkedElsewhere(unit).length;
    const inside = plural(unit.diffIds.length - linked, 'key difference');
    return linked ? `${inside} inside, and ${plural(linked, 'linked change')} outside it` : `${inside} inside`;
}

type UnitWords = Pick<ChangeRow, 'title' | 'change' | 'line' | 'link' | 'colours'>;

type Rgb = { r: number; g: number; b: number };

const isRgb = (value: unknown): value is Rgb => !!value && typeof value === 'object'
    && ['r', 'g', 'b'].every(key => typeof (value as Record<string, unknown>)[key] === 'number');

/**
 * A colour's plain name, from its hue, lightness and saturation: "orange", "dark blue", "light purple", "grey". Rough
 * on purpose: the swatch shows the colour, the name says it for those who can't tell it apart.
 */
export function colourName({ r, g, b }: Rgb): string {
    const [red, green, blue] = [r, g, b].map(value => value / 255);
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    const lightness = (max + min) / 2;
    const chroma = max - min;
    if (max === 0) {
        return 'off (black)';
    }
    if (chroma < 0.12) {
        return lightness > 0.85 ? 'white' : lightness < 0.15 ? 'black' : lightness < 0.4 ? 'dark grey' : lightness > 0.7 ? 'light grey' : 'grey';
    }
    let hue = max === red ? ((green - blue) / chroma) % 6 : max === green ? (blue - red) / chroma + 2 : (red - green) / chroma + 4;
    hue = (hue * 60 + 360) % 360;
    const names: Array<[number, string]> = [[15, 'red'], [45, 'orange'], [70, 'yellow'], [160, 'green'], [195, 'cyan'],
        [255, 'blue'], [290, 'purple'], [335, 'pink'], [360, 'red']];
    const name = names.find(([limit]) => hue < limit)![1];
    // Saturated colours stay at full brightness on the keys; only the dimmed or washed-out ones get a word.
    // Light red is what people call pink.
    return max < 0.45 ? `dark ${name}` : chroma < 0.4 && lightness > 0.6 ? (name === 'red' ? 'pink' : `light ${name}`) : name;
}

function colourWord(colour: Rgb): ColourWord {
    const hex = `#${[colour.r, colour.g, colour.b].map(value => value.toString(16).padStart(2, '0')).join('')}`;
    return { hex, name: colourName(colour), rgb: `Red ${colour.r}, green ${colour.g}, blue ${colour.b}` };
}

/** Swatches for a colour that changed, when both sides are colours. */
function colourChange(before: unknown, after: unknown): Pick<ChangeRow, 'colours'> {
    return isRgb(before) && isRgb(after) ? { colours: { before: colourWord(before), after: colourWord(after) } } : {};
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The badge already says added, changed or removed: drop it from the start of the line, e.g. "macro added, 1 step" → "1 step". */
function withoutVerb(line: string): string {
    const rest = line.replace(/^\w+ (added|changed|removed)(, )?/, '');
    return rest.charAt(0).toUpperCase() + rest.slice(1);
}

function unitWords(context: Context, unit: ChangeUnit): UnitWords {
    const atom = unit.atoms[0];
    const entry = context.entries.get(unit.diffIds[0]);
    const alike = unit.atoms.filter(item => item.kind === atom.kind);
    const link = entry?.link;
    switch (atom.kind) {
        case 'keymap': {
            const renamed = alike.find(item => item.kind === 'keymap' && item.change !== atom.change);
            if (renamed?.kind === 'keymap') {
                const [from, to] = atom.change === 'removed' ? [atom, renamed] : [renamed, atom];
                const name = keymapName(context, to.abbreviation);
                return { title: `${name}: abbreviation ${from.abbreviation} → ${to.abbreviation}`, change: 'changed', line: '', link: { label: name, route: ['/keymap', to.abbreviation] } };
            }
            const names = alike.map(item => item.kind === 'keymap' ? keymapName(context, item.abbreviation) : '');
            return {
                title: `${alike.length > 1 ? 'Keymaps' : 'Keymap'} ${names.join(', ')}`, change: atom.change, line: '',
                link: atom.change === 'added' ? { label: names[0], route: ['/keymap', atom.abbreviation] } : { label: 'Keymaps', route: ['/keymap'] },
            };
        }
        case 'layer': {
            const names = alike.map(item => item.kind === 'layer' ? layerName(item.layer) : '');
            return {
                title: `${names.join(', ')} ${alike.length > 1 ? 'layers' : 'layer'}`, change: atom.change,
                line: insideWords(unit),
                link: { label: keymapName(context, atom.abbreviation), route: ['/keymap', atom.abbreviation] },
            };
        }
        case 'module':
            return { title: `${layerName(atom.layer)} layer: a module's keys`, change: atom.change, line: '', link };
        case 'keyColours':
            return { title: 'Key colours', change: atom.on ? 'added' : 'removed', line: `Turned ${atom.on ? 'on' : 'off'} for every key, ${plural(unit.diffIds.length, 'difference')} inside`, link: { label: 'LED settings', route: ['/device', 'led-settings'] } };
        case 'macro': {
            const renamed = alike.find(item => item.kind === 'macro' && item.change !== atom.change);
            if (renamed?.kind === 'macro' && atom.change !== 'changed') {
                const [from, to] = atom.change === 'removed' ? [atom, renamed] : [renamed, atom];
                return { title: `Macro ${to.name}`, change: 'changed', line: `Renamed from ${from.name}`, link: context.entries.get(to.id)?.link };
            }
            return { title: `Macro ${atom.name}`, change: atom.change, line: withoutVerb(entry?.line ?? ''), link };
        }
        case 'default':
            return { title: 'Default keymap', change: 'changed', line: `${keymapName(context, atom.from)} → ${keymapName(context, atom.to)}`, link: { label: 'Keymaps', route: ['/keymap', atom.to] } };
        case 'keymapInfo': {
            // The JSON type leaves out the description, which the configuration has.
            const [before, after] = [context.before, context.after]
                .map(config => config.keymaps.find(keymap => keymap.abbreviation === atom.abbreviation) as { name: string; description?: string } | undefined);
            const named = before?.name !== after?.name;
            const described = before?.description !== after?.description;
            if (named && !described) {
                return { title: 'Name', change: 'changed', line: `${before?.name} → ${after?.name}`, link };
            }
            return {
                title: named ? 'Name and description' : 'Description', change: 'changed',
                line: after?.description ? `Now: “${after.description}”` : 'Now empty', link,
            };
        }
        case 'setting': {
            const [before, after] = [context.before[atom.field] ?? null, context.after[atom.field] ?? null];
            return { title: humanize(atom.field), change: 'changed', line: describeValueChange(before, after), link, ...colourChange(before, after) };
        }
        case 'moduleSettings': {
            const module = UHK_MODULES.find(item => ModuleId[item.id] === atom.module);
            const [before, after] = [context.before, context.after].map(config => (config.moduleConfigurations as Array<{ id: string }>).find(item => item.id === atom.module) ?? null);
            return {
                title: `${module?.name ?? atom.module} settings`, change: atom.change,
                line: before && after ? describeValueChange(before, after) : '',
                ...(module?.configPath ? { link: { label: module.name, route: [module.configPath] } } : {}),
            };
        }
        case 'key':
        case 'colour': {
            const keys = unit.atoms.filter((item): item is KeyAtom => item.kind === atom.kind);
            const others = keys.length > 1 ? ` (and ${plural(keys.length - 1, 'linked key')})` : '';
            return {
                title: `${keyTitle(context, atom)}${atom.kind === 'colour' ? ' colour' : ''}${others}`,
                change: atom.kind === 'colour' ? 'changed' : keyType(keyAt(context.before, atom), keyAt(context.after, atom)),
                line: keyWords(context, atom),
                link,
                ...atom.kind === 'colour' && keys.length === 1 ? colourChange(colourOf(keyAt(context.before, atom)), colourOf(keyAt(context.after, atom))) : {},
            };
        }
    }
}

type Marked = RowPicture['marks'][number] & { keymap: string; layer: string };

/** The changed keys among these differences, marked by type of change. */
function markedKeys(context: Context, diffIds: string[]): Marked[] {
    return diffIds.flatMap(id => {
        const match = /^key:([^/]+)\/([^/]+)\/(\d+)\/(\d+)$/.exec(id);
        if (!match) {
            return [];
        }
        const [, abbreviation, layer, moduleId, keyId] = match;
        const atom = { kind: 'key', abbreviation, layer, moduleId: Number(moduleId), keyId: Number(keyId), id, diffIds: [] } as KeyAtom;
        const [before, after] = [keyAt(context.before, atom), keyAt(context.after, atom)];
        // An empty key whose colour alone differs is lighting, which the picture doesn't show yet.
        if (isNothing(before) && isNothing(after)) {
            return [];
        }
        return [{ keymap: abbreviation, layer, moduleId: atom.moduleId, keyId: atom.keyId, mark: keyType(before, after) }];
    });
}

/** Every key with an action in a layer, marked one way: a whole layer or keymap added or removed. */
function wholeLayerKeys(config: UserConfigurationJson, keymap: string, layer: string, mark: KeyMark): Marked[] {
    const found = config.keymaps.find(item => item.abbreviation === keymap)?.layers.find(item => item.id === layer);
    return (found?.modules ?? []).flatMap(module => module.keyActions
        .map((action, keyId) => ({ keymap, layer, moduleId: module.id, keyId, mark, action }))
        .filter(item => !isNothing(item.action))
        .map(({ action, ...item }) => item));
}

/** The keys that play a macro, on the side it is on. */
function macroKeys(config: UserConfigurationJson, name: string): Marked[] {
    return pointers(config).flatMap(pointer => 'key' in pointer && pointer.target === `macro:${name}`
        ? [{ keymap: pointer.key.abbreviation, layer: pointer.key.layer, moduleId: pointer.key.moduleId, keyId: pointer.key.keyId, mark: 'uses' as const }]
        : []);
}

const hasLayer = (config: UserConfigurationJson, keymap: string, layer: string) =>
    !!config.keymaps.find(item => item.abbreviation === keymap)?.layers.some(item => item.id === layer);

/** Agent's layer bar order (store/reducers/layer-options.ts), which the layer strip follows. */
const LAYER_ORDER = ['base', 'mod', 'mouse', 'fn', 'fn2', 'fn3', 'fn4', 'fn5', 'shift', 'control', 'alt', 'super'];

/** Keymaps in Agent's order (after saving, then what goes away), and layers in the layer bar's. */
function placeOrder(context: Context): (keymap: string, layer: string) => number {
    const keymaps = [...new Set([...context.after.keymaps, ...context.before.keymaps].map(keymap => keymap.abbreviation))];
    return (keymap, layer) => keymaps.indexOf(keymap) * 100 + (LAYER_ORDER.includes(layer) ? LAYER_ORDER.indexOf(layer) : 99);
}

/** The marked keys by keymap layer: starting on the one asked for if it has any, otherwise the first. */
function picture(context: Context, marked: Marked[], prefer?: { keymap: string; layer: string }): RowPicture | undefined {
    if (!marked.length) {
        return undefined;
    }
    const order = placeOrder(context);
    const byPlace = new Map<string, Marked[]>();
    for (const item of marked) {
        const id = `${item.keymap}/${item.layer}`;
        byPlace.set(id, [...byPlace.get(id) ?? [], item]);
    }
    const places = [...byPlace.values()]
        .map(([first], index) => ({ first, index }))
        .sort((a, b) => order(a.first.keymap, a.first.layer) - order(b.first.keymap, b.first.layer) || a.index - b.index)
        .map(({ first }): PicturePlace => ({
            keymap: first.keymap,
            layer: first.layer,
            side: hasLayer(context.after, first.keymap, first.layer) ? 'agent' : 'keyboard',
            marks: byPlace.get(`${first.keymap}/${first.layer}`)!.map(({ moduleId, keyId, mark }) => ({ moduleId, keyId, mark })),
            keymapName: keymapName(context, first.keymap),
            layerName: layerName(first.layer),
        }));
    const wanted = prefer ?? marked[0];
    const start = places.find(place => place.keymap === wanted.keymap && place.layer === wanted.layer)
        ?? places.find(place => place.keymap === marked[0].keymap && place.layer === marked[0].layer)!;
    return { ...start, places };
}

/** Every key with an action in every layer of a keymap: a whole keymap added or removed. */
function wholeKeymapKeys(config: UserConfigurationJson, keymap: string, mark: KeyMark): Marked[] {
    const layers = config.keymaps.find(item => item.abbreviation === keymap)?.layers ?? [];
    return layers.flatMap(layer => wholeLayerKeys(config, keymap, layer.id, mark));
}

/** Which functional backlight colour lights a key, by the firmware's rule (ledmap.c, determineFunctionalRgb). */
export type LedColour = 'scancode' | 'modifier' | 'shortcut' | 'switchLayer' | 'switchKeymap' | 'mouse' | 'macro' | 'device' | 'noneAction';

const LED_FIELDS: Record<LedColour, string> = {
    scancode: 'backlightingScancodeColor',
    modifier: 'backlightingModifierColor',
    shortcut: 'backlightingShortcutColor',
    switchLayer: 'backlightingSwitchLayerColor',
    switchKeymap: 'backlightingSwitchKeymapColor',
    mouse: 'backlightingMouseColor',
    macro: 'backlightingMacroColor',
    device: 'backlightingDeviceColor',
    noneAction: 'backlightingNoneActionColor',
};

export function ledColour(action: KeyActionJson): LedColour {
    switch (action?.keyActionType) {
        case 'keystroke':
            return action.scancode && action.modifierMask ? 'shortcut' : action.modifierMask ? 'modifier' : 'scancode';
        case 'switchLayer':
            return 'switchLayer';
        case 'switchKeymap':
            return 'switchKeymap';
        case 'mouse':
            return 'mouse';
        case 'playMacro':
            return 'macro';
        case 'connections':
        case 'other':
            return 'device';
        default:
            return 'noneAction';
    }
}

/** Each key of a layer with the action that lights it. */
function litKeys(config: UserConfigurationJson, keymap: string, layer: string) {
    const layers = config.keymaps.find(item => item.abbreviation === keymap)?.layers ?? [];
    const base = layers.find(item => item.id === 'base');
    return (layers.find(item => item.id === layer)?.modules ?? []).flatMap(module => module.keyActions.map((own, keyId) => {
        const action = isNothing(own) && MODIFIER_LAYERS.has(layer)
            ? base?.modules.find(item => item.id === module.id)?.keyActions[keyId] ?? own
            : own;
        return { moduleId: module.id, keyId, action, own };
    }));
}

const hex = (colour: unknown) => {
    const { r = 0, g = 0, b = 0 } = (colour ?? {}) as { r?: number; g?: number; b?: number };
    return `#${[r, g, b].map(value => value.toString(16).padStart(2, '0')).join('')}`;
};

const MODE_NAMES: Record<string, string> = {
    FunctionalBacklighting: 'functional backlighting',
    PerKeyBacklighting: 'per-key backlighting',
    ConstantRGB: 'constant RGB',
};

/** The keys of a layer lit as after saving; undefined in a mode the picture can't draw (constant RGB). */
function lightingOf(config: UserConfigurationJson, keymap: string, layer: string): PictureLighting['fills'] | undefined {
    const mode = config.backlightingMode;
    if (mode !== 'FunctionalBacklighting' && mode !== 'PerKeyBacklighting') {
        return undefined;
    }
    return litKeys(config, keymap, layer).map(({ moduleId, keyId, action, own }) => ({
        moduleId, keyId,
        // A per-key colour belongs to the layer's own key, even an empty one.
        colour: hex(mode === 'PerKeyBacklighting' ? own : config[LED_FIELDS[ledColour(action)]]),
    }));
}

/** The keymap an LED settings picture shows: the one the keyboard starts in. */
const defaultKeymap = (config: UserConfigurationJson) =>
    (config.keymaps.find(keymap => (keymap as { isDefault?: boolean }).isDefault) ?? config.keymaps[0])?.abbreviation ?? '';

/**
 * What an LED setting shows on the keyboard: a functional colour lights its keys (others dim), in every layer of the
 * default keymap that has some; the backlight brightness and mode show the board lit after saving. Timeouts and the
 * display have no picture: their words say it.
 */
function ledPicture(context: Context, field: string): RowPicture | undefined {
    const { after } = context;
    const colour = (Object.keys(LED_FIELDS) as LedColour[]).find(key => LED_FIELDS[key] === field);
    if (!colour && field !== 'keyBacklightBrightness' && field !== 'backlightingMode') {
        return undefined;
    }
    const keymap = defaultKeymap(after);
    const place = (layer: string, marks: PicturePlace['marks'], extra: Partial<PictureLighting> = {}): PicturePlace | undefined => {
        const fills = lightingOf(colour ? { ...after, backlightingMode: 'FunctionalBacklighting' } : after, keymap, layer);
        return fills && {
            keymap, layer, side: 'agent', marks,
            keymapName: keymapName(context, keymap), layerName: layerName(layer),
            lighting: { fills, dimOthers: !!colour, ...extra },
        };
    };
    if (!colour) {
        const start = place('base', [], field === 'keyBacklightBrightness' ? { brightness: Number(after.keyBacklightBrightness ?? 255) } : {});
        return start && { ...start, places: [start] };
    }
    // The colours show on the keyboard only in functional backlighting; drawn in it either way.
    const mode = after.backlightingMode as string;
    const note = mode === 'FunctionalBacklighting'
        ? undefined
        : `The keyboard is in ${MODE_NAMES[mode] ?? mode}, so these colours show only once it is in functional backlighting.`;
    const layers = (after.keymaps.find(item => item.abbreviation === keymap)?.layers ?? []).map(layer => layer.id);
    const order = placeOrder(context);
    const places = layers
        .map(layer => ({ layer, marks: litKeys(after, keymap, layer).filter(key => ledColour(key.action) === colour) }))
        .filter(({ marks }) => marks.length)
        .sort((a, b) => order(keymap, a.layer) - order(keymap, b.layer))
        .map(({ layer, marks }) => place(layer, marks.map(({ moduleId, keyId }) => ({ moduleId, keyId, mark: 'changed' as const })), { note }))
        .filter(item => !!item);
    if (!places.length) {
        const none = `No key in ${keymapName(context, keymap)} lights in this colour.`;
        const start = place('base', [], { note: note ? `${none} ${note}` : none, dimOthers: false });
        return start && { ...start, places: [start] };
    }
    return { ...places[0], places };
}

/** What a unit shows on the keyboard. */
function unitPicture(context: Context, unit: ChangeUnit): RowPicture | undefined {
    const atom = unit.atoms[0];
    switch (atom.kind) {
        case 'keymap': {
            // A keymap renamed keeps its keys: what changes on the keyboard is the keys that switch to it.
            const rename = renameOf(unit);
            if (rename) {
                return picture(context, markedKeys(context, unit.diffIds));
            }
            const [config, mark] = atom.change === 'removed' ? [context.before, 'removed' as const] : [context.after, 'added' as const];
            return picture(context, [...wholeKeymapKeys(config, atom.abbreviation, mark), ...markedKeys(context, linkedElsewhere(unit))],
                { keymap: atom.abbreviation, layer: 'base' });
        }
        case 'layer': {
            const [config, mark] = atom.change === 'removed' ? [context.before, 'removed' as const] : [context.after, 'added' as const];
            const own = { keymap: atom.abbreviation, layer: atom.layer };
            return picture(context, [...wholeLayerKeys(config, atom.abbreviation, atom.layer, mark), ...markedKeys(context, linkedElsewhere(unit))], own);
        }
        case 'macro':
            return picture(context, macroKeys(atom.change === 'removed' ? context.before : context.after, atom.name));
        case 'module':
        case 'key':
        case 'colour':
            return picture(context, markedKeys(context, unit.diffIds), { keymap: atom.abbreviation, layer: atom.layer });
        case 'setting':
            return ledPicture(context, atom.field);
        default:
            return undefined;
    }
}

/** A unit's title where it is named from elsewhere: keys and layers say which keymap they are in. */
function neededTitle(context: Context, unit: ChangeUnit): string {
    const atom = unit.atoms[0];
    const { title } = unitWords(context, unit);
    return ['layer', 'module', 'key', 'colour', 'keymapInfo'].includes(atom.kind) && 'abbreviation' in atom
        ? `${keymapName(context, atom.abbreviation)} › ${title}`
        : title;
}

/** A flag a change raises as a whole, the differences inside it that carry it, and what it is about. */
interface UnitFlag {
    flag: ReviewFlag;
    note: string;
    diffIds: string[];
}

/** Layers held with a modifier key: always reachable. */
const MODIFIER_LAYERS = new Set(['shift', 'control', 'alt', 'super']);

const mentioned = (context: Context, word: string) =>
    new RegExp(`(^|[^\\w$])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w])`, 'm').test(context.commands);

/** Whether a key in another keymap switches to this one, it's the default, or a smart macro names it. */
function keymapReached(context: Context, abbreviation: string): boolean {
    const keymap = context.after.keymaps.find(item => item.abbreviation === abbreviation) as { isDefault?: boolean } | undefined;
    return !keymap || !!keymap.isDefault || mentioned(context, abbreviation) || context.pointers.some(pointer =>
        pointer.target === `keymap:${abbreviation}` && 'key' in pointer && pointer.key.abbreviation !== abbreviation);
}

/** Whether a key in its keymap switches to this layer (or holds it), or a smart macro names it. */
function layerReached(context: Context, abbreviation: string, layer: string): boolean {
    return layer === 'base' || MODIFIER_LAYERS.has(layer) || mentioned(context, layer)
        || context.pointers.some(pointer => pointer.target === `layer:${abbreviation}/${layer}`);
}

/** Whether a key, an event or another macro starts this macro. Unknown calls count as reaching it. */
function macroReached(context: Context, name: string): boolean {
    return isEventMacro(name) || context.eventCalls.unknown || context.pointers.some(pointer =>
        pointer.target === `macro:${name}` && !('macro' in pointer && pointer.macro === name));
}

function targetWords(context: Context, target: string): string {
    const at = target.indexOf(':');
    const [kind, name] = [target.slice(0, at), target.slice(at + 1)];
    switch (kind) {
        case 'layer': {
            const slash = name.lastIndexOf('/');
            return `the ${layerName(name.slice(slash + 1))} layer of ${keymapName(context, name.slice(0, slash))}`;
        }
        case 'keymap':
            return `the keymap ${name}`;
        case 'macro':
            return `the macro “${name}”`;
        case 'host':
            return `host connection ${Number(name) + 1}`;
        default:
            return target;
    }
}

/** The flags a change raises as a whole: Dead key, Deletes, Unreachable, and Auto-run for macros an event starts. */
function unitFlags(context: Context, unit: ChangeUnit): UnitFlag[] {
    const flags: UnitFlag[] = [];
    const ids = new Set(unit.diffIds);
    const atomIds = new Set(unit.atoms.map(atom => atom.id));
    const rename = renameOf(unit);

    // Dead key: something in this change points at what won't be there, or this change takes away what it points at.
    for (const pointer of context.dead) {
        const holder = 'key' in pointer
            ? `key:${pointer.key.abbreviation}/${pointer.key.layer}/${pointer.key.moduleId}/${pointer.key.keyId}`
            : `macro:${pointer.macro}`;
        const inKeymap = 'key' in pointer && atomIds.has(`keymap:${pointer.key.abbreviation}`);
        const target = pointer.target.startsWith('host:') ? 'setting:hostConnections'
            : pointer.target.startsWith('layer:') && !atomIds.has(pointer.target)
                ? `keymap:${pointer.target.slice('layer:'.length, pointer.target.lastIndexOf('/'))}`
                : pointer.target;
        if (!ids.has(holder) && !inKeymap && !atomIds.has(target)) {
            continue;
        }
        const where = 'key' in pointer
            ? `${keymapName(context, pointer.key.abbreviation)} › ${layerName(pointer.key.layer)} › ${context.input.names.keyLabel(pointer.key.moduleId, pointer.key.keyId)}`
            : `The macro “${pointer.macro}”`;
        // The key that points is the difference to mark; when the change takes the target away, the change itself.
        const carriers = ids.has(holder) ? [holder] : [];
        flags.push({ flag: 'deadKey', note: `${where} points to ${targetWords(context, pointer.target)}, which won't be there.`, diffIds: carriers });
    }

    for (const atom of unit.atoms) {
        const removed = 'change' in atom && atom.change === 'removed';
        // Deletes: a keymap, layer or macro goes away (a rename isn't a delete).
        if (removed && !rename && (atom.kind === 'keymap' || atom.kind === 'layer' || atom.kind === 'macro')) {
            const note = atom.kind === 'keymap' ? `Deletes the keymap ${keymapName(context, atom.abbreviation)}.`
                : atom.kind === 'layer' ? `Deletes ${targetWords(context, `layer:${atom.abbreviation}/${atom.layer}`)}.`
                    : `Deletes the macro “${atom.name}”.`;
            // A layer's differences are its keys: the delete is the change's own, not any one key's.
            flags.push({ flag: 'deletes', note, diffIds: atom.kind === 'layer' ? [] : atom.diffIds });
        }
        if (removed) {
            continue;
        }
        // Unreachable: nothing leads to a new keymap, or to a new or changed layer or macro.
        if (atom.kind === 'keymap' && !keymapReached(context, atom.abbreviation)) {
            flags.push({
                flag: 'unreachable', diffIds: atom.diffIds,
                note: `No key in another keymap switches to ${keymapName(context, atom.abbreviation)}, and it isn't the default keymap.`,
            });
        } else if (['layer', 'module', 'key', 'colour'].includes(atom.kind) && 'layer' in atom && keymapReached(context, atom.abbreviation)
            && !layerReached(context, atom.abbreviation, atom.layer) && !flags.some(item => item.flag === 'unreachable')) {
            flags.push({
                flag: 'unreachable', diffIds: atom.kind === 'key' || atom.kind === 'colour' ? atom.diffIds : [],
                note: `No key switches to ${targetWords(context, `layer:${atom.abbreviation}/${atom.layer}`)}.`,
            });
        } else if (atom.kind === 'macro') {
            if (!macroReached(context, atom.name)) {
                flags.push({ flag: 'unreachable', diffIds: atom.diffIds, note: `No key, event or other macro starts “${atom.name}”.` });
            }
            // Auto-run: an event macro starts it, so it runs without a key press too.
            if (context.eventCalls.names.has(atom.name) && !isEventMacro(atom.name)) {
                flags.push({ flag: 'runsWithoutKeyPress', diffIds: atom.diffIds, note: `An event macro starts “${atom.name}”.` });
            }
        }
    }
    return flags;
}

/** The notes for each flag, several joined. */
function notesOf(flags: UnitFlag[]): Partial<Record<ReviewFlag, string>> {
    const notes: Partial<Record<ReviewFlag, string[]>> = {};
    for (const { flag, note } of flags) {
        notes[flag] = unique([...notes[flag] ?? [], note]);
    }
    return Object.fromEntries(Object.entries(notes).map(([flag, list]) =>
        [flag, list!.length > 3 ? `${list!.slice(0, 3).join(' ')} And ${list!.length - 3} more.` : list!.join(' ')]));
}

/** A row with these flags added. */
function withFlags(item: ChangeRow, flags: UnitFlag[]): ChangeRow {
    if (!flags.length) {
        return item;
    }
    const notes = notesOf(flags);
    return {
        ...item,
        riskFlags: unique([...item.riskFlags, ...flags.map(entry => entry.flag)]),
        flagNotes: { ...item.flagNotes, ...Object.fromEntries(Object.entries(notes).map(([flag, note]) =>
            [flag, [item.flagNotes[flag as ReviewFlag], note].filter(Boolean).join(' ')])) },
    };
}

function unitRow(context: Context, unit: ChangeUnit, titles: Map<string, string>): ChangeRow {
    const words = unitWords(context, unit);
    const flags = unitFlags(context, unit);
    const own = withFlags(row(context, { id: unit.id, diffIds: unit.diffIds, title: words.title }), flags);
    // Each difference carries the flags that are about it.
    const rows = detailRows(context, unit, own.aiMixed).map(item =>
        withFlags(item, flags.filter(flag => flag.diffIds.some(id => item.diffIds.includes(id)))));
    // A row over a single difference shows its detail itself.
    const only = rows.length === 1 && unit.diffIds.length === 1 ? rows[0] : undefined;
    return {
        ...own,
        ...words,
        unitIds: [unit.id],
        needs: unit.needs.map(id => titles.get(id)!),
        rows: only ? [] : rows,
        ...(only ? { detail: only.detail } : {}),
        picture: unitPicture(context, unit),
    };
}

/**
 * A row that holds others. A keymap subheader is only a name: no tag, flag or words. A layer's keys roll up their AI
 * tags and flags, which the list shows while the row is closed.
 */
function gather(context: Context, holds: ChangeRow['holds'], { id, title, rows }: Pick<ChangeRow, 'id' | 'title' | 'rows'>): ChangeRow {
    const all = row(context, { id, title, diffIds: unique(rows.flatMap(item => item.diffIds)) });
    // What it holds may raise flags its differences don't (Dead key, Deletes, Unreachable).
    const flagNotes: ChangeRow['flagNotes'] = {};
    for (const item of rows) {
        for (const [flag, note] of Object.entries(item.flagNotes)) {
            flagNotes[flag as ReviewFlag] = [flagNotes[flag as ReviewFlag], note].filter(Boolean).join(' ');
        }
    }
    return {
        ...all,
        riskFlags: unique([...all.riskFlags, ...rows.flatMap(item => item.riskFlags)]),
        flagNotes,
        ...(holds === 'keymap' ? { aiTagged: false, aiMixed: false, riskFlags: [] } : {}),
        holds,
        unitIds: unique(rows.flatMap(item => item.unitIds)),
        rows,
    };
}

const keymapOf = (atom: Atom) => 'abbreviation' in atom ? atom.abbreviation : '';

/** A layer's keys as one row when there are several. */
function layerRows(context: Context, prefix: string, keys: Array<[KeyAtom, ChangeRow]>): ChangeRow[] {
    return unique(keys.map(([atom]) => atom.layer)).map(layer => {
        const rows = keys.filter(([atom]) => atom.layer === layer).map(([, item]) => item);
        if (rows.length === 1) {
            return rows[0];
        }
        const held = gather(context, 'keys', { id: `${prefix}/${layer}`, title: `${layerName(layer)} layer: ${rows.length} keys`, rows });
        return { ...held, picture: picture(context, markedKeys(context, held.diffIds)) };
    });
}

/** Units of one area, those about a keymap gathered under it. */
function areaRows(context: Context, area: AreaId, units: Array<[ChangeUnit, ChangeRow]>): ChangeRow[] {
    const whole = (unit: ChangeUnit) => ['keymap', 'macro'].includes(unit.atoms[0].kind) || !keymapOf(unit.atoms[0]);
    const loose = units.filter(([unit]) => whole(unit)).map(([, item]) => item);
    const inKeymaps = units.filter(([unit]) => !whole(unit));
    const groups = unique(inKeymaps.map(([unit]) => keymapOf(unit.atoms[0]))).map(abbreviation => {
        const own = inKeymaps.filter(([unit]) => keymapOf(unit.atoms[0]) === abbreviation);
        const isKey = ([unit]: [ChangeUnit, ChangeRow]) => unit.atoms[0].kind === 'key' || unit.atoms[0].kind === 'colour';
        const id = `${area}:${abbreviation}`;
        const keys = own.filter(isKey).map(([unit, item]) => [unit.atoms[0] as KeyAtom, item] as [KeyAtom, ChangeRow]);
        return {
            ...gather(context, 'keymap', { id, title: keymapName(context, abbreviation), rows: [...own.filter(item => !isKey(item)).map(([, item]) => item), ...layerRows(context, id, keys)] }),
            link: { label: keymapName(context, abbreviation), route: ['/keymap', abbreviation] },
        };
    });
    return [...loose, ...groups];
}

/** Agent's unsaved changes as areas and rows. Takes what buildReview takes. */
export function buildChangeList(input: BuildReviewInput): ChangeList {
    const current = input.config.toJsonObject() as UserConfigurationJson;
    const review = buildReview(input);
    const empty: ChangeList = { areas: [], changes: 0, differences: review.count, aiCount: review.aiCount, problem: '', links: [] };
    try {
        const { units } = findChangeUnits(input.baseline, current);
        const context: Context = {
            input,
            before: nameMacros(input.baseline),
            after: nameMacros(current),
            entries: new Map(review.entries.flatMap(entry => entry.entryIds.map(id => [id, entry] as const))),
            pointers: [], dead: [], eventCalls: { names: new Set(), unknown: false }, commands: '',
        };
        context.pointers = pointers(context.after);
        context.dead = context.pointers.filter(pointer => !exists(context.after, pointer.target));
        context.eventCalls = findEventMacroCalls(context.after.macros);
        context.commands = context.after.macros.flatMap(macro => macro.macroActions)
            .map(action => typeof action.command === 'string' ? action.command : '').join('\n');
        const titles = new Map(units.map(unit => [unit.id, neededTitle(context, unit)]));
        const rows = units.map(unit => [unit, unitRow(context, unit, titles)] as [ChangeUnit, ChangeRow]);
        const areas = (Object.keys(AREA_TITLES) as AreaId[])
            .map(id => ({ id, title: AREA_TITLES[id], rows: areaRows(context, id, rows.filter(([unit]) => unitArea(unit) === id)) }))
            .filter(area => area.rows.length);
        const links = units.map(unit => ({ id: unit.id, needs: unit.needs, title: titles.get(unit.id)! }));
        return { ...empty, areas, changes: units.length, links };
    } catch (error) {
        if (!(error instanceof ReviewUnavailableError)) {
            throw error;
        }
        return { ...empty, problem: error.message };
    }
}
