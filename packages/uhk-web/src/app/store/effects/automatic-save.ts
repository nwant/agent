import { Action, Store } from '@ngrx/store';
import { Observable, OperatorFunction } from 'rxjs';
import { map, withLatestFrom } from 'rxjs/operators';

import { AutomaticSavePausedAction, SaveConfigurationAction } from '../actions/device';
import { AppState, getAiChangesPending } from '../index';

/**
 * Agent saves by itself after some connection changes. While an AI client's changes are unsaved, it pauses that save
 * instead, so those changes reach the keyboard only through a save the user or the AI client chose.
 */
export function automaticSave<T>(store: Store<AppState>): OperatorFunction<T, Action> {
    return (source: Observable<T>) => source.pipe(
        withLatestFrom(store.select(getAiChangesPending)),
        map(([, aiChangesPending]) => aiChangesPending ? new AutomaticSavePausedAction() : new SaveConfigurationAction(true)),
    );
}
