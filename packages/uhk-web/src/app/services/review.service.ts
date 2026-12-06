import { inject, Injectable } from '@angular/core';
import { createSelector, Store } from '@ngrx/store';
import { Observable, take } from 'rxjs';
import { HalvesInfo, KeyboardLayout, KeystrokeType, LayerName, Module, UhkThemeColors, UserConfiguration } from 'uhk-common';

import type { ChangeNames } from '../mcp/describe-changes';
import { buildReview, discardEntries, ReviewDiscardError, type BuildReviewInput, type Review } from '../mcp/review';
import { OperatingSystem } from '../models/operating-system';
import type { UserConfigurationJson } from '../mcp/config-diff';
import { buildChangeList, type ChangeList } from '../review/change-list';
import { findChangeUnits, ReviewUnavailableError } from '../review/change-units';
import { composeConfiguration, discardUnits, type ComposeInput } from '../review/compose';
import {
    AppState, deviceState, getAiTags, getDefaultUserConfiguration, getHalvesInfo, getKeyboardBaseline, getKeyboardLayout, getMcpDeviceInfo,
    getOperatingSystem, getUhkThemeColors, getUnsavedChanges, getUserConfiguration, isUserConfigLoading, isUserConfigSaving,
} from '../store';
import { SaveConfigurationAction } from '../store/actions/device';
import { ApplyAiUserConfigurationAction, LoadConfigFromDeviceAction } from '../store/actions/user-config';
import { getDefaultQwertyKeyLabel } from '../util/get-default-key-label';
import { MapperService } from './mapper.service';

/** Nathan's rule for Discard all: a keyboard to reload from, and nothing loading or saving. */
export const canDiscardUnsavedChanges = createSelector(
    getMcpDeviceInfo, isUserConfigLoading, isUserConfigSaving, deviceState,
    (info, loading, saving, device) => Boolean(info?.connected) && !loading && !saving && !device.modifiedConfigWhileSaved,
);

/** What Review changes draws its keyboard picture from. */
export interface ReviewKeyboard {
    halvesInfo: HalvesInfo;
    layout: KeyboardLayout;
    themeColors: UhkThemeColors;
    /** The keymap Agent shows when a change has no picture of its own. */
    defaultKeymap: string;
    /** A layer's keys as they will be after saving ('agent') or as they are on the keyboard now ('keyboard'). */
    modules(side: 'agent' | 'keyboard', keymap: string, layer: string): Module[] | undefined;
}

/**
 * The review of Agent's unsaved changes, for Agent's Review changes page and the Review changes MCP app (through
 * ReviewToolsService), describing its entries and discarding from it.
 */
@Injectable({ providedIn: 'root' })
export class ReviewService {
    private readonly store = inject<Store<AppState>>(Store);
    private readonly mapper = inject(MapperService);

    /** What the review and the change list are built from; undefined until Agent has read the keyboard. */
    private readonly input = this.selectInput();

    /** The review; undefined until Agent has read the keyboard. */
    readonly review$: Observable<Review | undefined> = this.store.select(createSelector(this.input, input => input && buildReview(input)));

    /** The same changes by area, for Agent's Review changes page; undefined until Agent has read the keyboard. */
    readonly changeList$: Observable<ChangeList | undefined> = this.store.select(createSelector(this.input, input => input && buildChangeList(input)));

    readonly canDiscard$ = this.store.select(canDiscardUnsavedChanges);

    /** The keyboard picture's inputs; undefined until Agent has read the keyboard. */
    readonly keyboard$: Observable<ReviewKeyboard | undefined> = this.store.select(createSelector(
        getHalvesInfo, getKeyboardLayout, getUhkThemeColors, getUserConfiguration, getKeyboardBaseline,
        (halvesInfo, layout, themeColors, config, baseline): ReviewKeyboard | undefined => {
            if (!baseline) {
                return undefined;
            }
            let onKeyboard: UserConfiguration | undefined;
            const sides = {
                agent: () => config,
                // Built when first asked for: most changes are drawn from Agent's side.
                keyboard: () => onKeyboard ??= new UserConfiguration().fromJsonObject(structuredClone(baseline)),
            };
            return {
                halvesInfo, layout, themeColors,
                defaultKeymap: config.keymaps.find(keymap => keymap.isDefault)?.abbreviation ?? config.keymaps[0]?.abbreviation ?? '',
                modules: (side, keymap, layer) => sides[side]().keymaps.find(item => item.abbreviation === keymap)
                    ?.layers.find(item => LayerName[item.id] === layer)?.modules,
            };
        },
    ));

