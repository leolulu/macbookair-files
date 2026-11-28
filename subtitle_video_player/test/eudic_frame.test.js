const test = require('node:test');
const assert = require('node:assert/strict');
const { locateFrame } = require('../js/eudic_frame.js');

const parts = [
    { text: 'Move', start: 1, end: 2 },
    { text: 'Go go now.', start: 5, end: 9, words: [
        { word: 'Go', start: 5, end: 5.2 },
        { word: ' go', start: 6, end: 6.2 },
        { word: ' now.', start: 7, end: 8 }
    ] }
];

test('a repeated word and a phrase use the actual selection in the original cue, including offset', () => {
    const start = 'Move，Go '.length;
    const target = locateFrame(parts, start, start + 2, 0.3, 20);
    assert.ok(Math.abs(target.time - 6.4) < 0.001);
    assert.equal(target.start, 5.3);
    assert.ok(target.end < 9.3);
    assert.equal(locateFrame(parts, start, start + 6, 0.3, 20).time, 7.3);
});

test('untimed outer punctuation does not hide reliable word timestamps', () => {
    for (const [text, selected, words] of [
        ["She said 'go' now.", "'go'", ['She', ' said', ' go', ' now.']],
        ['She said ‘go’ now.', '‘go’', ['She', ' said', ' go', ' now.']],
        ['She said --go now.', '--go', ['She', ' said', ' go', ' now.']],
        ['We keep mergin’ mind.', 'mergin’', ['We', ' keep', ' mergin', ' mind.']]
    ]) {
        const cue = { text, start: 0.4, end: 5.6, words: words.map((word, index) => ({
            word, start: index === 2 ? 4.2 : index === 3 ? 4.7 : 0.4 + index,
            end: index === 2 ? 4.6 : index === 3 ? 5.6 : 0.8 + index
        })) };
        const start = text.indexOf(selected);
        assert.equal(locateFrame([cue], start, start + selected.length, 0, 10).time, 4.4);
        cue.words[2].end = cue.words[2].start;
        assert.equal(locateFrame([cue], start, start + selected.length, 0, 10).time, 3);
    }
});

test('curly quotes in the source or ASR words preserve the selected word midpoint', () => {
    for (const [text, selected, token] of [
        ['She said ‘go’ now.', '‘go’', " 'go'"],
        ["She said 'go' now.", "'go'", ' ‘go’'],
        ['She said ‘go’ now.', '‘go’', ' ‘go’'],
        ['We really don‘t care.', 'don‘t', " don't"],
        ["We really don't care.", "don't", ' don‘t'],
        ['We really don’t care.', 'don’t', " don't"]
    ]) {
        const words = [text.split(' ')[0], ' ' + text.split(' ')[1], token, ' ' + text.split(' ')[3]];
        const cue = { text, start: 0.4, end: 5.6, words: words.map((word, index) => ({
            word, start: index === 2 ? 4.2 : index === 3 ? 4.7 : 0.4 + index,
            end: index === 2 ? 4.6 : index === 3 ? 5.6 : 0.8 + index
        })) };
        const start = text.indexOf(selected);
        assert.equal(locateFrame([cue], start, start + selected.length, 0, 10).time, 4.4, text + ' / ' + token);
    }
});

test('missing or unaligned timestamps fall back to the selected original cue, even in a merged row', () => {
    for (const words of [[], [{ word: 'go', start: NaN, end: 7 }], [{ word: 'some other word', start: 6, end: 8 }]]) {
        assert.equal(locateFrame([parts[0], { ...parts[1], words }], 8, 10, -1, 20).time, 6);
    }
    assert.equal(locateFrame(parts, 0, 4, 0, 20).time, 1.5);
    assert.equal(locateFrame(parts, 0, 4, -3, 20), null);
});

test('millisecond rounding of cue boundaries preserves the original word midpoint', () => {
    const cue = { text: 'Hello world', start: 1.235, end: 5.123, words: [
        { word: 'Hello', start: 1.2346, end: 1.8 },
        { word: ' world', start: 4, end: 5.1234 }
    ] };
    assert.ok(Math.abs(locateFrame([cue], 0, 5, 0, 10).time - 1.5173) < 1e-10);
    assert.ok(Math.abs(locateFrame([cue], 6, 11, 0, 10).time - 4.5617) < 1e-10);
});

test('word timestamps beyond rounding precision or out of order still use the cue midpoint', () => {
    for (const words of [
        [{ word: 'Hello', start: 1.2344, end: 1.8 }, { word: ' world', start: 4, end: 5.1234 }],
        [{ word: 'Hello', start: 1.2346, end: 1.8 }, { word: ' world', start: 4, end: 5.1236 }],
        [{ word: 'Hello', start: 2, end: 3 }, { word: ' world', start: 1.9999, end: 4 }]
    ]) {
        const cue = { text: 'Hello world', start: 1.235, end: 5.123, words };
        assert.ok(Math.abs(locateFrame([cue], 0, 11, 0, 10).time - 3.179) < 1e-10);
    }
});

test('word timing keeps original character positions after a non-ASCII place name', () => {
    for (const text of ['İstanbul is nice.', 'İstanbul IS nice.']) {
        const cue = { text, start: 1, end: 5, words: [
            { word: 'İstanbul', start: 1, end: 1.8 },
            { word: ' is', start: 2, end: 2.5 },
            { word: ' nice.', start: 3, end: 5 }
        ] };
        assert.equal(locateFrame([cue], 9, 11, 0, 10).time, 2.25);
    }
});

test('Latin case comparison preserves source offsets and omitted letters cannot count as punctuation', () => {
    const cue = { text: 'Éclair is nice.', start: 1, end: 5, words: [
        { word: 'éclair', start: 1, end: 1.8 },
        { word: ' is', start: 2, end: 2.5 },
        { word: ' nice.', start: 3, end: 5 }
    ] };
    assert.equal(locateFrame([cue], 0, 6, 0, 10).time, 1.4);
    const incomplete = { text: 'café', start: 1, end: 5, words: [{ word: 'caf', start: 1, end: 2 }] };
    assert.equal(locateFrame([incomplete], 0, 4, 0, 10).time, 3);
});

test('a phrase falls back for reversed word ends but keeps normally overlapping word times', () => {
    const cue = { text: 'one two', start: 0, end: 10, words: [
        { word: 'one', start: 1, end: 8 },
        { word: ' two', start: 2, end: 3 }
    ] };
    assert.equal(locateFrame([cue], 0, 7, 0, 20).time, 5);
    cue.words[0].end = 3;
    cue.words[1].end = 4;
    assert.equal(locateFrame([cue], 0, 7, 0, 20).time, 2.5);
});
