import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { claudeCodeConnectCommand, codexConnectConfig, mcpConnectSnippets, ollmcpConnectConfig } from './connect-command.js';

describe('claudeCodeConnectCommand', () => {
    it('builds the full command with the token', () => {
        assert.equal(
            claudeCodeConnectCommand(53417, 'abc123', false),
            'claude mcp add --transport http uhk-agent http://127.0.0.1:53417/mcp --header "Authorization: Bearer abc123"',
        );
    });

    it('hides the token when masked', () => {
        const command = claudeCodeConnectCommand(53417, 'abc123', true);

        assert.ok(!command.includes('abc123'));
        assert.match(command, /^claude mcp add --transport http uhk-agent http:\/\/127\.0\.0\.1:53417\/mcp --header "Authorization: Bearer •+"$/);
    });
});

describe('codexConnectConfig', () => {
    it('builds the config.toml entry with the token', () => {
        assert.equal(
            codexConnectConfig(53417, 'abc123', false),
            '[mcp_servers.uhk-agent]\n'
            + 'url = "http://127.0.0.1:53417/mcp"\n'
            + 'http_headers = { Authorization = "Bearer abc123" }',
        );
    });

    it('hides the token when masked', () => {
        const config = codexConnectConfig(53417, 'abc123', true);

        assert.ok(!config.includes('abc123'));
        assert.match(config, /Authorization = "Bearer •+" }$/);
    });
});

describe('ollmcpConnectConfig', () => {
    it('builds the server configuration with the token', () => {
        assert.deepEqual(JSON.parse(ollmcpConnectConfig(53417, 'abc123', false)), {
            mcpServers: {
                'uhk-agent': {
                    type: 'streamable_http',
                    url: 'http://127.0.0.1:53417/mcp',
                    headers: { Authorization: 'Bearer abc123' },
                },
            },
        });
    });

    it('hides the token when masked', () => {
        const config = ollmcpConnectConfig(53417, 'abc123', true);

        assert.ok(!config.includes('abc123'));
        assert.match(config, /"Authorization": "Bearer •+"/);
    });
});

describe('mcpConnectSnippets', () => {
    it('gives each client a masked snippet to show and a full one to copy', () => {
        const snippets = mcpConnectSnippets(53417, 'abc123');

        assert.deepEqual(Object.keys(snippets), ['claudeCode', 'codex', 'ollama']);
        for (const { masked, full } of Object.values(snippets)) {
            assert.ok(full.includes('abc123'));
            assert.ok(!masked.includes('abc123'));
        }
        assert.equal(snippets.codex.full, codexConnectConfig(53417, 'abc123', false));
    });
});
