import { Injectable, NgZone, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Action, Store } from '@ngrx/store';

import { AppStartInfo, IpcEvents, LogService, NotificationType } from 'uhk-common';
import { distinctUntilChanged, map } from 'rxjs/operators';

import { AppState, getUnsavedChanges } from '../store';
import { ElectronMainLogReceivedAction, ProcessAppStartInfoAction, ShowNotificationAction } from '../store/actions/app';
import { IpcCommonRenderer } from './ipc-common-renderer';

@Injectable()
export class AppRendererService {
    private readonly ipcRenderer = inject(IpcCommonRenderer);
    private readonly logService = inject(LogService);
    private readonly store = inject<Store<AppState>>(Store);
    private readonly zone = inject(NgZone);
    private readonly router = inject(Router);

    constructor() {
        this.registerEvents();
        // Agent's main process asks before quitting while anything is unsaved.
        this.store.select(getUnsavedChanges)
            .pipe(map(changes => changes?.length ?? 0), distinctUntilChanged())
            .subscribe(count => this.ipcRenderer.send(IpcEvents.app.unsavedChangesChanged, count));
        this.logService.misc('[AppRendererService] init success ');
    }

    getAppStartInfo() {
        this.logService.misc('[AppRendererService] getAppStartInfo');
        this.ipcRenderer.send(IpcEvents.app.getAppStartInfo);
    }

    exit() {
        this.logService.misc('[AppRendererService] exit');
        this.ipcRenderer.send(IpcEvents.app.exit);
    }

    openConfigFolder(): void {
        this.logService.misc('[AppRendererService] open config folder');
        this.ipcRenderer.send(IpcEvents.app.openConfigFolder);
    }

    openUrl(url: string): void {
        this.logService.misc(`[AppRendererService] open url: ${url}`);
        this.ipcRenderer.send(IpcEvents.app.openUrl, url);
    }

    setMinimizeToTray(enabled: boolean): void {
        this.logService.misc(`[AppRendererService] set minimize to tray: ${enabled}`);
        this.ipcRenderer.send(IpcEvents.app.minimizeToTrayChanged, enabled);
    }

    private registerEvents() {
        this.ipcRenderer.on(IpcEvents.app.openReviewChanges, () => {
            this.zone.run(() => {
                void this.router.navigate(['/proposed-changes']);
            });
        });

        this.ipcRenderer.on(IpcEvents.app.getAppStartInfoReply, (event: string, arg: AppStartInfo) => {
            this.dispatchStoreAction(new ProcessAppStartInfoAction(arg));
        });

        this.ipcRenderer.on(IpcEvents.app.minimizeToTrayDisabledOnLinux, () => {
            this.dispatchStoreAction(new ShowNotificationAction({
                type: NotificationType.Info,
                message: 'The tray icon may only disappear after you restart Agent.'
            }));
        });

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        this.ipcRenderer.on('__ELECTRON_LOG_IPC__', (event: string, { level, data }: { level: string, data: any[] }) => {
            const message: string[] = [];

            if (data.length > 0
                && data[data.length - 1]?.substr
                && data[data.length - 1]?.substr(0, 6) === 'color:'
                && data[0]?.substr
                && data[0]?.substr(0, 2) === '%c'
            ) {
                data = [
                    data[0].substr(2),
                    ...data.slice(1, data.length - 2)
                ];
            }

            for (const item of data) {
                message.push( typeof item === 'string' ? item : JSON.stringify(item));
            }

            this.zone.run(() => this.store.dispatch(new ElectronMainLogReceivedAction({ level, message: message.join(' ') })));
        });
    }

    private dispatchStoreAction(action: Action) {
        this.logService.misc(`[AppRendererService] dispatch action: ${action.type}`);
        this.zone.run(() => this.store.dispatch(action));
    }
}
