const test = require('node:test');
const assert = require('node:assert/strict');

const eudic = require('../js/eudic_integration.js');

function jsonResponse(status, payload) {
    return {
        ok: status >= 200 && status < 300,
        status,
        async text() {
            return payload === null ? '' : JSON.stringify(payload);
        }
    };
}

test('buildNote keeps three available lines and bolds the selected occurrence', () => {
    const note = eudic.buildNote({
        videoName: 'Demo.mkv',
        lines: ['The word opens.', 'word then word again.', 'The scene ends.'],
        currentIndex: 1,
        selectedText: 'word',
        selectionStart: 10
    });

    assert.equal(
        note,
        '**来源：**《Demo.mkv》\n'
        + '> The word opens.\n'
        + '> word then **word** again.\n'
        + '> The scene ends.'
    );
    assert.doesNotMatch(note, /\[\d+:\d+/);
});

test('buildNote does not double-escape an already escaped filename underscore', () => {
    const note = eudic.buildNote({
        videoName: 'KAMUI.Hes.Behind.You.S01E02.MSubs-ToonsHub\\_x264.mp4',
        lines: ['Enough already about that bogus psychic.'],
        currentIndex: 0,
        selectedText: 'bogus',
        selectionStart: 26
    });

    assert.equal(
        note,
        '**来源：**《KAMUI.Hes.Behind.You.S01E02.MSubs-ToonsHub\\_x264.mp4》\n'
        + '> Enough already about that **bogus** psychic.'
    );
});

test('buildNote omits a missing previous line at the beginning', () => {
    const note = eudic.buildNote({
        videoName: 'Demo',
        lines: ['Hello world.', 'Next line.'],
        currentIndex: 0,
        selectedText: 'Hello',
        selectionStart: 0
    });

    assert.equal(note, '**来源：**《Demo》\n> **Hello** world.\n> Next line.');
});

test('buildNote flattens multiline SRT cues into one quote line per cue', () => {
    const note = eudic.buildNote({
        videoName: 'Demo.srt',
        lines: [
            'Previous subtitle\r\ncontinues here.',
            'I am here to rescue a poor Beastfolk soul\nwho has fallen victim.',
            'Next subtitle\rcontinues too.'
        ],
        currentIndex: 1,
        selectedText: 'Beastfolk',
        selectionStart: 27
    });

    assert.equal(
        note,
        '**来源：**《Demo.srt》\n'
        + '> Previous subtitle continues here.\n'
        + '> I am here to rescue a poor **Beastfolk** soul who has fallen victim.\n'
        + '> Next subtitle continues too.'
    );
});

test('buildNote flattens a cleaned ASS hard break after bolding the selected word', () => {
    const sentence = "We're going to have to find\nsome work in the next town.";
    const note = eudic.buildNote({
        videoName: 'Demo.ass',
        lines: [sentence],
        currentIndex: 0,
        selectedText: 'work',
        selectionStart: sentence.indexOf('work')
    });

    assert.equal(
        note,
        "**来源：**《Demo.ass》\n> We're going to have to find some **work** in the next town."
    );
});

test('buildNoteFromContext uses edited lines and omits unchecked neighbours', () => {
    const note = eudic.buildNoteFromContext({
        videoName: 'Demo.ass',
        previousLine: '427.38 -39.02 428.17 -39.08',
        currentLine: 'It is surprisingly nice out today.',
        nextLine: 'It really is.',
        includePrevious: false,
        includeNext: true,
        selectedText: 'nice',
        selectionStart: 21
    });

    assert.equal(
        note,
        '**来源：**《Demo.ass》\n'
        + '> It is surprisingly **nice** out today.\n'
        + '> It really is.'
    );
    assert.doesNotMatch(note, /427\.38/);
});

test('buildNoteFromContext normalizes whitespace in manually edited cues', () => {
    const note = eudic.buildNoteFromContext({
        videoName: 'Demo.srt',
        previousLine: 'Previous\nline',
        currentLine: 'The   selected\r\nword remains.',
        nextLine: '',
        selectedText: 'word',
        selectionStart: 15
    });

    assert.equal(
        note,
        '**来源：**《Demo.srt》\n'
        + '> Previous line\n'
        + '> The selected **word** remains.'
    );
});

test('buildNoteFromContext requires the selected term in the edited current cue', () => {
    assert.throws(
        () => eudic.buildNoteFromContext({
            videoName: 'Demo',
            currentLine: 'The word was removed.',
            selectedText: 'missing',
            selectionStart: 0
        }),
        /无法在当前字幕中定位选中的词条/
    );
});

test('term normalization trims edge punctuation and keeps phrase characters', () => {
    assert.equal(eudic.normalizeSelectedTerm('  “Take   care of,”  '), 'Take care of');
    assert.equal(eudic.normalizeWord('  “Take   care of,”  '), 'take care of');
    assert.equal(eudic.normalizeWord('  Don’t  '), "don't");
});

test('term validation accepts phrases, apostrophes, and hyphens', () => {
    assert.equal(eudic.isSupportedWord("don't"), true);
    assert.equal(eudic.isSupportedWord('state-of-the-art'), true);
    assert.equal(eudic.isSupportedWord('take care of'), true);
    assert.equal(eudic.isSupportedWord("don't give-up"), true);
});

test('term validation rejects internal punctuation, digits, and special symbols', () => {
    assert.equal(eudic.isSupportedWord('hello, how are'), false);
    assert.equal(eudic.isSupportedWord('COVID-19'), false);
    assert.equal(eudic.isSupportedWord('24/7'), false);
    assert.equal(eudic.isSupportedWord('C++'), false);
    assert.equal(eudic.isSupportedWord('rock & roll'), false);
});

test('partial selection expands to the complete subtitle word form', () => {
    assert.deepEqual(
        eudic.expandSelectionToWordBoundaries('He works every day.', 3, 7),
        { text: 'works', start: 3, end: 8 }
    );
    assert.deepEqual(
        eudic.expandSelectionToWordBoundaries('She tried again.', 5, 8),
        { text: 'tried', start: 4, end: 9 }
    );
});

test('selection expansion trims edge punctuation and preserves phrase boundaries', () => {
    assert.deepEqual(
        eudic.expandSelectionToWordBoundaries('She said, “Take care of yourself.”', 10, 24),
        { text: 'Take care of', start: 11, end: 23 }
    );
    assert.deepEqual(
        eudic.expandSelectionToWordBoundaries("Please don't give-up now.", 8, 20),
        { text: "don't give-up", start: 7, end: 20 }
    );
    assert.deepEqual(eudic.expandSelectionToWordBoundaries('Say ‘go’ now.', 5, 7), { text: '‘go’', start: 4, end: 8 });
});

test('original Latin words retain accented letters and marks without consuming Chinese context', () => {
    for (const word of ['café', 'éclair', 'naïve', 'cafe\u0301', 'e\u0301clair']) {
        const line = '你好' + word + '你好';
        assert.deepEqual(eudic.expandSelectionToWordBoundaries(line, 3, 4), { text: word, start: 2, end: 2 + word.length });
    }
    assert.equal(eudic.isSupportedWord('cafe'), true);
    assert.equal(eudic.isSupportedWord('café'), false);
});

test('selection expansion rejects ranges without an English word', () => {
    assert.equal(eudic.expandSelectionToWordBoundaries('Wait ... now.', 5, 8), null);
    assert.equal(eudic.expandSelectionToWordBoundaries('Hello', NaN, NaN), null);
});

test('selection mapping preserves the chosen occurrence across ASR text differences', () => {
    const sentence = "I can't go. I can stay. We can leave at the café.";
    for (const rendered of [sentence.replace('café', 'cafe'), sentence.replace(/ /g, '').replace('café', 'cafe')]) {
        const start = rendered.indexOf('canstay') >= 0 ? rendered.indexOf('canstay') : rendered.indexOf('can stay');
        const expected = sentence.indexOf('can stay');
        assert.deepEqual(eudic.mapTextSelection(rendered, start, start + 3, sentence), { start: expected, end: expected + 3 });
    }
    for (const [rendered, target, selected, expected] of [
        ['GoGo...now', 'Go Go… now', 2, 3],
        ['GoGoGo...now', 'Go Go Go… now', 5, 7],
        ['He needs help because he fell at the cafe.', 'He needs help because he fell at the café.', 9, 9],
        ['İstanbul is nice.', 'İstanbul is nice.', 9, 9],
        ['🙂 GoGo', '🙂 Go Go', 5, 6],
        ['Hello world.', 'Hi world.', 6, 3]
    ]) {
        assert.deepEqual(eudic.mapTextSelection(rendered, selected, selected + 1, target), { start: expected, end: expected + 1 });
    }
    assert.deepEqual(eudic.mapTextSelection('Wecangohometoday.', 5, 7, 'We can go home now.'), { start: 7, end: 9 });
    for (const source of ['I like it there.', 'Ilikeitthere.']) {
        const start = source.indexOf('it');
        assert.deepEqual(eudic.mapTextSelection(source, start, start + 2, 'I like it here.'), { start: 7, end: 9 });
    }
});

test('editing context keeps the original occurrence when surrounding text changes', () => {
    const original = 'Go home. Go left. Go right.';
    const start = original.indexOf('Go left');
    for (const edited of [
        'Home. Go left. Go right.',
        'Go home. Go left. Right.',
        'Please go home. Go left. Go right.',
        'Go home. Go left. Then go right.',
        'Home. Go left. Right.',
        'Go left. Go right.',
        'Go left.',
        'Go home. GO left. Go right.'
    ]) {
        const expected = edited.toLowerCase().indexOf('go left');
        assert.deepEqual(eudic.mapTextSelection(original, start, start + 2, edited, true), { start: expected, end: expected + 2 }, edited);
    }
    const phrase = "Please don't give-up now, and don't give-up later.";
    const phraseStart = phrase.indexOf("don't give-up later");
    const edited = 'Don’t give-up now; please don’t give-up later.';
    const expected = edited.indexOf('don’t give-up later');
    assert.deepEqual(eudic.mapTextSelection(phrase, phraseStart, phraseStart + "don't give-up".length, edited, true),
        { start: expected, end: expected + 'don’t give-up'.length });
    assert.deepEqual(eudic.mapTextSelection('go go go now.', 3, 8, 'go go now.', true), { start: 0, end: 5 });
});

test('deleting the selected occurrence or leaving an ambiguous match cannot select another copy', () => {
    const original = 'Go home. Go left. Go right.';
    const start = original.indexOf('Go left');
    for (const edited of ['Go home. Left. Go right.', 'Go home. Go right.', 'Go Go', '', 'Turn left.']) {
        assert.equal(eudic.mapTextSelection(original, start, start + 2, edited, true), null, edited);
    }
    assert.equal(eudic.mapTextSelection('Go Go', 3, 5, 'Go', true), null);
    assert.equal(eudic.mapTextSelection('Go Go', 0, 2, 'Go', true), null);
    assert.equal(eudic.mapTextSelection('Turn left here; then turn left there.', 0, 9, 'Turn right here; then turn left there.', true), null);
    assert.equal(eudic.mapTextSelection('...', 0, 3, '...'), null);
});

test('overlapping repeated phrases use the selected start in the final note', () => {
    for (const line of ['go go go now.', 'Go go go, now!']) {
        assert.equal(eudic.buildNoteFromContext({ currentLine: line, selectedText: 'go go', selectionStart: 3 }),
            '**来源：**《未知》\n> ' + line.slice(0, 3) + '**go go**' + line.slice(8));
    }
});

test('context formatting preserves the confirmed occurrence while trimming its punctuation', () => {
    for (const [line, surface, expected] of [
        ['a --a small problem.', '--a', 'a --**a** small problem.'],
        ["I --I can't do it.", '--I', "I --**I** can't do it."],
        ["go '--go' now.", "'--go'", "go '--**go**' now."],
        ["a 'a' now.", "'a'", "a '**a**' now."],
        ['We keep mergin’ mind with body.', 'mergin’', 'We keep **mergin’** mind with body.']
    ]) {
        assert.equal(eudic.buildNoteFromContext({ currentLine: line, selectedText: surface, selectionStart: line.indexOf(surface) }),
            '**来源：**《未知》\n> ' + expected);
    }
    assert.equal(eudic.buildNoteFromContext({ currentLine: 'go then go.', selectedText: 'go', selectionStart: 7 }),
        '**来源：**《未知》\n> go then **go**.');
});

test('confirmed selection formatting stays inside its source range and preserves the text', () => {
    for (const word of ['a', 'I', 'go', "can't", 're-sign', 'mergin’', 'very very']) {
        for (const [left, right] of [['', ''], ['--', ''], ["'", "'"], ['‘', '’'], ["'--", "'"], ['“', '”']]) {
            const surface = left + word + right;
            const line = word + ' ' + surface + ' then ' + word + '.';
            const start = word.length + 1;
            const formatted = eudic.formatCurrentLine(line, surface, start);
            const boldStart = formatted.indexOf('**');
            const boldEnd = formatted.indexOf('**', boldStart + 2) - 2;
            assert.deepEqual(eudic.getCurrentLineSelection(line, surface, start), { start: boldStart, end: boldEnd });
            assert.ok(boldStart >= start && boldEnd > boldStart && boldEnd <= start + surface.length, line);
            assert.equal(formatted.replace(/\*\*/g, ''), line);
        }
    }
});

test('buildNoteFromContext bolds the complete selected phrase without edge punctuation', () => {
    const note = eudic.buildNoteFromContext({
        videoName: 'Demo',
        currentLine: 'She said, “Take care of yourself.”',
        selectedText: '“Take care of',
        selectionStart: 11
    });

    assert.equal(note, '**来源：**《Demo》\n> She said, “**Take care of** yourself.”');
});

test('context notes preserve original internal and word-final apostrophes', () => {
    for (const [line, word, expected] of [
        ["We are mergin' mind with body.", "mergin'", "We are **mergin'** mind with body."],
        ['We are mergin’ mind with body.', 'mergin’', 'We are **mergin’** mind with body.'],
        ["I don't know.", "don't", "I **don't** know."],
        ['I don’t know.', 'don’t', 'I **don’t** know.'],
        ["I don't know.", 'don’t', "I **don't** know."],
        ['I don’t know.', "don't", 'I **don’t** know.'],
        ["I don't know; I don’t care.", 'don’t', "I don't know; I **don’t** care."],
        ['Take care of yourself.', 'Take   care of', '**Take care of** yourself.'],
        ["She said, 'go'.", "'go'", "She said, '**go**'."],
        ['She said, ‘go’.', '‘go’', 'She said, ‘**go**’.'],
        ['Please go now.', '-go-', 'Please **go** now.']
    ]) {
        const note = eudic.buildNoteFromContext({
            videoName: 'Demo', currentLine: line, selectedText: word, selectionStart: line.indexOf(word)
        });
        assert.equal(note, '**来源：**《Demo》\n> ' + expected);
    }
});

test('maskAuthorization preserves length and keeps a recognizable prefix and suffix', () => {
    const authorization = 'NIS abcdefghijklmnopqrstuvwxyz0123456789';
    const masked = eudic.maskAuthorization(authorization);

    assert.equal(masked.length, authorization.length);
    assert.equal(masked, 'NIS abcd' + '•'.repeat(16) + 'uvwxyz0123456789');
    assert.equal(eudic.maskAuthorization('abcdefgh'), 'a' + '•'.repeat(6) + 'h');
});

test('submitWord stops immediately when the word already exists', async () => {
    const calls = [];
    const result = await eudic.submitWord({
        authorization: 'NIS test',
        word: 'Hello',
        note: 'unused',
        fetchImpl: async (url, options) => {
            calls.push({ url, options });
            return jsonResponse(200, { word: 'hello', exp: '' });
        }
    });

    assert.deepEqual(result, { status: 'duplicate', word: 'hello' });
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/word\?language=en&word=hello$/);
});

