import '@angular/compiler';
import { Injector, runInInjectionContext } from '@angular/core';
import { Router } from '@angular/router';
import { Actions } from '@ngrx/effects';
import { Action, Store } from '@ngrx/store';
import { createMockStore } from '@ngrx/store/testing';
import { firstValueFrom, of, toArray } from 'rxjs';
import { LogService, type UserConfiguration } from 'uhk-common';

import { DataStorageRepositoryService } from '../src/app/services/datastorage-repository.service';
import { DefaultUserConfigurationService } from '../src/app/services/default-user-configuration.service';
import { DeviceRendererService } from '../src/app/services/device-renderer.service';
import { FileDialogService } from '../src/app/services/file-dialog.service';
import { Uhk80MigratorService } from '../src/app/services/uhk80-migrator.service';
import type { UserConfigurationJson } from '../src/app/mcp/config-diff';
import { ApplyAiUserConfigurationAction } from '../src/app/store/actions/user-config';
import { UserConfigEffects } from '../src/app/store/effects/user-config';

/** What Agent does with the Save to keyboard button after a configuration is put in place as a whole. */
export async function saveButtonAfterApply({ baseline, userConfiguration, saving = false }: {
    baseline: UserConfigurationJson; userConfiguration: UserConfiguration; saving?: boolean;
}): Promise<string[]> {
    const store = createMockStore({ initialState: {
        app: { runningInElectron: true },
        device: { saveToKeyboard: { showButton: true, showProgress: saving } },
        userConfiguration: { userConfiguration, keyboardBaseline: baseline, aiTags: [] },
    } });
    const action: Action = new ApplyAiUserConfigurationAction({ userConfiguration, aiTags: [] });
    const injector = Injector.create({ providers: [
        { provide: Actions, useValue: new Actions(of(action)) },
        { provide: Store, useValue: store },
        { provide: Router, useValue: {} },
        ...[DataStorageRepositoryService, DefaultUserConfigurationService, DeviceRendererService, FileDialogService, LogService,
            Uhk80MigratorService].map(provide => ({ provide, useValue: {} })),
    ] });
    try {
        const effects = runInInjectionContext(injector, () => new UserConfigEffects());
        return (await firstValueFrom(effects.previewUserConfiguration$.pipe(toArray()))).map(emitted => emitted.type);
    } finally {
        injector.destroy();
    }
}
