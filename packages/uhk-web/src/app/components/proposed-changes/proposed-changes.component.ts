import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Store } from '@ngrx/store';

import { ReviewDiscardError, type ReviewEntry } from '../../mcp/review';
import { ReviewService } from '../../services/review.service';
import { AppState, isUserConfigLoading } from '../../store';
import { ReviewUnavailableError } from '../../review/change-units';
import { ChangeListComponent, type SelectionAction } from '../change-list/change-list.component';
import { ReviewChangesComponent } from '../review-changes/review-changes.component';

/**
 * Agent's Review changes page: the changes by area. While that view is being built, the earlier one (Nathan's, shared
 * with the Review changes MCP app) is a switch away, with its Discard on each entry.
 */
@Component({
    selector: 'proposed-changes',
    imports: [AsyncPipe, ChangeListComponent, ReviewChangesComponent],
    templateUrl: './proposed-changes.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    // A column the height of the window: the title and keyboard stay put, and only the list scrolls.
    host: { class: 'container-fluid full-screen-component d-flex flex-column overflow-hidden' },
})
export class ProposedChangesComponent {
    private readonly reviews = inject(ReviewService);

    readonly loading$ = inject<Store<AppState>>(Store).select(isUserConfigLoading);
    readonly canDiscard$ = this.reviews.canDiscard$;
    readonly review$ = this.reviews.review$;
    readonly changeList$ = this.reviews.changeList$;
    readonly keyboard$ = this.reviews.keyboard$;
    readonly earlier = signal(false);
    readonly error = signal('');

    discard(entry: ReviewEntry): void {
        this.error.set('');
        try {
            this.reviews.discard(entry.id);
        } catch (error) {
            if (!(error instanceof ReviewDiscardError)) {
                throw error;
            }
            this.error.set(error.message);
        }
    }

    /** Discard selected or Save selected from the grouped list. */
    act({ action, ids }: SelectionAction): void {
        this.error.set('');
        try {
            if (action === 'discard') {
                this.reviews.discardChanges(ids);
            } else {
                this.reviews.saveChanges(ids);
            }
        } catch (error) {
            if (!(error instanceof ReviewUnavailableError)) {
                throw error;
            }
            this.error.set(error.message);
        }
    }

    discardAll(): void {
        this.error.set('');
        this.reviews.discardAll();
    }

    switchView(): void {
        this.error.set('');
        this.earlier.set(!this.earlier());
    }
}
