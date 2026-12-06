import { JsonPipe, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, linkedSignal, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { BacklightingMode, LayerName } from 'uhk-common';

import { RISK_FLAG_DESCRIPTIONS, RISK_FLAG_LABELS } from '../../mcp/risk-flag-labels';
import type { ChangeArea, ChangeList, ChangeRow, ChangeType, PicturePlace, ReviewFlag } from '../../review/change-list';
import { withDependents, withNeeds } from '../../review/change-units';
import type { ReviewKeyboard } from '../../services/review.service';
import { KeyboardSvgModule } from '../svg/keyboard-svg.module';
import { ReviewMarksDirective } from './review-marks.directive';

/** A row opens with this many rows under it; the rest are behind a button. */
const ROWS_AT_FIRST = 60;

/** The badge for each flag: a short name; the hover says what it means (REVIEW-CHANGES.md, Flags). */
const FLAG_LABELS: Record<ReviewFlag, string> = {
    ...RISK_FLAG_LABELS,
    deadKey: 'Dead key',
    deletes: 'Deletes',
    unreachable: 'Unreachable',
};

const FLAG_DESCRIPTIONS: Record<ReviewFlag, string> = {
    ...RISK_FLAG_DESCRIPTIONS,
    deadKey: 'Points to a layer, keymap or macro that won\'t be there after saving.',
    deletes: 'Removes a layer, keymap or macro.',
    unreachable: 'Nothing leads to it: no key, keymap switch or event reaches it.',
};

/** Red could lock you out, act on its own, open a way into the computer or leave something broken; yellow is worth a look. */
const FLAG_COLOURS: Record<ReviewFlag, 'red' | 'yellow'> = {
    runsWithoutKeyPress: 'red',
    lockout: 'red',
    opensLauncherOrShell: 'red',
    deadKey: 'red',
    typesIntoHost: 'yellow',
    cannotBeChecked: 'yellow',
    changesKeyboard: 'yellow',
    deletes: 'yellow',
    unreachable: 'yellow',
};

/** On nearly every setting and layer key, so it says little: the design drops it. */
const UNSHOWN_FLAGS: ReadonlySet<ReviewFlag> = new Set(['changesKeyboard']);

const flagsOf = (row: ChangeRow) => row.riskFlags.filter(flag => !UNSHOWN_FLAGS.has(flag));

/** The filters above the list, in groups: what happened, who made it, how risky. */
type FilterId = ChangeType | 'ai' | 'user' | 'red' | 'yellow';

const FILTER_LABELS: Record<FilterId, string> = {
    added: 'Added', changed: 'Changed', removed: 'Removed', ai: 'AI', user: 'User', red: 'Red', yellow: 'Yellow',
};

const FILTER_GROUPS: FilterId[][] = [['added', 'changed', 'removed'], ['ai', 'user'], ['red', 'yellow']];

/** Whether a change counts under a filter. */
function matches(row: ChangeRow, id: FilterId): boolean {
    switch (id) {
        case 'ai':
            return row.aiTagged;
        case 'user':
            return !row.aiTagged || row.aiMixed;
        case 'red':
        case 'yellow':
            return flagsOf(row).some(flag => FLAG_COLOURS[flag] === id);
        default:
            return row.change === id;
    }
}

/** The changes under these rows, not the rows that only hold them. */
const changesIn = (rows: ChangeRow[]): ChangeRow[] => rows.flatMap(row => row.holds ? changesIn(row.rows) : [row]);

/**
 * The rows with only the changes that pass: each change whole, and what holds them. Within a group any filter passes
 * (Added or Removed); across groups all must (Removed and Red).
 */
function filterRows(rows: ChangeRow[], on: ReadonlySet<FilterId>): ChangeRow[] {
    const passes = (row: ChangeRow) => FILTER_GROUPS.every(group => {
        const chosen = group.filter(id => on.has(id));
        return !chosen.length || chosen.some(id => matches(row, id));
    });
    return rows.flatMap(row => {
        if (!row.holds) {
            return passes(row) ? [row] : [];
        }
        const inside = filterRows(row.rows, on);
        return inside.length ? [{ ...row, rows: inside }] : [];
    });
}

/** Discard selected or Save selected, on these changes (row ids). */
export interface SelectionAction {
    action: 'discard' | 'save';
    ids: string[];
}

/** What the keyboard on top shows: one layer with its marked keys, or a greyed keyboard when a change has no picture. */
interface Shown {
    picture?: PicturePlace;
    modules: ReturnType<ReviewKeyboard['modules']>;
}

/**
 * Agent's unsaved changes by area under a keyboard picture. Selecting a change (a click, or previous / next) shows that
 * one change on the keyboard; each row opens onto what is inside it. Discard all at the bottom.
 */
@Component({
    selector: 'change-list',
    imports: [JsonPipe, KeyboardSvgModule, NgbTooltip, NgTemplateOutlet, ReviewMarksDirective, RouterLink],
    templateUrl: './change-list.component.html',
    styleUrl: './change-list.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { class: 'd-flex flex-column', '(window:keydown)': 'onKey($event)' },
})
export class ChangeListComponent {
    readonly list = input.required<ChangeList>();
    readonly keyboard = input<ReviewKeyboard>();
    readonly canDiscard = input(false);

    readonly discardAll = output<void>();
    readonly selection = output<SelectionAction>();

    readonly riskLabels = FLAG_LABELS;
    readonly flagColours = FLAG_COLOURS;
    readonly typeLabels: Record<ChangeType, string> = { added: 'Added', changed: 'Changed', removed: 'Removed' };
    readonly plainBacklighting = BacklightingMode.FunctionalBacklighting;
    readonly confirmingAll = signal(false);
    /** Rows opened or closed from how they start (a row that holds others starts open), and rows showing everything under them. */
    readonly flipped = signal<ReadonlySet<string>>(new Set());
    readonly complete = signal<ReadonlySet<string>>(new Set());
    /** The row whose change the keyboard shows; the first change until one is picked. */
    readonly chosen = signal<string | undefined>(undefined);

    /** The filters turned on. */
    readonly filters = signal<ReadonlySet<FilterId>>(new Set());
    readonly emptyFilters: ReadonlySet<FilterId> = new Set();

    /** The areas as listed: all of them, or only the changes that pass the filters. */
    readonly areas = computed((): ChangeArea[] => {
        const { areas } = this.list();
        const on = this.filters();
        return on.size
            ? areas.map(area => ({ ...area, rows: filterRows(area.rows, on) })).filter(area => area.rows.length)
            : areas;
    });

    /** The changes in list order, for previous / next: each row that is a change, not the rows that only hold them. */
    readonly steps = computed(() => this.areas().flatMap(area => changesIn(area.rows)));

    /** Every change, filtered or not. */
    readonly allChanges = computed(() => this.list().areas.flatMap(area => changesIn(area.rows)));

    readonly changeIds = computed(() => new Set(this.allChanges().map(row => row.id)));

    /** The filter chips by group, each with how many changes it would show. */
    readonly chips = computed(() => {
        const all = this.allChanges();
        return FILTER_GROUPS.map(group => group.map(id => ({ id, label: FILTER_LABELS[id], count: all.filter(row => matches(row, id)).length })));
    });

    readonly rowsById = computed(() => {
        const all = new Map<string, ChangeRow>();
        const walk = (rows: ChangeRow[]) => rows.forEach(row => {
            all.set(row.id, row);
            walk(row.rows);
        });
        this.areas().forEach(area => walk(area.rows));
        return all;
    });

    readonly selected = computed(() => this.rowsById().get(this.chosen() ?? '') ?? this.steps()[0]);

    readonly step = computed(() => this.steps().indexOf(this.selected()!));

    /** The keymap layer picked in the strips; back to where the change starts whenever another change is selected. */
    readonly picked = linkedSignal<ChangeRow | undefined, PicturePlace | undefined>({ source: this.selected, computation: () => undefined });

    /** The keymap layer the keyboard shows: the one picked, or where the selected change starts. */
    readonly place = computed(() => {
        const picture = this.selected()?.picture;
        const picked = this.picked();
        return picture && (picture.places.find(place => place === picked)
            ?? picture.places.find(place => place.keymap === picture.keymap && place.layer === picture.layer));
    });

    /** The keymap strip: each keymap the change touches, once. */
    readonly keymapTabs = computed(() => {
        const places = this.selected()?.picture?.places ?? [];
        return places.filter((place, index) => places.findIndex(item => item.keymap === place.keymap) === index);
    });

    /** The layer strip: the layers the change touches in the keymap shown. */
    readonly layerTabs = computed(() => {
        const place = this.place();
        return (this.selected()?.picture?.places ?? []).filter(item => item.keymap === place?.keymap);
    });

    readonly shown = computed((): Shown | undefined => {
        const keyboard = this.keyboard();
        if (!keyboard) {
            return undefined;
        }
        const picture = this.place();
        if (picture) {
            return { picture, modules: keyboard.modules(picture.side, picture.keymap, picture.layer) };
        }
        return { modules: keyboard.modules('agent', keyboard.defaultKeymap, LayerName[LayerName.base]) };
    });

    /**
     * The keyboard drawn as bright as the key backlight will be: full at 255, never so dark the keys can't be told
     * apart. None when the change isn't to the brightness.
     */
    brightness(value: number | null | undefined): string | null {
        return value == null ? null : `brightness(${(0.15 + 0.85 * value / 255).toFixed(2)})`;
    }

    /** "23 changes / 29 differences". */
    readonly counts = computed(() => {
        const { changes, differences } = this.list();
        const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
        return `${plural(changes, 'change')} / ${plural(differences, 'difference')}`;
    });

    /**
     * The changes ticked, by row id. When the list changes, ticks on changes that are gone (saved, discarded) drop out,
     * so a change made again later doesn't come back ticked; the rest stay, so a cancelled save keeps them.
     */
    readonly ticked = linkedSignal<ChangeList, ReadonlySet<string>>({
        source: this.list,
        computation: (list, previous) => {
            const ids = new Set(list.links.map(link => link.id));
            return new Set([...previous?.value ?? []].filter(id => ids.has(id)));
        },
    });
    readonly tickedNow = computed(() => [...this.ticked()]);
    /** Ticked but hidden by the filters: still acted on, so the footer says so. */
    readonly tickedHidden = computed(() => {
        const shown = new Set(this.steps().map(row => row.id));
        return this.tickedNow().filter(id => !shown.has(id)).length;
    });
    readonly allShownTicked = computed(() => {
        const ticked = new Set(this.tickedNow());
        return this.steps().length > 0 && this.steps().every(row => ticked.has(row.id));
    });
    readonly someShownTicked = computed(() => {
        const ticked = new Set(this.tickedNow());
        return this.steps().some(row => ticked.has(row.id));
    });
    /** Which button is waiting for a yes. */
    readonly confirming = signal<SelectionAction['action'] | undefined>(undefined);

    /**
     * What goes along with the ticked changes: for a discard, what can't stay without them; for a save, what they
     * can't be kept without. Named as in "Can only be kept together with".
     */
    readonly alongWith = computed(() => {
        const action = this.confirming();
        const { links } = this.list();
        const ids = this.tickedNow();
        if (!action || !ids.length) {
            return [];
        }
        const all = action === 'discard' ? withDependents({ units: links }, ids) : withNeeds({ units: links }, ids);
        const titles = new Map(links.map(link => [link.id, link.title]));
        return [...all].filter(id => !ids.includes(id)).map(id => titles.get(id) ?? id);
    });

    isTicked(row: ChangeRow): boolean {
        return this.ticked().has(row.id);
    }

    tick(row: ChangeRow, on: boolean): void {
        const next = new Set(this.ticked());
        if (on) {
            next.add(row.id);
        } else {
            next.delete(row.id);
        }
        this.ticked.set(next);
        this.confirming.set(undefined);
    }

    /** Select all ticks what the filters show, and only that. */
    tickAllShown(on: boolean): void {
        const next = new Set(this.ticked());
        this.steps().forEach(row => on ? next.add(row.id) : next.delete(row.id));
        this.ticked.set(next);
        this.confirming.set(undefined);
    }

    confirmSelection(): void {
        const action = this.confirming();
        const ids = this.tickedNow();
        if (!action || !ids.length) {
            return;
        }
        this.selection.emit({ action, ids });
        this.confirming.set(undefined);
    }

    toggleFilter(id: FilterId): void {
        const next = new Set(this.filters());
        if (!next.delete(id)) {
            next.add(id);
        }
        this.filters.set(next);
    }

    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

    /** Show another keymap the change touches: on the same layer if the change touches it there, otherwise its first. */
    pickKeymap(keymap: string): void {
        const places = this.selected()?.picture?.places ?? [];
        const layer = this.place()?.layer;
        this.picked.set(places.find(place => place.keymap === keymap && place.layer === layer) ?? places.find(place => place.keymap === keymap));
    }

    /** A keymap row only holds what changed in it, so it stays open. */
    canOpen(row: ChangeRow): boolean {
        return row.holds !== 'keymap' && (row.rows.length > 0 || !!row.detail && row.detail.kind !== 'none');
    }

    isOpen(row: ChangeRow): boolean {
        return row.holds === 'keymap' || !!row.holds !== this.flipped().has(row.id);
    }

    toggle(row: ChangeRow): void {
        const next = new Set(this.flipped());
        if (!next.delete(row.id)) {
            next.add(row.id);
        }
        this.flipped.set(next);
    }

    /**
     * A click anywhere on a row (its title, badges or words, not what opens under it): show it on the keyboard, and
     * open or close it. Clicking the shown row only opens or closes it. A keymap row only holds others, so it does nothing.
     */
    clickRow(row: ChangeRow, event: MouseEvent): void {
        if (row.holds === 'keymap' || (event.target as HTMLElement).closest('a') || window.getSelection()?.toString()) {
            return;
        }
        if (this.canOpen(row) && (this.selected() === row || !this.isOpen(row))) {
            this.toggle(row);
        }
        this.chosen.set(row.id);
    }

    /**
     * Flags show once, where they belong. A row that holds others shows its children's flags only while it's closed;
     * open, it keeps only those no child carries. A keymap subheader never shows any.
     */
    shownFlags(row: ChangeRow): ReviewFlag[] {
        if (row.holds === 'keymap') {
            return [];
        }
        const flags = flagsOf(row);
        return row.rows.length && this.isOpen(row) ? flags.filter(flag => !row.rows.some(item => item.riskFlags.includes(flag))) : flags;
    }

    /** The flags past the first two, named in full. */
    moreFlags(row: ChangeRow): string {
        return this.shownFlags(row).slice(2).map(flag => `${FLAG_LABELS[flag]}: ${this.flagHover(row, flag)}`).join(' ');
    }

    /** What a flag means, and what it's about here. */
    flagHover(row: ChangeRow, flag: ReviewFlag): string {
        return [FLAG_DESCRIPTIONS[flag], row.flagNotes[flag]].filter(Boolean).join(' ');
    }

    /**
     * Who made it: "AI", "User", or both for a mixed change. A change always shows its own; a holder only while closed,
     * rolled up from what it holds; a difference only "AI", and only inside a mixed change (the list leaves it off
     * otherwise).
     */
    who(row: ChangeRow): ('AI' | 'User')[] {
        if (row.holds === 'keymap' || (row.holds && this.isOpen(row))) {
            return [];
        }
        if (!row.holds && !this.changeIds().has(row.id)) {
            return row.aiTagged ? ['AI'] : [];
        }
        return !row.aiTagged ? ['User'] : row.aiMixed ? ['AI', 'User'] : ['AI'];
    }

    /** The change previous (-1) or next (1) goes to, if there is one. */
    target(by: number): ChangeRow | undefined {
        const steps = this.steps();
        const selected = this.selected();
        if (!selected) {
            return undefined;
        }
        // From a row that holds others, next is the first change inside it and previous the one before that.
        const at = this.step() >= 0 ? this.step() : steps.indexOf(this.firstInside(selected)) - (by > 0 ? 1 : 0);
        const next = steps[at + by];
        return next === selected ? undefined : next;
    }

    go(by: number): void {
        const next = this.target(by);
        if (!next) {
            return;
        }
        this.chosen.set(next.id);
        // Bring it into view, opening a row of keys it's inside if that was closed.
        const holder = this.holderOf(next);
        if (holder && !this.isOpen(holder)) {
            this.toggle(holder);
        }
        requestAnimationFrame(() => this.host.nativeElement
            .querySelector(`[data-row="${CSS.escape(next.id)}"]`)
            ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    }

    onKey(event: KeyboardEvent): void {
        const target = event.target as HTMLElement | null;
        if (event.altKey || event.ctrlKey || event.metaKey || target?.closest('input, textarea, select, [contenteditable]')) {
            return;
        }
        const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (by) {
            event.preventDefault();
            this.go(by);
        }
    }

    shownRows(row: ChangeRow): ChangeRow[] {
        return this.complete().has(row.id) ? row.rows : row.rows.slice(0, ROWS_AT_FIRST);
    }

    showAll(row: ChangeRow): void {
        this.complete.set(new Set(this.complete()).add(row.id));
    }

    confirmDiscardAll(): void {
        this.confirmingAll.set(false);
        this.discardAll.emit();
    }

    private firstInside(row: ChangeRow): ChangeRow {
        return row.holds && row.rows.length ? this.firstInside(row.rows[0]) : row;
    }

    private holderOf(row: ChangeRow): ChangeRow | undefined {
        return [...this.rowsById().values()].find(item => item.holds === 'keys' && item.rows.includes(row));
    }
}
