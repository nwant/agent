import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Macro } from 'uhk-common';

import { parseStatusBuffer, renderStatusBuffer } from './status-buffer-parser.js';

const errorBlock = [
    'Error at Open site 1/2/5: Unrecognized command: oled',
    '> 2 | oled shape',
    '>   |     ^',
].join('\n');

function macro(id: number, name: string): Macro {
    const item = new Macro();
    item.id = id;
    item.name = name;
    return item;
}

describe('parseStatusBuffer', () => {
    it('returns no blocks for an empty buffer', () => {
        assert.deepEqual(parseStatusBuffer(''), []);
    });

    it('reads the macro, action, line, column and message of each error', () => {
        const blocks = parseStatusBuffer(`${errorBlock}\nWarning at Other 3/1/1: Deprecated command\n> 1 | x\n>   | ^\n`);

        assert.deepEqual(blocks.map(block => block.error), [
            { macro: 'Open site', action: 1, line: 2, column: 5, message: 'Unrecognized command: oled' },
            { macro: 'Other', action: 3, line: 1, column: 1, message: 'Deprecated command' },
        ]);
    });

    it('keeps the location when the message echoes a token ending in a colon', () => {
        const [block] = parseStatusBuffer('Error at Test macro 2/17/9: Unrecognized argument: 1/2/3:\n');

        assert.deepEqual(block.error, { macro: 'Test macro', action: 2, line: 17, column: 9, message: 'Unrecognized argument: 1/2/3:' });
    });

    it('keeps status text that is not an error as a block without one', () => {
        const [block] = parseStatusBuffer('setStatus output\n');

        assert.equal(block.error, null);
        assert.equal(block.lines[0], 'setStatus output');
    });
});

describe('renderStatusBuffer', () => {
    it('links the error line to the macro editor', () => {
        const html = renderStatusBuffer([macro(7, 'Open site')], `${errorBlock}\n`);

        assert.match(html, /<a href="#\/macro\/7\?actionIndex=0&lineNr=2&columnNr=5&inlineEdit=true">oled shape<\/a>/);
    });

    it('keeps binding-site lines after the caret line', () => {
        const html = renderStatusBuffer([macro(7, 'Open site')], `${errorBlock}\n  bound at QWERTY base key 12\n`);

        assert.match(html, /bound at QWERTY base key 12/);
    });

    it('escapes an error for a macro Agent does not have, without a link', () => {
        const html = renderStatusBuffer([], `${errorBlock.replace('oled shape', '<b>')}\n`);

        assert.ok(!html.includes('<a '));
        assert.match(html, /&lt;b&gt;/);
    });
});
