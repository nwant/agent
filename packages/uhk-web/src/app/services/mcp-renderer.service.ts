import { Injectable } from '@angular/core';
import { ConfigureMcp, DEFAULT_MCP_STATUS, McpStatus } from 'uhk-common';

/** Reads and changes the AI access settings, which the Electron main process keeps. Outside Electron there are none. */
@Injectable({ providedIn: 'root' })
export class McpRendererService {
    getStatus(): Promise<McpStatus> {
        return Promise.resolve(DEFAULT_MCP_STATUS);
    }

    configure(_settings: ConfigureMcp): Promise<McpStatus> {
        return Promise.resolve(DEFAULT_MCP_STATUS);
    }
}
