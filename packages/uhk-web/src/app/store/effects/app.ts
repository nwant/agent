import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Action, Store } from '@ngrx/store';
import { Actions, createEffect, ofType } from '@ngrx/effects';
import { concatMap, map, mergeMap, startWith, switchMap, take, tap, withLatestFrom } from 'rxjs/operators';
import { NotifierService } from 'gramli-angular-notifier';

import {
    ApplicationSettings,
    AppStartInfo,
    getLogOptions,
    initBacklightingColorPalette,
    LogService,
    MCP_MAX_PORT,
    MCP_MIN_PORT,
    Notification,
    NotificationType
} from 'uhk-common';
import {
    ActionTypes,
    ApplyAppStartInfoAction,
    AppStartedAction,
    ConfigureMcpAction,
    McpStatusChangedAction,
    DismissUndoNotificationAction,
    LoadApplicationSettingsSuccessAction,
    NavigateTo,
    OpenUrlInNewWindowAction,
    ProcessAppStartInfoAction,
    SaveApplicationSettingsSuccessAction,
    SetAppThemeAction,
    ShowNotificationAction,
    ToggleMinimizeToTrayAction,
    UndoLastAction
} from '../actions/app';
import { ActionTypes as UpdateActionTypes } from '../actions/auto-update-settings';
import { ActionTypes as AdvanceSettingsActionTypes } from '../actions/advance-settings.action';
import { AppRendererService } from '../../services/app-renderer.service';
import { AppUpdateRendererService } from '../../services/app-update-renderer.service';
import { ActionTypes as DeviceActionTypes, StartConnectionPollerAction } from '../actions/device';
import { ActionTypes as SmartMacroDocActionTypes } from '../actions/smart-macro-doc.action';
import { ActionTypes as UserConfigActionTypes } from '../actions/user-config';
import { AppState, getApplicationSettings, getMcpStatus, runningInElectron } from '../index';
import { DataStorageRepositoryService } from '../../services/datastorage-repository.service';
import { McpRendererService } from '../../services/mcp-renderer.service';

@Injectable()
export class ApplicationEffects {
    private readonly actions$ = inject(Actions);
    private readonly appRendererService = inject(AppRendererService);
    private readonly appUpdateRendererService = inject(AppUpdateRendererService);
    private readonly dataStorageRepository = inject(DataStorageRepositoryService);
    private readonly logService = inject(LogService);
    private readonly mcpRendererService = inject(McpRendererService);
    private readonly notifierService = inject(NotifierService);
    private readonly router = inject(Router);
    private readonly store = inject<Store<AppState>>(Store);

    appStart$ = createEffect(() => this.actions$
        .pipe(
            ofType(ActionTypes.AppBootstrapped),
            startWith(new AppStartedAction()),
            tap(() => {
                this.logService.misc('Renderer appStart effect start');
                this.appUpdateRendererService.sendAppStarted();
                this.appRendererService.getAppStartInfo();
                this.logService.misc('Renderer appStart effect end');
            }),
            switchMap(() => this.dataStorageRepository.getApplicationSettings()
                .pipe(
                    map(appSettings => {
                        const settings: ApplicationSettings = {
                            backlightingColorPalette: initBacklightingColorPalette(),
                            checkForUpdateOnStartUp: true,
                            everAttemptedSavingToKeyboard: false,
                            animationEnabled: true,
                            keyboardHalvesAlwaysJoined: false,
                            minimizeToTray: false,
                            ...appSettings
                        };

                        return new LoadApplicationSettingsSuccessAction(settings);
                    })
                )
            )
        )
    );

    appStartInfo$= createEffect(() => this.actions$
        .pipe(
            ofType(ActionTypes.LoadAppStartInfo),
            tap(() => {
                this.appRendererService.getAppStartInfo();
            })
        ),
    { dispatch: false }
    );

    showNotification$ = createEffect(() => this.actions$
        .pipe(
            ofType<ShowNotificationAction>(ActionTypes.AppShowNotification),
            map(action => action.payload),
            tap((notification: Notification) => {
                if (notification.type === NotificationType.Undoable) {
                    return;
                }
                this.notifierService.notify(notification.type, notification.message);
            })
        ),
    { dispatch: false }
    );

    processStartInfo$ = createEffect(() => this.actions$
        .pipe(
            ofType<ProcessAppStartInfoAction>(ActionTypes.AppProcessStartInfo),
            map(action => action.payload),
            mergeMap((appInfo: AppStartInfo) => {
                this.logService.setLogOptions(getLogOptions(appInfo.commandLineArgs));
                this.logService.misc('[AppEffect][processStartInfo] payload:', appInfo);
                return [
                    new ApplyAppStartInfoAction(appInfo),
                    new StartConnectionPollerAction()
                ];
            })
        )
    );

