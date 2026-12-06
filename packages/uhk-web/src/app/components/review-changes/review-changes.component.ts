import { JsonPipe, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NgbTooltip } from '@ng-bootstrap/ng-bootstrap';

import type { Review, ReviewEntry, ReviewLink } from '../../mcp/review';
import { RISK_FLAG_DESCRIPTIONS, RISK_FLAG_LABELS } from '../../mcp/risk-flag-labels';

/** From this many entries there is a list on top, each line leading to its entry. */
const SUMMARY_FROM = 6;

/**
 * Nathan's review of Agent's unsaved changes, one component for Agent's Review changes page and the Review changes MCP
 * app: what changed on top of each entry, then Nathan's title, links, badges and exact detail, Discard per entry, and
 * Discard all at the bottom. The two differ in their links (Agent's router, or asking Agent to open the screen) and in
 * Save: the app has its own button, Agent's page relies on Agent's Save to keyboard, which floats over every screen.
 */
@Component({
    selector: 'review-changes',
    imports: [JsonPipe, NgbTooltip, NgTemplateOutlet, RouterLink],
    templateUrl: './review-changes.component.html',
    styleUrl: './review-changes.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReviewChangesComponent {
    readonly review = input.required<Review>();
    /** 'agent': router links. 'app': links go out as `open` events, and there is a Save button. */
    readonly mode = input<'agent' | 'app'>('agent');
    /** Save and Discard off while something runs. */
    readonly busy = input(false);
    readonly canSave = input(false);
    readonly canDiscard = input(false);

    readonly open = output<ReviewLink>();
    readonly discard = output<ReviewEntry>();
    readonly discardAll = output<void>();
    readonly save = output<void>();

    readonly riskLabels = RISK_FLAG_LABELS;
    readonly riskDescriptions = RISK_FLAG_DESCRIPTIONS;
    /** The entry whose discard waits for a yes. */
    readonly confirming = signal('');
    readonly confirmingAll = signal(false);

    showSummary(): boolean {
        return this.review().entries.length >= SUMMARY_FROM;
    }

    anchor(entry: ReviewEntry): string {
        return 'review-' + entry.id.replace(/[^a-zA-Z0-9]+/g, '-');
    }

    jumpTo(entry: ReviewEntry): void {
        document.getElementById(this.anchor(entry))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    confirmDiscardAll(): void {
        this.confirmingAll.set(false);
        this.discardAll.emit();
    }

    confirmDiscard(entry: ReviewEntry): void {
        this.confirming.set('');
        this.discard.emit(entry);
    }
}
