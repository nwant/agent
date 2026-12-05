import { Injectable, NgZone, inject } from '@angular/core';
import { createSelector, Store } from '@ngrx/store';
import { take } from 'rxjs/operators';
import { ConfigureMcp, IpcEvents, MCP_SAVE_TOOL, McpStatus, McpToolReply, McpToolRequest } from 'uhk-common';
import { McpRendererService } from '../../app/services/mcp-renderer.service';
import { IpcCommonRenderer } from '../../app/services/ipc-common-renderer';
import {
    AppState, extraLEDCharactersSupported, getMcpDeviceInfo, getUserConfiguration, getDefaultUserConfiguration, getKeyboardBaseline,
    getLatestStatusBuffer, getRightModuleFirmwareRepoInfo, isUserConfigLoading, smartMacroDocState,
} from '../../app/store';
import { ApplyAiUserConfigurationAction } from '../../app/store/actions/user-config';
import { AiSaveService } from '../../app/services/ai-save.service';
import { MapperService } from '../../app/services/mapper.service';
import { getDefaultQwertyKeyLabel } from '../../app/util/get-default-key-label';
import { handleMcpTool } from '../../app/mcp/tool-handler';
import { readFirmwareCommands } from '../../app/mcp/firmware-commands';

const getReferenceManual = createSelector(smartMacroDocState, state => state.referenceManual);
const getCommandManual = createSelector(getReferenceManual, manual => {
    if (manual) {
        const { firmwareGitRepo, firmwareGitTag, text } = manual;
        return { firmwareGitRepo, firmwareGitTag, commands: readFirmwareCommands(text) };
    }
    return undefined;
});

@Injectable()
export class ElectronMcpRendererService extends McpRendererService {
    private readonly store = inject<Store<AppState>>(Store);
    private readonly ipcRenderer = inject(IpcCommonRenderer);
    private readonly mapper = inject(MapperService);
    private readonly aiSave = inject(AiSaveService);
    // Electron IPC callbacks run outside Angular's zone, so changes they make would not show until the next user event.
    private readonly zone = inject(NgZone);

    constructor() {
        super();
        this.ipcRenderer.on(IpcEvents.mcp.request, (_event: unknown, request: McpToolRequest) => this.zone.run(() => {
            if (request.call.name === MCP_SAVE_TOOL) {
                void this.aiSave.save(request.allowSave).then(reply => this.respond(request, reply));
                return;
            }
            this.store.pipe(take(1)).subscribe(state => {
                const { next, ...reply } = handleMcpTool({
                    info: getMcpDeviceInfo(state),
                    extraLedCharacters: extraLEDCharactersSupported(state),
                    firmware: getRightModuleFirmwareRepoInfo(state),
                    get commandManual() { return getCommandManual(state); },
                    config: getUserConfiguration(state),
                    configurationLoading: isUserConfigLoading(state),
                    baseline: getKeyboardBaseline(state),
                    statusText: getLatestStatusBuffer(state),
                    keyLabel: (moduleId, keyId) => getDefaultQwertyKeyLabel({
                        defaultUserConfiguration: getDefaultUserConfiguration(state), moduleId, keyId, mapper: this.mapper,
                    }),
                }, request.call);
                if (next) {
                    this.store.dispatch(new ApplyAiUserConfigurationAction({ userConfiguration: next.config, renamedKeymap: next.renamedKeymap }));
                }
                this.respond(request, reply);
            });
        }));
    }

    override getStatus(): Promise<McpStatus> {
        return this.ipcRenderer.invoke<McpStatus>(IpcEvents.mcp.getSettings);
    }

    override configure(settings: ConfigureMcp): Promise<McpStatus> {
        return this.ipcRenderer.invoke<McpStatus>(IpcEvents.mcp.configure, settings);
    }

    private respond({ id }: McpToolRequest, reply: McpToolReply): void {
        this.ipcRenderer.send(IpcEvents.mcp.response, { id, reply });
    }
}