    review(): Review | undefined {
        let review: Review | undefined;
        this.review$.pipe(take(1)).subscribe(current => review = current);
        return review;
    }

    canDiscard(): boolean {
        let can = false;
        this.canDiscard$.pipe(take(1)).subscribe(current => can = current);
        return can;
    }

    /** Discard all: reload the configuration from the keyboard. False when it can't now. */
    discardAll(): boolean {
        if (!this.canDiscard()) {
            return false;
        }
        this.store.dispatch(new LoadConfigFromDeviceAction());
        return true;
    }

    /** Puts one entry of the review back to what the keyboard has. Throws ReviewDiscardError with a message for the user. */
    discard(id: string): void {
        const entry = this.review()?.entries.find(item => item.id === id);
        if (!entry) {
            throw new ReviewDiscardError('That change isn\'t unsaved any more.');
        }
        if (!entry.discardable || !this.canDiscard()) {
            throw new ReviewDiscardError('This change can\'t be discarded on its own now. Use Discard all, or change it back by hand in Agent.');
        }
        const state = this.state();
        const next = discardEntries(getUserConfiguration(state), getKeyboardBaseline(state), [entry]);
        // Keeps the user's place in Agent; AI tags of what went back drop out by themselves.
        this.store.dispatch(new ApplyAiUserConfigurationAction({ userConfiguration: next, aiTags: getAiTags(state) ?? [] }));
    }

    /**
     * Discard selected: puts these changes back to what the keyboard has, with whatever can't stay without them. The
     * rest stay unsaved. Throws ReviewUnavailableError with a message for the user.
     */
    discardChanges(ids: string[]): void {
        if (!this.canDiscard()) {
            throw new ReviewUnavailableError('Changes can\'t be discarded now: connect the keyboard and wait for Agent to finish loading or saving.');
        }
        const state = this.state();
        const { config } = discardUnits(this.composeInput(state), ids);
        // Keeps the user's place in Agent; AI tags of what went back drop out by themselves.
        this.store.dispatch(new ApplyAiUserConfigurationAction({ userConfiguration: config, aiTags: getAiTags(state) ?? [] }));
    }

    /**
     * Save selected: writes the keyboard's configuration with these changes and whatever they need, through Agent's
     * usual save (its checks and confirmation included). The rest stay unsaved. Throws ReviewUnavailableError.
     */
    saveChanges(ids: string[]): void {
        if (!this.canDiscard()) {
            throw new ReviewUnavailableError('Changes can\'t be saved now: connect the keyboard and wait for Agent to finish loading or saving.');
        }
        const { config } = composeConfiguration(this.composeInput(this.state()), ids);
        this.store.dispatch(new SaveConfigurationAction(true, false, config.toJsonObject() as UserConfigurationJson));
    }

    private composeInput(state: AppState): ComposeInput {
        const baseline = getKeyboardBaseline(state);
        if (!baseline) {
            throw new ReviewUnavailableError('Agent doesn\'t know what is on the keyboard yet.');
        }
        const current = getUserConfiguration(state).toJsonObject() as UserConfigurationJson;
        return { baseline, current, changes: findChangeUnits(baseline, current) };
    }

    private state(): AppState {
        let state: AppState;
        this.store.pipe(take(1)).subscribe(current => state = current);
        return state;
    }

    private selectInput() {
        return createSelector(
            getUnsavedChanges, getKeyboardBaseline, getUserConfiguration, getDefaultUserConfiguration, getOperatingSystem,
            (changes, baseline, config, defaultUserConfiguration, os): BuildReviewInput | undefined => {
                if (!changes || !baseline) {
                    return undefined;
                }
                const names: ChangeNames = {
                    keyLabel: (moduleId, keyId) => getDefaultQwertyKeyLabel({ defaultUserConfiguration, moduleId, keyId, mapper: this.mapper }),
                    scancode: (scancode, type) => this.mapper.scanCodeToText(scancode, type === 'media' ? KeystrokeType.longMedia
                        : type === 'system' ? KeystrokeType.system : KeystrokeType.basic).join(' '),
                    mac: os === OperatingSystem.Mac,
                };
                return { changes, baseline, config, names };
            },
        );
    }
}

