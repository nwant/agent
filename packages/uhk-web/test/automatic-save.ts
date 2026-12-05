import '@angular/compiler';
import { Injector, runInInjectionContext } from '@angular/core';
import { Router } from '@angular/router';
import { Actions } from '@ngrx/effects';
import { Action, Store } from '@ngrx/store';
import { createMockStore } from '@ngrx/store/testing';
import { firstValueFrom, Observable, of, toArray } from 'rxjs';
import { LogService } from 'uhk-common';

import { DataStorageRepositoryService } from '../src/app/services/datastorage-repository.service';
import { DefaultUserConfigurationService } from '../src/app/services/default-user-configuration.service';
import { DeviceRendererService } from '../src/app/services/device-renderer.service';
import { FileDialogService } from '../src/app/services/file-dialog.service';
import { Uhk80MigratorService } from '../src/app/services/uhk80-migrator.service';
import { AppRendererService } from '../src/app/services/app-renderer.service';
import { AutomaticSavePausedAction, SaveToKeyboardSuccessFailed } from '../src/app/store/actions/device';
import {
    DeleteHostConnectionAction, DeleteHostConnectionSuccessAction, DonglePairingSuccessAction, StartDonglePairingAction,
} from '../src/app/store/actions/dongle-pairing.action';
import { AddNewPairedDevicesToHostConnectionsAction } from '../src/app/store/actions/user-config';
import { DeviceEffects } from '../src/app/store/effects/device';
import { DonglePairingEffect } from '../src/app/store/effects/dongle-pairing.effect';
import { getAiChangesPending } from '../src/app/store';
import { UserConfigEffects } from '../src/app/store/effects/user-config';
import * as fromDevice from '../src/app/store/reducers/device';
import * as fromDongle from '../src/app/store/reducers/dongle-pairing.reducer';
import * as fromUserConfig from '../src/app/store/reducers/user-configuration';

export const reducers = { device: fromDevice, dongle: fromDongle, userConfig: fromUserConfig };
export const actions = {
    AutomaticSavePausedAction, DeleteHostConnectionAction, DeleteHostConnectionSuccessAction, DonglePairingSuccessAction,
    SaveToKeyboardSuccessFailed, StartDonglePairingAction,
};

async function run<T>(
    action: Action, effectsClass: new () => T, select: (effects: T) => Observable<Action>, aiChangesPending = false,
): Promise<Action[]> {
    const store = createMockStore({ initialState: {}, selectors: [{ selector: getAiChangesPending, value: aiChangesPending }] });
    const injector = Injector.create({ providers: [
        { provide: Actions, useValue: new Actions(of(action)) },
        { provide: Store, useValue: store },
        ...[
            AppRendererService, DataStorageRepositoryService, DefaultUserConfigurationService, DeviceRendererService, FileDialogService, LogService,
            Uhk80MigratorService,
        ].map(provide => ({ provide, useValue: {} })),
        { provide: Router, useValue: { navigate: () => Promise.resolve(true) } },
    ] });
    try {
        const effects = runInInjectionContext(injector, () => new effectsClass());
        return await firstValueFrom(select(effects).pipe(toArray()));
    } finally {
        injector.destroy();
    }
}

export const automaticSaves = {
    'adding newly paired Bluetooth devices': (aiChangesPending: boolean) =>
        run(new AddNewPairedDevicesToHostConnectionsAction(), UserConfigEffects, effects => effects.addNewPairedDevives$, aiChangesPending),
    'deleting a host connection': (aiChangesPending: boolean) => run(
        new DeleteHostConnectionSuccessAction({ index: 0, address: '' }), DonglePairingEffect, effects => effects.deleteHostConnectionSuccess$,
        aiChangesPending),
    'pairing a dongle': (aiChangesPending: boolean) =>
        run(new DonglePairingSuccessAction(''), DonglePairingEffect, effects => effects.donglePairingSuccess$, aiChangesPending),
};

/** The notice Agent shows when it pauses an automatic save. */
export function runPausedNotice(): Promise<Action[]> {
    return run(new AutomaticSavePausedAction(), DeviceEffects, effects => effects.automaticSavePaused$);
}