function mockStudylist() {
    const state = { note: null, word: null, writes: [], requests: [] };
    state.fetch = async (url, options) => {
        const field = new URL(url).pathname.split('/').pop();
        state.requests.push(options.method + ' ' + field);
        if (options.method === 'GET') {
            return jsonResponse(200, { data: state[field] === null ? null : { [field]: state[field] } });
        }
        const body = JSON.parse(options.body);
        state.writes.push({ field, body });
        if (!state.ignored?.includes(field)) state[field] = body[field];
        if (state.lostResponse === field) throw new Error('response lost');
        return jsonResponse(201, {});
    };
    return state;
}

test('submitWord normalizes and saves a phrase before adding it', async () => {
    const remote = mockStudylist();
    const result = await eudic.submitWord({
        authorization: 'NIS test',
        word: '“Take  Care Of,”',
        note: 'context',
        fetchImpl: remote.fetch
    });

    assert.equal(result.status, 'created');
    assert.deepEqual(remote.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    assert.deepEqual(remote.writes.map(write => write.field), ['note', 'word']);
    assert.deepEqual(remote.writes[0].body, {
        language: 'en',
        word: 'take care of',
        note: 'context'
    });
    assert.deepEqual(remote.writes[1].body, {
        language: 'en',
        word: 'take care of'
    });
});

test('an edited dictionary entry keeps the original subtitle form in the note', async () => {
    const note = eudic.buildNoteFromContext({
        videoName: 'Demo',
        currentLine: 'She tried again.',
        selectedText: 'tried',
        selectionStart: 4
    });
    const remote = mockStudylist();

    const result = await eudic.submitWord({
        authorization: 'NIS test',
        word: 'try',
        note,
        fetchImpl: remote.fetch
    });

    assert.deepEqual(result, { status: 'created', word: 'try' });
    assert.match(note, /> She \*\*tried\*\* again\./);
    assert.deepEqual(remote.writes[0].body, {
        language: 'en',
        word: 'try',
        note
    });
    assert.deepEqual(remote.writes[1].body, {
        language: 'en',
        word: 'try'
    });
});

test('adding the word stops after two retries and the same draft can finish without saving its note again', async () => {
    const remote = mockStudylist();
    remote.ignored = ['word'];
    const options = { authorization: 'NIS test', word: 'hello', note: 'context', attemptState: {}, fetchImpl: remote.fetch };

    await assert.rejects(
        eudic.submitWord(options),
        error => error.code === 'unconfirmed' && error.noteSaved === true
    );
    assert.deepEqual(remote.writes.map(write => write.field), ['note', 'word', 'word', 'word']);
    remote.ignored = [];
    remote.requests.length = 0;
    assert.equal((await eudic.submitWord(options)).status, 'created');
    assert.deepEqual(remote.requests, ['GET word', 'POST word', 'GET word']);
});

test('lost write responses are recovered by reading the exact note and word', async () => {
    for (const field of ['note', 'word']) {
        const remote = mockStudylist();
        remote.lostResponse = field;
        const result = await eudic.submitWord({ authorization: 'test', word: 'read', note: 'my note', fetchImpl: remote.fetch });
        assert.equal(result.status, 'created');
        assert.deepEqual(remote.writes.map(write => write.field), ['note', 'word']);
    }
});

test('submitting an unlisted word replaces its previous note with the selected context', async () => {
    for (const oldNote of ['my earlier note', '<!--meta files {"image_list":[{}]} -->my earlier note']) {
        const remote = mockStudylist();
        remote.note = oldNote;
        const result = await eudic.submitWord({ authorization: 'test', word: 'read', note: 'new context', fetchImpl: remote.fetch });
        assert.equal(result.status, 'created');
        assert.equal(remote.note, 'new context');
        assert.deepEqual(remote.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    }
});

test('a write followed by unreadable note metadata never adds the word', async () => {
    const remote = mockStudylist();
    remote.note = '<!--meta files {"image_list":{}} -->my note';
    remote.ignored = ['note'];
    await assert.rejects(eudic.submitWord({ authorization: 'test', word: 'read', note: 'my note', fetchImpl: remote.fetch }),
        error => error.code === 'invalid_response');
    assert.deepEqual(remote.writes.map(write => write.field), ['note']);
    assert.equal(remote.word, null);
});

test('text, image-only and mixed notes use the existing Eudic API and confirm content and image presence', async () => {
    for (const note of ['', 'scene']) {
        const remote = mockStudylist();
        const originalFetch = remote.fetch;
        const fetchImpl = async (url, request) => {
            assert.equal(new URL(url).origin, 'https://api.frdic.com');
            assert.equal(request.headers.Authorization, 'NIS test');
            const response = await originalFetch(url, request);
            if (request.method === 'GET' && url.includes('/note?')) {
                return jsonResponse(200, { data: { note: '<!--meta files {"image_list":[],"comment":"saved"} -->' + remote.note } });
            }
            return response;
        };
        const image = new Blob(['frame'], { type: 'image/jpeg' });
        assert.equal((await eudic.submitWord({ authorization: 'NIS test', word: 'go', note, getImage: () => image, fetchImpl })).status, 'created');
        assert.deepEqual(remote.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
        assert.equal(remote.note, (note ? note + '\n' : '') + '<img src="data:image/jpeg;base64,ZnJhbWU=" alt="视频画面">');
    }
});

test('nonempty image metadata cannot trap text or image submissions in rewrites', async () => {
    for (const withImage of [false, true]) {
        const remote = mockStudylist();
        const originalFetch = remote.fetch;
        const fetchImpl = async (url, request) => {
            const response = await originalFetch(url, request);
            if (request.method === 'GET' && url.includes('/note?') && remote.note !== null) {
                // Simulate Eudic moving an inline image into its private metadata.
                const text = remote.note.replace(/<img\b[^>]*>/gi, '');
                return jsonResponse(200, { data: {
                    note: '<!--meta files {"image_list":[{"id":"stored"}]} -->' + text
                } });
            }
            return response;
        };
        const options = { authorization: 'NIS test', word: 'go', note: 'scene', fetchImpl };
        if (withImage) options.getImage = () => new Blob(['frame'], { type: 'image/jpeg' });
        assert.equal((await eudic.submitWord(options)).status, 'created');
        assert.deepEqual(remote.writes.map(write => write.field), ['note', 'word']);
    }
});

test('image readback accepts base64 whitespace normalization without another write', async () => {
    const remote = mockStudylist();
    const originalFetch = remote.fetch;
    const fetchImpl = async (url, request) => {
        const response = await originalFetch(url, request);
        if (request.method === 'GET' && url.includes('/note?') && remote.note !== null) {
            return jsonResponse(200, { data: { note: remote.note.replace('base64,', 'base64,\n') } });
        }
        return response;
    };
    const result = await eudic.submitWord({
        authorization: 'NIS test', word: 'go', note: 'scene', fetchImpl,
        getImage: () => new Blob(['frame'], { type: 'image/jpeg' })
    });
    assert.equal(result.status, 'created');
    assert.deepEqual(remote.writes.map(write => write.field), ['note', 'word']);
});

test('image submissions skip historical words before waiting for a frame', async () => {
    for (const attemptState of [{}, { word: 'go', noteConfirmed: true }]) {
        const remote = mockStudylist();
        remote.word = 'go';
        const result = await eudic.submitWord({
            authorization: 'test', word: 'go', note: 'new scene', attemptState, fetchImpl: remote.fetch,
            getImage() { throw new Error('duplicate should have returned'); }
        });
        assert.equal(result.status, 'duplicate');
        assert.deepEqual(remote.requests, ['GET word']);
    }
});

test('changing a failed submission to another historical word skips it before reading the frame', async () => {
    const remote = mockStudylist();
    remote.ignored = ['word'];
    const options = {
        authorization: 'test', word: 'go', note: 'scene', attemptState: {}, fetchImpl: remote.fetch,
        getImage: async () => new Blob(['frame'], { type: 'image/jpeg' })
    };
    await assert.rejects(eudic.submitWord(options), error => error.noteSaved);
    remote.word = 'known';
    remote.requests.length = 0;
    remote.writes.length = 0;
    options.word = 'known';
    options.getImage = () => { throw new Error('duplicate should have returned'); };
    assert.deepEqual(await eudic.submitWord(options), { status: 'duplicate', word: 'known' });
    assert.deepEqual(remote.requests, ['GET word']);
    assert.deepEqual(remote.writes, []);
});

test('an image note is retained on word retries and a different frame cannot reuse its confirmation', async () => {
    const remote = mockStudylist();
    let image = new Blob(['first'], { type: 'image/jpeg' });
    const options = { authorization: 'test', word: 'go', note: 'scene', getImage: () => image, attemptState: {}, fetchImpl: remote.fetch };
    remote.ignored = ['word'];
    await assert.rejects(eudic.submitWord(options), error => error.noteSaved);
    remote.requests.length = 0;
    await assert.rejects(eudic.submitWord(options), error => error.noteSaved);
    assert.equal(remote.requests.includes('POST note'), false);
    image = new Blob(['second'], { type: 'image/jpeg' });
    remote.ignored = [];
    remote.requests.length = 0;
    assert.equal((await eudic.submitWord(options)).status, 'created');
    assert.deepEqual(remote.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    assert.match(remote.note, /base64,c2Vjb25k/);
});

test('image readback failure stops before adding a word and note text cannot create extra HTML tags', async () => {
    const remote = mockStudylist();
    remote.ignored = ['note'];
    const image = new Blob(['frame'], { type: 'image/jpeg' });
    await assert.rejects(eudic.submitWord({ authorization: 'test', word: 'go', getImage: () => image, fetchImpl: remote.fetch }), error => error.code === 'unconfirmed');
    assert.equal(remote.word, null);
    assert.equal(remote.writes.filter(write => write.field === 'note').length, 3);
    remote.ignored = [];
    await eudic.submitWord({
        authorization: 'test', word: 'go', note: '<img src="other" onerror="run()"> & text',
        getImage: () => image, fetchImpl: remote.fetch
    });
    const note = remote.note;
    assert.equal((note.match(/<img /g) || []).length, 1);
    assert.match(note, /&lt;img src/);
    assert.match(note, /&amp; text/);
    for (const type of ['image/png', 'image/gif', 'image/webp', 'image/svg+xml']) {
        const invalid = mockStudylist();
        await assert.rejects(eudic.submitWord({
            authorization: 'test', word: 'go', getImage: () => new Blob(['image'], { type }), fetchImpl: invalid.fetch
        }), error => error.code === 'invalid_image');
        assert.deepEqual(invalid.requests, ['GET word']);
        assert.deepEqual(invalid.writes, []);
    }
});

test('validateAuthorization never needs to expose the key in an error', async () => {
    await assert.rejects(
        eudic.validateAuthorization('NIS super-secret', async () => jsonResponse(401, null)),
        error => error.code === 'authorization_failed'
            && !error.message.includes('super-secret')
    );
});