    undoLastNotification$ = createEffect(() => this.actions$
        .pipe(
            ofType<UndoLastAction>(ActionTypes.UndoLast),
            map(action => action.payload),
            mergeMap((action: Action) => [action, new DismissUndoNotificationAction()])
        )
    );

    openConfigFolder$ = createEffect(() => this.actions$.pipe(
        ofType(ActionTypes.OpenConfigFolder),
        tap(() => this.appRendererService.openConfigFolder())
    ), { dispatch: false });

    openUrlInNewWindow$ = createEffect(() => this.actions$
        .pipe(
            ofType<OpenUrlInNewWindowAction>(ActionTypes.OpenUrlInNewWindow),
            withLatestFrom(this.store.select(runningInElectron)),
            tap(([action, inElectron]) => {
                const url = action.payload;

                if (inElectron) {
                    this.appRendererService.openUrl(url);
                } else {
                    window.open(url, '_blank');
                }
            })
        ),
    { dispatch: false }
    );

    saveApplicationSettings$ = createEffect(() => this.actions$
        .pipe(
            ofType(
                ActionTypes.ErrorPanelSizeChanged,
                ActionTypes.SetAppTheme,
                ActionTypes.SetKeyLanguage,
                ActionTypes.SetSharedConfigurationFilePath,
                ActionTypes.SetDetectSharedConfigurationChanges,
                ActionTypes.SetMacroGroupingSettings,
                ActionTypes.ToggleAnimationEnabled,
                ActionTypes.ToggleKeyboardHalvesAlwaysJoined,
                ActionTypes.ToggleMinimizeToTray,
                AdvanceSettingsActionTypes.setBootloaderTimeout,
                AdvanceSettingsActionTypes.toggleAlwaysEnableAdvancedMode,
                UpdateActionTypes.ToggleCheckForUpdateOnStartup,
                DeviceActionTypes.SaveConfiguration,
                SmartMacroDocActionTypes.PanelSizeChanged,
                UserConfigActionTypes.AddColorToBacklightingColorPalette,
                UserConfigActionTypes.DeleteColorFromBacklightingColorPalette,
                UserConfigActionTypes.ModifyColorOfBacklightingColorPalette
            ),
            withLatestFrom(this.store.select(getApplicationSettings)),
            map(([, config]) => config),
            switchMap((config: ApplicationSettings) => this.dataStorageRepository.saveApplicationSettings(config)),
            map(() => new SaveApplicationSettingsSuccessAction())
        )
    );

    setAppTheme$ = createEffect(() => this.actions$
        .pipe(
            ofType<SetAppThemeAction>(ActionTypes.SetAppTheme),
            map(action => action.payload),
            tap(theme => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                if ((window as any).setUhkTheme) {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    (window as any).setUhkTheme(theme);
                }
            })
        ),
    { dispatch: false }
    );

    minimizeToTrayChanged$ = createEffect(() => this.actions$
        .pipe(
            ofType<ToggleMinimizeToTrayAction>(ActionTypes.ToggleMinimizeToTray),
            map(action => action.payload),
            tap((enabled) => {
                this.appRendererService.setMinimizeToTray(enabled);
            })
        ),
    { dispatch: false }
    );

    loadMcpStatus$ = createEffect(() => this.actions$
        .pipe(
            ofType(ActionTypes.LoadApplicationSettingsSuccess),
            concatMap(() => this.store.select(getMcpStatus).pipe(take(1))),
            concatMap(async status => {
                try {
                    return new McpStatusChangedAction(await this.mcpRendererService.getStatus());
                } catch {
                    return new McpStatusChangedAction({ ...status, error: 'Could not load AI access settings. Restart Agent.' });
                }
            })
        )
    );

    // Each change waits for the previous one, so it starts from the settings the main process last confirmed.
    configureMcp$ = createEffect(() => this.actions$
        .pipe(
            ofType<ConfigureMcpAction>(ActionTypes.ConfigureMcp),
            concatMap(action => this.store.select(getMcpStatus).pipe(
                take(1),
                concatMap(async status => {
                    const { enabled, port, allowSave } = status;
                    try {
                        const settings = { enabled, port, allowSave, regenerateToken: false, ...action.payload };
                        return new McpStatusChangedAction(await this.mcpRendererService.configure(settings));
                    } catch {
                        return new McpStatusChangedAction({
                            ...status,
                            error: `Could not update AI access. Choose a port between ${MCP_MIN_PORT} and ${MCP_MAX_PORT}, or restart Agent.`,
                        });
                    }
                })
            ))
        )
    );

    navigateTo$ = createEffect(() => this.actions$
        .pipe(
            ofType<NavigateTo>(ActionTypes.NavigateTo),
            map(action => action.payload),
            tap(payload => {
                setTimeout(() => {
                    this.logService.misc('[AppEffects] navigate to', payload);
                    this.router.navigate(payload.commands, payload.extras);
                }, 10);
            })
        ),
    { dispatch: false }
    );
}
