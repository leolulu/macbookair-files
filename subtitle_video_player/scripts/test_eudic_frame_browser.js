const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const temp = path.join(root, 'test-results', 'eudic-frame', 'tmp');
fs.mkdirSync(temp, { recursive: true });
process.env.TEMP = process.env.TMP = process.env.TMPDIR = temp;
const { chromium } = require(process.env.SVP_PLAYWRIGHT || 'playwright');
const movie = path.join(root, 'test/fixtures/eudic-frame.webm');
const stubAudioFile = path.join(root, 'test/fixtures/eudic-stub-audio.webm');
const cueFile = { name: 'scene.srt', mimeType: 'text/plain', buffer: Buffer.from(
    '1\n00:00:00,000 --> 00:00:01,000\n<i>First &amp; last.</i>\n\n2\n00:00:01,000 --> 00:00:03,200\n<b>Go</b> again.\n\n'
) };

async function openWord(page, wordIndex = null, lastIndex = wordIndex) {
    await page.evaluate(([wordIndex, lastIndex]) => {
        const row = Array.from(document.querySelectorAll('#subtitles .subtitle')).find(el => el.textContent.includes('Go'));
        const words = row.querySelectorAll('.subtitle-word');
        const node = wordIndex === null ? (row.querySelector('b') || row).firstChild : words[wordIndex].firstChild;
        const endNode = lastIndex === null ? node : words[lastIndex].firstChild;
        const pos = node.textContent.indexOf('Go');
        const range = document.createRange();
        range.setStart(node, pos);
        range.setEnd(endNode, endNode.textContent.indexOf('Go') + 2);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
    }, [wordIndex, lastIndex]);
    await page.locator('#aiSelectionAddEudic').waitFor({ state: 'visible' });
    await page.locator('#aiSelectionAddEudic').click({ force: true });
    await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
}

async function checkSelectionCases(page) {
    const repeated = { text: 'Go home. Go left. Go right.', words: ['Go', ' home.', ' Go', ' left.', ' Go', ' right.'], span: 2, token: 'Go', surface: 'Go' };
    const contraction = { text: "I can't go. I can stay. We can leave at the café.",
        words: ['I', ' can', "'t", ' go.', ' I', ' can', ' stay.', ' We', ' can', ' leave', ' at', ' the', ' cafe.'],
        span: 5, token: 'can', surface: 'can' };
    const cases = [
        { ...contraction, name: 'split-contraction', marked: "I can't go. I **can** stay. We can leave at the café." },
        { ...contraction, name: 'joined-contraction', words: contraction.words.map(word => word.trim()), marked: "I can't go. I **can** stay. We can leave at the café." },
        { ...contraction, name: 'contraction-fragment', span: 1, surface: "can't", marked: "I **can't** go. I can stay. We can leave at the café." },
        { ...contraction, name: 'last-can', span: 8, marked: "I can't go. I can stay. We **can** leave at the café." },
        { name: 'different-asr-word', text: 'We can go home now.', words: ['We', ' can', ' go', ' home', ' today.'], span: 2, token: 'go', surface: 'go', marked: 'We can **go** home now.' },
        { name: 'joined-different-asr-word', text: 'We can go home now.', words: ['We', 'can', 'go', 'home', 'today.'], span: 2, token: 'go', surface: 'go', marked: 'We can **go** home now.' },
        ...[false, true].flatMap(joined => [
            { name: 'word-character-ambiguity-' + joined, text: 'I like it here.', words: ['I', ' like', ' it', ' there.'].map(word => joined ? word.trim() : word),
                span: 2, token: 'it', surface: 'it', entry: 'it', marked: 'I like **it** here.' },
            { name: 'partial-character-ambiguity-' + joined, text: 'I like it here.', words: ['I', ' like', ' it', ' there.'].map(word => joined ? word.trim() : word),
                span: 2, token: 't', surface: 'it', entry: 't', marked: 'I like **it** here.' }
        ]),
        ...['go go go now.', 'Go go go, now!', 'GO GO GO now.'].map(text => ({
            name: 'overlapping-phrase-' + text.charAt(0), text, words: text.split(' ').map((word, index) => (index ? ' ' : '') + word),
            span: 1, token: text.slice(3, 5), endSpan: 2, endToken: text.slice(6, 8), surface: text.slice(3, 8),
            marked: text.slice(0, 3) + '**' + text.slice(3, 8) + '**' + text.slice(8)
        })),
        { name: 'three-overlapping-phrases', text: 'very very very very good.', words: ['very', ' very', ' very', ' very', ' good.'],
            span: 1, token: 'very', endSpan: 2, endToken: 'very', surface: 'very very', marked: 'very **very very** very good.' },
        { name: 'caption-wrapped-phrase', text: 'We can keep moving toward the light even when the road ahead feels uncertain.',
            words: ['We', ' can', ' keep', ' moving', ' toward', ' the', ' light', ' even', ' when', ' the', ' road', ' ahead', ' feels', ' uncertain.'],
            span: 2, token: 'keep', endSpan: 13, endToken: 'uncertain',
            surface: 'keep moving toward the light even when the road ahead feels uncertain',
            marked: 'We can **keep moving toward the light even when the road ahead feels uncertain**.', captionLines: 2 },
        { name: 'backward-mouse-selection', text: 'Go Go… now', words: ['Go', 'Go', '...', 'now'],
            span: 1, token: 'Go', surface: 'Go', backward: true, marked: 'Go **Go**… now' },
        { name: 'confirmed-prefixed-occurrence', text: 'a --a small problem.', words: ['a', ' --a', ' small', ' problem.'],
            span: 1, token: 'a', surface: '--a', previewMarked: 'a **--a** small problem.', marked: 'a --**a** small problem.' },
        ...[["'", "'"], ['‘', '’'], ['--', '']].map(([left, right]) => ({
            name: 'punctuated-word-time-' + left, text: 'She said ' + left + 'go' + right + ' now.',
            words: ['She', ' said', ' go', ' now.'], span: 2, token: 'go', surface: left + 'go' + right,
            previewMarked: 'She said **' + left + 'go' + right + '** now.',
            marked: 'She said ' + left + '**go**' + right + ' now.',
            cueStart: 0.4, cueEnd: 5.6, wordTimes: [[0.4, 0.8], [1, 1.4], [4.2, 4.6], [4.7, 5.6]],
            frameTime: '0:04.500', color: 2
        })),
        ...[['‘go’', "'go'"], ["'go'", '‘go’']].map(([source, token]) => ({
            name: 'source-asr-quote-style-' + source, text: 'She said ' + source + ' now.',
            words: ['She', ' said', ' ' + token, ' now.'], span: 2, token: 'go', surface: source,
            previewMarked: 'She said **' + source + '** now.',
            marked: 'She said ' + source[0] + '**go**' + source.slice(-1) + ' now.',
            cueStart: 0.4, cueEnd: 5.6, wordTimes: [[0.4, 0.8], [1, 1.4], [4.2, 4.6], [4.7, 5.6]],
            frameTime: '0:04.500', color: 2
        })),
        { name: 'left-apostrophe-source', text: 'We really don‘t care.', words: ['We', ' really', " don't", ' care.'],
            span: 2, token: "don't", surface: 'don‘t', marked: 'We really **don‘t** care.',
            cueStart: 0.4, cueEnd: 5.6, wordTimes: [[0.4, 0.8], [1, 1.4], [4.2, 4.6], [4.7, 5.6]],
            frameTime: '0:04.500', color: 2 },
        { name: 'elision-word-time', text: 'We keep mergin’ mind.', words: ['We', ' keep', ' mergin', ' mind.'],
            span: 2, token: 'mergin', surface: 'mergin’', marked: 'We keep **mergin’** mind.',
            cueStart: 0.4, cueEnd: 5.6, wordTimes: [[0.4, 0.8], [1, 1.4], [4.2, 4.6], [4.7, 5.6]],
            frameTime: '0:04.500', color: 2 },
        ...[['café', 'cafe'], ['éclair', 'eclair'], ['naïve', 'naive'], ['cafe\u0301', 'cafe'], ['e\u0301clair', 'eclair']].map(([surface, raw]) => ({
            name: 'accented-source-' + surface, text: 'The word ' + surface + ' appears here.',
            words: ['The', ' word', ' ' + raw, ' appears', ' here.'], span: 2, token: raw, surface, entry: raw,
            marked: 'The word **' + surface + '** appears here.', frameTime: '0:03.100', color: 1
        })),
        { name: 'accented-partial-selection', text: 'The word naïve appears here.', words: ['The', ' word', ' naive', ' appears', ' here.'],
            span: 2, token: 'ive', surface: 'naïve', entry: 'ive', marked: 'The word **naïve** appears here.' },
        { name: 'accented-case-edit', text: 'The word Éclair appears here.', words: ['The', ' word', ' éclair', ' appears', ' here.'],
            span: 2, token: 'clair', surface: 'Éclair', entry: 'clair', edited: 'The word éclair appears here.',
            marked: 'The word **éclair** appears here.', frameTime: '0:01.575', color: 0 },
        { name: 'chinese-latin-boundary', text: '他说café很好', words: ['他说', 'cafe', '很好'],
            span: 1, token: 'cafe', surface: 'café', entry: 'cafe', marked: '他说**café**很好' },
        { ...repeated, name: 'unchanged-middle', marked: 'Go home. **Go** left. Go right.' },
        { ...repeated, name: 'delete-earlier-word', edited: 'Home. Go left. Go right.', marked: 'Home. **Go** left. Go right.' },
        { ...repeated, name: 'delete-later-word', edited: 'Go home. Go left. Right.', marked: 'Go home. **Go** left. Right.' },
        { ...repeated, name: 'delete-earlier-sentence', edited: 'Go left. Go right.', marked: '**Go** left. Go right.' },
        { ...repeated, name: 'keep-selected-sentence', edited: 'Go left.', marked: '**Go** left.' },
        { ...repeated, name: 'insert-earlier-copy', edited: 'Go home. Go home. Go left. Go right.', marked: 'Go home. Go home. **Go** left. Go right.' },
        { ...repeated, name: 'insert-later-copy', edited: 'Go home. Go left. Go right. Go right.', marked: 'Go home. **Go** left. Go right. Go right.' },
        { ...repeated, name: 'edit-both-sides', edited: 'Home. GO left. Right.', marked: 'Home. **GO** left. Right.' },
        { ...repeated, name: 'delete-target-word', edited: 'Go home. Left. Go right.', invalid: true },
        { ...repeated, name: 'delete-target-sentence', edited: 'Go home. Go right.', invalid: true },
        { ...repeated, name: 'ambiguous-target', edited: 'Go Go', invalid: true },
        { name: 'replace-original-phrase', text: 'Turn left here; then turn left there.', words: ['Turn', ' left', ' here;', ' then', ' turn', ' left', ' there.'],
            span: 0, token: 'Turn', endSpan: 1, endToken: 'left', surface: 'Turn left', edited: 'Turn right here; then turn left there.', invalid: true },
        { name: 'phrase-edit', text: "Please don't give-up now, and don't give-up later.",
            words: ['Please', " don't", ' give-up', ' now,', ' and', " don't", ' give-up', ' later.'],
            span: 5, token: "don't", endSpan: 6, endToken: 'give-up', surface: "don't give-up",
            edited: 'Don’t give-up now; please don’t give-up later.', marked: 'Don’t give-up now; please **don’t give-up** later.' },
        { name: 'partial-repeated-word', text: 'He needs help because he fell at the café.',
            words: ['He', ' needs', ' help', ' because', ' he', ' fell', ' at', ' the', ' cafe.'],
            span: 2, token: 'he', surface: 'help', marked: 'He needs **help** because he fell at the café.' },
        { name: 'split-hyphenated-word', text: 'Use state-of-the-art tools at the café.',
            words: ['Use', ' state', '-', 'of', '-', 'the', '-', 'art', ' tools', ' at', ' the', ' cafe.'],
            span: 7, token: 'art', surface: 'state-of-the-art', marked: 'Use **state-of-the-art** tools at the café.' },
        ...['C++', '24/7', 'COVID-19', 'rock & roll', 'don‘t'].map(token => ({
            name: 'unsupported-' + token.replace(/[^a-z]/gi, ''), text: 'I use ' + token + ' daily.',
            words: ['I', ' use', ' ' + token, ' daily.'], span: 2, token, blocked: true
        }))
    ];
    for (const item of cases) {
        await page.locator('#subtitles .subtitle').evaluateAll(rows => rows.forEach(row => row.dataset.previousSelectionCase = '1'));
        await page.locator('#videoFile').setInputFiles({ name: item.name + '.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
            asr_info: [{ text: item.text, start: item.cueStart ?? 1, end: item.cueEnd ?? 5, words: item.words.map((word, index) => ({
                word, start: item.wordTimes ? item.wordTimes[index][0] : 1 + index * 0.2,
                end: item.wordTimes ? item.wordTimes[index][1] : 1.15 + index * 0.2
            })) }]
        })) });
        await page.waitForFunction(() => {
            const row = document.querySelector('#subtitles .subtitle');
            return row && !row.dataset.previousSelectionCase && row.querySelector('.subtitle-word');
        });
        if (item.backward) {
            const box = await page.locator('#subtitles .subtitle-word').nth(item.span).boundingBox();
            await page.mouse.move(box.x + box.width - 0.3, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + 0.3, box.y + box.height / 2, { steps: 8 });
            await page.mouse.up();
            assert.equal(await page.evaluate(() => getSelection().toString()), item.token);
        } else await page.evaluate(item => {
            const spans = document.querySelectorAll('#subtitles .subtitle-word');
            const first = spans[item.span].firstChild;
            const last = spans[item.endSpan ?? item.span].firstChild;
            const range = document.createRange();
            range.setStart(first, first.textContent.indexOf(item.token));
            const endToken = item.endToken || item.token;
            range.setEnd(last, last.textContent.indexOf(endToken) + endToken.length);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
        }, item);
        await page.locator('#aiSelectionAddEudic').click();
        if (item.blocked) {
            assert.equal(await page.locator('#eudicContextOverlay').isVisible(), false, item.name);
            await page.evaluate(() => getSelection().removeAllRanges());
            continue;
        }
        await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
        if (item.frameTime) {
            await page.waitForFunction(time => document.querySelector('#eudicFrame output').textContent === time, item.frameTime);
            await assertColor(page, item.color);
        }
        assert.equal(await page.locator('#eudicContextSurfaceWord').innerText(), item.surface, item.name);
        let originalMarked;
        if (item.invalid) {
            originalMarked = await page.locator('#eudicContextPreview').evaluate(el => Array.from(el.childNodes).map(node =>
                node.nodeName === 'STRONG' ? '**' + node.textContent + '**' : node.textContent).join(''));
            await page.locator('[data-frame="caption"]').check();
            await assertCaptionColors(page, originalMarked, item.name + ' original');
        }
        if (item.edited) await page.locator('#eudicContextCurrent').fill(item.edited);
        if (item.invalid) {
            assert.equal(await page.locator('#eudicContextSubmit').isDisabled(), true, item.name);
            assert.equal(await page.locator('#eudicContextPreview strong').count(), 0, item.name);
            await assertCaptionColors(page, null, item.name + ' clears stale highlight');
            await page.locator('#eudicContextReset').click();
            assert.equal(await page.locator('#eudicContextSubmit').isEnabled(), true, item.name + ' restore');
            await assertCaptionColors(page, originalMarked, item.name + ' restore');
            await page.locator('#eudicContextCancel').click();
            continue;
        }
        const marked = await page.locator('#eudicContextPreview').evaluate(el => Array.from(el.childNodes).map(node =>
            node.nodeName === 'STRONG' ? '**' + node.textContent + '**' : node.textContent).join(''));
        assert.equal(marked, item.previewMarked || item.marked, item.name + ' preview');
        await page.locator('[data-frame="caption"]').check();
        const captionPixels = await assertCaptionColors(page, item.marked, item.name);
        if (item.captionLines) assert.ok(captionPixels.lines >= item.captionLines, item.name + ' crosses lines');
        const entry = await page.locator('#eudicContextEntryWord').inputValue();
        if (item.entry) assert.equal(entry, item.entry, item.name + ' preserves actual selection');
        await page.evaluate(() => Object.assign(testBook, { word: null, note: null, requests: [] }));
        await page.locator('#eudicContextSubmit').click();
        await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden' });
        const published = await page.evaluate(() => ({ word: testBook.word, note: testBook.note, requests: testBook.requests }));
        assert.equal(published.word, entry.toLowerCase(), item.name + ' entry');
        assert.ok(published.note.includes('> ' + item.marked), item.name + ' actual note: ' + published.note.slice(0, 250));
        assert.deepEqual(published.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word'], item.name);
    }
    const htmlCases = [
        { html: 'Go &amp; watch <b>GO</b> again, then go.', selector: 'b', marked: 'Go & watch **GO** again, then go.', entry: 'GO' },
        { html: 'I will get<br><i>up</i> and sing.', selector: 'i', mouse: true, marked: 'I will get **up** and sing.', entry: 'up' },
        { html: 'I will get<br><i>up</i> and sing.', selector: 'i', phrase: true, marked: 'I will **get up** and sing.', entry: 'get up' },
        { html: "She said 'go', then said '<b>go</b>'.", selector: 'b', mouse: true,
            edited: "She said 'go', then said go.", marked: "She said 'go', then said **go**.", entry: 'go' },
        { html: 'She said ‘go’, then said ‘<b>go</b>’.', selector: 'b', mouse: true,
            edited: 'She said ‘go’, then said go.', marked: 'She said ‘go’, then said **go**.', entry: 'go' },
        { html: "She said 'get <b>up</b>' now.", selector: 'b', mouse: true,
            edited: 'She said get up now.', marked: 'She said get **up** now.', entry: 'up' },
        { html: 'She said ‘get <b>up</b>’ now.', selector: 'b', mouse: true,
            edited: 'She said get up now.', marked: 'She said get **up** now.', entry: 'up' },
        { html: 'We keep <b>mergin’</b> mind with body.', selector: 'b', mouse: true,
            marked: 'We keep **mergin’** mind with body.', entry: 'mergin' },
        { html: "Tell 'em we're <b>mergin'</b> mind with body.", selector: 'b', mouse: true,
            marked: "Tell 'em we're **mergin'** mind with body.", entry: 'mergin' },
        { html: "He said '<b>don't</b>' now.", selector: 'b', mouse: true,
            edited: "He said don't now.", marked: "He said **don't** now.", entry: "don't" },
        { html: "We <b>have</b> time, but they haven't time.", selector: 'b', mouse: true,
            marked: "We **have** time, but they haven't time.", entry: 'have' }
    ];
    for (const merged of [false, true]) for (const item of htmlCases) {
        await page.locator('#textLength').fill(merged ? '100' : '1');
        await page.locator('#subtitles .subtitle').evaluateAll(rows => rows.forEach(row => row.dataset.previousSelectionCase = '1'));
        await page.locator('#videoFile').setInputFiles({ name: 'visible-text.srt', mimeType: 'text/plain', buffer: Buffer.from(
            '1\n00:00:00,000 --> 00:00:01,000\nGo before.\n\n'
            + '2\n00:00:01,000 --> 00:00:03,000\n' + item.html + '\n\n'
            + '3\n00:00:03,000 --> 00:00:05,000\nGo after.\n\n'
        ) });
        await page.waitForFunction(selector => document.querySelector('#subtitles ' + selector) && !document.querySelector('#subtitles .subtitle').dataset.previousSelectionCase, item.selector);
        if (item.mouse) await page.locator('#subtitles ' + item.selector).dblclick();
        else await page.evaluate(item => {
            const element = document.querySelector('#subtitles ' + item.selector);
            const node = element.firstChild;
            const range = document.createRange();
            range.selectNodeContents(node);
            if (item.phrase) {
                const first = element.previousSibling.previousSibling;
                range.setStart(first, first.textContent.indexOf('get'));
            }
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
        }, item);
        await page.locator('#aiSelectionAddEudic').click();
        await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), item.entry);
        if (item.edited) await page.locator('#eudicContextCurrent').fill((merged ? 'Go before.，' : '') + item.edited + (merged ? '，Go after.' : ''));
        const expected = (merged ? 'Go before.，' : '') + item.marked + (merged ? '，Go after.' : '');
        const actual = await page.locator('#eudicContextPreview').evaluate(el => Array.from(el.childNodes).map(node =>
            node.nodeName === 'STRONG' ? '**' + node.textContent + '**' : node.textContent).join(''));
        assert.equal(actual, expected, 'HTML visible text, merge=' + merged);
        await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:02.100');
        await page.evaluate(() => Object.assign(testBook, { word: null, note: null, requests: [] }));
        await page.locator('#eudicContextSubmit').click();
        await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden' });
        assert.ok((await page.evaluate(() => testBook.note)).includes(expected.replace('&', '&amp;')), 'HTML note, merge=' + merged);
    }
    await page.locator('#textLength').fill('1');
    await page.evaluate(() => Object.assign(testBook, { word: null, note: null, requests: [], ignoreWord: false }));
    console.log((cases.length + htmlCases.length * 2) + ' selection/edit cases verified through the browser');
}

async function assertColor(page, expectedChannel) {
    const color = await page.locator('#eudicFrame img').evaluate(async img => {
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const colors = [0, 0, 0];
        for (let i = 0; i < pixels.length; i += 4) {
            for (let c = 0; c < 3; c++) colors[c] += pixels[i + c];
        }
        return colors.map(sum => sum / (pixels.length / 4));
    });
    assert.ok(color[expectedChannel] > 240, String(color));
    assert.ok(color.every((value, index) => index === expectedChannel || value < 10), String(color));
}

async function assertCaptionColors(page, marked, label) {
    await page.waitForFunction(() => {
        const image = document.querySelector('#eudicFrame img');
        const video = document.querySelector('#video');
        return !image.hidden && image.complete && image.naturalWidth &&
            image.naturalHeight > image.naturalWidth * video.videoHeight / video.videoWidth &&
            !document.querySelector('#eudicFrame [role=status]').textContent;
    });
    const pixels = await page.locator('#eudicFrame img').evaluate(async (image, marked) => {
        await image.decode();
        const text = document.querySelector('#eudicContextCurrent').value.replace(/\s+/g, ' ').trim();
        const start = marked === null ? -1 : marked.indexOf('**');
        const end = marked === null ? -1 : marked.indexOf('**', start + 2) - 2;
        const video = document.querySelector('#video');
        const frameScale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
        const width = Math.max(1, Math.round(video.videoWidth * frameScale));
        const height = Math.max(1, Math.round(video.videoHeight * frameScale));
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const layout = SvpEudicFrame.layoutCaption(text, width, (line, font) => {
            ctx.font = font; return ctx.measureText(line).width;
        });
        ctx.font = layout.font;
        const scale = Math.min(1, 1600 / Math.max(width, height + layout.height));
        const boxes = [];
        layout.lines.forEach((line, index) => {
            const from = Math.max(0, start - layout.lineStarts[index]);
            const until = Math.min(line.length, end - layout.lineStarts[index]);
            if (start < 0 || from >= until) return;
            const left = (width - ctx.measureText(line).width) / 2;
            boxes.push({ left: (left + ctx.measureText(line.slice(0, from)).width) * scale - 3,
                right: (left + ctx.measureText(line.slice(0, until)).width) * scale + 3,
                top: (height + layout.paddingY + layout.lineHeight * index) * scale - 3,
                bottom: (height + layout.paddingY + layout.lineHeight * (index + 1)) * scale + 3 });
        });
        let orange = 0, outside = 0;
        for (let y = Math.ceil((height + layout.paddingY) * scale); y < canvas.height; y++) {
            for (let x = 0; x < canvas.width; x++) {
                const i = (y * canvas.width + x) * 4;
                const [r, g, b] = data.subarray(i, i + 3);
                if (r > 120 && g > 65 && b < 135 && r > g + 25 && g > b + 25) {
                    orange++;
                    if (!boxes.some(box => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)) outside++;
                }
            }
        }
        return { orange, outside, lines: boxes.length, expected: marked === null ? text : marked.replace(/\*\*/g, ''), text };
    }, marked);
    assert.equal(pixels.text, pixels.expected, label);
    assert.equal(pixels.outside, 0, label + ' only the confirmed range is orange: ' + JSON.stringify(pixels));
    if (marked === null) assert.equal(pixels.orange, 0, label);
    else assert.ok(pixels.orange > 0, label + ' target has orange pixels');
    return pixels;
}

async function checkCaption(page, file, remote) {
    await page.evaluate(() => {
        document.getElementById('toastContainer').replaceChildren();
        const state = window.captionTest = { captures: 0, encodes: [], held: [], holdNext: false,
            decoded: [], holdDecodeNext: false, text: new WeakMap() };
        state.book = { ...testBook, requests: testBook.requests.slice() };
        const proto = CanvasRenderingContext2D.prototype;
        state.drawImage = proto.drawImage;
        state.fillText = proto.fillText;
        state.toBlob = HTMLCanvasElement.prototype.toBlob;
        state.decode = HTMLImageElement.prototype.decode;
        state.fetch = window.fetch;
        proto.drawImage = function (source, ...args) {
            if (source instanceof HTMLVideoElement) {
                state.captures++;
                // Exercise full-size preview layouts with the tiny video fixture.
                this.canvas.width = 1280;
                this.canvas.height = 720;
                return state.drawImage.call(this, source, 0, 0, 1280, 720);
            }
            return state.drawImage.call(this, source, ...args);
        };
        proto.fillText = function (text, ...args) {
            const lines = state.text.get(this.canvas) || [];
            lines.push(text);
            state.text.set(this.canvas, lines);
            return state.fillText.call(this, text, ...args);
        };
        HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
            state.encodes.push({ text: (state.text.get(this) || []).join(' '), width: this.width, height: this.height });
            const hold = state.holdNext;
            state.holdNext = false;
            return state.toBlob.call(this, blob => {
                if (hold) state.held.push(() => callback(blob));
                else callback(blob);
            }, ...args);
        };
        HTMLImageElement.prototype.decode = function (...args) {
            const hold = state.holdDecodeNext;
            state.holdDecodeNext = false;
            const decoded = state.decode.apply(this, args);
            return hold ? decoded.then(() => new Promise(resolve => state.decoded.push(resolve))) : decoded;
        };
        window.fetch = async function (url, options) {
            if (options?.method === 'POST' && String(url).endsWith('/note')) {
                const preview = document.querySelector('#eudicFrame img');
                state.postedPreviewHash = sha256(await (await state.fetch(preview.src)).arrayBuffer());
            }
            return state.fetch(url, options);
        };
    });
    const preview = page.locator('#eudicFrame img');
    const caption = page.locator('[data-frame="caption"]');
    const include = page.locator('[data-frame="include"]');
    const current = page.locator('#eudicContextCurrent');
    const help = page.locator('[data-frame="caption-help"]');
    const tooltip = page.locator('#eudicFrameCaptionHelp');
    const digest = () => preview.evaluate(async img => {
        await img.decode();
        return { width: img.naturalWidth, height: img.naturalHeight, src: img.src,
            hash: sha256(await (await fetch(img.src)).arrayBuffer()) };
    });
    const waitForNewImage = async src => {
        await page.waitForFunction(old => {
            const img = document.querySelector('#eudicFrame img');
            return !img.hidden && img.src !== old && !document.querySelector('#eudicFrame [role=status]').textContent;
        }, src);
        return digest();
    };
    try {
        await openWord(page);
        await preview.waitFor({ state: 'visible' });
        assert.equal(await caption.isChecked(), false);
        assert.equal(await tooltip.isVisible(), false);
        const plain = await digest();
        const captures = await page.evaluate(() => captionTest.captures);
        await help.focus();
        await tooltip.waitFor({ state: 'visible' });
        assert.match(await tooltip.innerText(), /编辑后的当前句/);
        const viewport = page.viewportSize();
        if (!remote) {
            await current.click();
            await page.setViewportSize({ width: 390, height: 844 });
            await help.focus();
            await tooltip.waitFor({ state: 'visible' });
            const tip = await tooltip.boundingBox();
            assert.ok(tip.width > 200 && tip.x >= 11 && tip.x + tip.width <= 379, JSON.stringify(tip));
            await current.click();
            await page.setViewportSize(viewport);
            await help.focus();
            await tooltip.waitFor({ state: 'visible' });
        }
        await help.press('Escape');
        assert.equal(await tooltip.isVisible(), false);
        assert.equal(await page.locator('#eudicContextOverlay').isVisible(), true);
        if (remote) await help.tap();
        else await help.click();
        await tooltip.waitFor({ state: 'visible' });
        await current.click();
        assert.equal(await tooltip.isVisible(), false);

        for (const size of remote ? [{ width: 390, height: 844 }, { width: 390, height: 667 }]
            : [{ width: 1280, height: 720 }, { width: 1920, height: 1080 },
                { width: 390, height: 844 }, { width: 390, height: 667 }]) {
            await page.setViewportSize(size);
            await page.evaluate(() => {
                const state = captionTest;
                const selectors = ['#eudicContextDialog', '.eudic-context-row.is-current',
                    '#eudicContextCurrent', '#eudicFrame', '[data-frame="zoom"]'];
                const bounds = () => selectors.map(selector => {
                    const rect = document.querySelector(selector).getBoundingClientRect();
                    return [rect.x, rect.y, rect.width, rect.height];
                });
                const baseline = bounds();
                state.stability = { samples: 0, failures: [] };
                state.stabilityActive = true;
                const sample = () => {
                    const image = document.querySelector('#eudicFrame img');
                    const badBounds = bounds().some((rect, i) => rect.some((value, j) => Math.abs(value - baseline[i][j]) > 0.5));
                    state.stability.samples++;
                    if (state.stability.failures.length < 8 && (badBounds || image.hidden || !image.complete || !image.naturalWidth)) {
                        state.stability.failures.push({ badBounds, hidden: image.hidden,
                            complete: image.complete, width: image.naturalWidth, bounds: bounds() });
                    }
                };
                state.stabilityObserver = new MutationObserver(sample);
                state.stabilityObserver.observe(document.getElementById('eudicFrame'),
                    { subtree: true, attributes: true, childList: true });
                const tick = () => {
                    if (!state.stabilityActive) return;
                    sample();
                    state.stabilityFrame = requestAnimationFrame(tick);
                };
                tick();
                state.holdDecodeNext = true;
            });
            const old = await preview.getAttribute('src');
            await caption.check();
            await page.waitForFunction(() => captionTest.decoded.length === 1);
            assert.equal(await preview.getAttribute('src'), old, 'keep the old preview until decoding finishes');
            const hint = await page.locator('#eudicFrame [role=status]').evaluate(el => ({
                text: el.textContent, position: getComputedStyle(el).position,
                bounds: el.getBoundingClientRect().toJSON(), frame: el.parentElement.getBoundingClientRect().toJSON()
            }));
            assert.match(hint.text, /正在更新画面/);
            assert.equal(hint.position, 'absolute', 'updating must not add a layout row');
            assert.ok(hint.bounds.left >= hint.frame.left && hint.bounds.right <= hint.frame.right);
            await page.locator('#eudicContextDialog').screenshot({ path: path.join(root,
                'test-results/eudic-frame', file + '-updating-' + size.width + 'x' + size.height + '.png') });
            await page.evaluate(() => captionTest.decoded.shift()());
            const updated = await waitForNewImage(old);
            assert.ok(updated.height > plain.height);
            await caption.uncheck();
            const restored = await waitForNewImage(updated.src);
            assert.equal(restored.hash, plain.hash);
            const stability = await page.evaluate(async () => {
                await new Promise(requestAnimationFrame);
                await new Promise(requestAnimationFrame);
                captionTest.stabilityActive = false;
                captionTest.stabilityObserver.disconnect();
                cancelAnimationFrame(captionTest.stabilityFrame);
                return captionTest.stability;
            });
            assert.ok(stability.samples > 0);
            assert.deepEqual(stability.failures, [], JSON.stringify({ size, stability }));
        }
        await page.setViewportSize(viewport);
        const beforeRapidToggle = await digest();
        await page.evaluate(() => { captionTest.holdDecodeNext = true; });
        await caption.check();
        await page.waitForFunction(() => captionTest.decoded.length === 1);
        await page.evaluate(() => {
            const checkbox = document.querySelector('[data-frame="caption"]');
            for (let i = 0; i < 9; i++) {
                checkbox.checked = !checkbox.checked;
                checkbox.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
        assert.equal(await preview.getAttribute('src'), beforeRapidToggle.src);
        await page.evaluate(() => captionTest.decoded.shift()());
        assert.equal((await waitForNewImage(beforeRapidToggle.src)).hash, plain.hash,
            'a superseded decoded image cannot replace the latest unchecked state');

        await caption.check();
        const withCaption = await waitForNewImage(plain.src);
        assert.equal(withCaption.width, plain.width);
        assert.ok(withCaption.height > plain.height);
        const pixels = await preview.evaluate(async img => {
            await img.decode();
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
            const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
            return { top: Array.from(ctx.getImageData(5, 5, 1, 1).data),
                bottom: Array.from(ctx.getImageData(1, canvas.height - 2, 1, 1).data) };
        });
        assert.ok(pixels.top[1] > 230, JSON.stringify(pixels));
        assert.ok(pixels.bottom.slice(0, 3).every(value => value < 50), JSON.stringify(pixels));
        await current.fill('Go again — 慢慢来 <tag> & text.');
        const edited = await waitForNewImage(withCaption.src);
        assert.notEqual(edited.hash, withCaption.hash);
        assert.ok(await page.evaluate(() => captionTest.encodes.at(-1).text.includes('慢慢来 <tag> & text.')));
        const encodes = await page.evaluate(() => captionTest.encodes.length);
        await page.locator('#eudicContextEntryWord').fill('going');
        assert.equal((await digest()).hash, edited.hash);
        assert.equal(await page.evaluate(() => captionTest.encodes.length), encodes);
        await page.locator('#eudicContextReset').click();
        const reset = await waitForNewImage(edited.src);
        assert.equal(reset.hash, withCaption.hash);
        assert.equal(await page.evaluate(() => captionTest.captures), captures, 'editing must reuse the clean frame');
        await include.uncheck();
        assert.equal(await page.locator('[data-frame="zoom"]').isVisible(), false);
        assert.equal(await caption.isDisabled(), true);
        assert.equal(await caption.isChecked(), true);
        await include.check();
        await preview.waitFor({ state: 'visible' });
        assert.equal(await caption.isChecked(), true);
        assert.equal((await digest()).hash, withCaption.hash);
        assert.equal(await page.evaluate(() => captionTest.captures), captures);

        await page.locator('[data-frame="zoom"]').click();
        await page.locator('.eudic-frame-zoom').waitFor({ state: 'visible' });
        assert.equal(await page.locator('.eudic-frame-zoom img').getAttribute('src'), (await digest()).src);
        await page.locator('.eudic-frame-zoom button').press('Escape');
        assert.equal(await page.locator('.eudic-frame-zoom').count(), 0);
        assert.equal(await page.locator('#eudicContextOverlay').isVisible(), true);

        await page.evaluate(() => Object.assign(testBook, { word: null, note: null, requests: [], ignoreWord: false }));
        await current.fill('Go again. ' + 'word '.repeat(5000));
        await page.waitForFunction(() => document.querySelector('#eudicFrame [role=status]').textContent.includes('当前句过长'));
        await page.locator('#eudicContextSubmit').click();
        await page.waitForFunction(() => document.querySelector('#eudicContextError').textContent.includes('当前句过长'));
        assert.deepEqual(await page.evaluate(() => testBook.requests), ['GET word']);
        await current.fill('Go again.');
        await preview.waitFor({ state: 'visible' });

        await page.locator('[data-frame="change"]').click();
        await page.locator('#eudicFrame [type=range]').evaluate(slider => {
            slider.value = '2.2'; slider.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:02.200');
        assert.equal(await page.evaluate(() => captionTest.captures), captures + 1);
        await page.evaluate(() => { captionTest.holdNext = true; });
        await current.fill('Go again. First version.');
        await page.waitForFunction(() => captionTest.held.length === 1);
        await current.fill('Go again. Final version.');
        await page.evaluate(() => Object.assign(testBook, { word: null, note: null, requests: [] }));
        await page.locator('#eudicContextSubmit').click();
        assert.equal(await caption.isDisabled(), true);
        await page.evaluate(() => captionTest.held.shift()());
        await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden' });
        const posted = await page.evaluate(async () => {
            const template = document.createElement('template'); template.innerHTML = testBook.note;
            return { note: testBook.note, previewHash: captionTest.postedPreviewHash,
                noteHash: sha256(await (await fetch(template.content.querySelector('img').src)).arrayBuffer()),
                text: captionTest.encodes.at(-1).text };
        });
        assert.equal(posted.previewHash, posted.noteHash);
        assert.match(posted.note, /Final version/);
        assert.match(posted.text, /Final version/);
        assert.doesNotMatch(posted.text, /First version/);

        await openWord(page);
        await preview.waitFor({ state: 'visible' });
        assert.equal(await caption.isChecked(), false, 'a new word starts without a caption');
        await page.evaluate(() => { captionTest.holdNext = true; });
        await caption.check();
        await page.waitForFunction(() => captionTest.held.length === 1);
        await page.locator('#eudicContextCancel').click();
        const beforeReopen = await page.evaluate(() => captionTest.captures);
        await openWord(page);
        await page.waitForFunction(before => captionTest.captures > before, beforeReopen);
        await page.evaluate(() => captionTest.held.shift()());
        await preview.waitFor({ state: 'visible' });
        assert.equal(await caption.isChecked(), false);
        assert.equal((await digest()).height, plain.height, 'late encodes cannot overwrite the new dialog');
        await page.locator('#eudicContextCancel').click();

        await openWord(page);
        await preview.waitFor({ state: 'visible' });
        await page.evaluate(() => { captionTest.holdDecodeNext = true; });
        await caption.check();
        await page.waitForFunction(() => captionTest.decoded.length === 1);
        await page.locator('#eudicContextCancel').click();
        await openWord(page);
        await page.evaluate(() => captionTest.decoded.shift()());
        await preview.waitFor({ state: 'visible' });
        assert.equal(await caption.isChecked(), false);
        assert.equal((await digest()).height, plain.height, 'late decoding cannot overwrite the reopened dialog');
        await page.locator('#eudicContextCancel').click();

        const portrait = await page.evaluate(() => {
            const frame = document.createElement('canvas'); frame.width = 900; frame.height = 1600;
            const combined = SvpEudicFrame.composeCaption(frame, 'Take your time，慢慢来。');
            return { width: combined.width, height: combined.height };
        });
        assert.equal(portrait.height, 1600);
        assert.ok(portrait.width < 900);
        const captionRendering = await page.evaluate(() => {
            const frame = document.createElement('canvas'); frame.width = 1280; frame.height = 720;
            const ctx = frame.getContext('2d');
            const sky = ctx.createLinearGradient(0, 0, 1280, 720);
            sky.addColorStop(0, '#8daeb8'); sky.addColorStop(1, '#425b4f');
            ctx.fillStyle = sky; ctx.fillRect(0, 0, 1280, 720);
            ctx.fillStyle = '#ffffff'; ctx.font = '32px Arial, "Microsoft YaHei", sans-serif';
            ctx.textAlign = 'center'; ctx.fillText('原片自带的文字保持原样', 640, 665);
            const image = document.createElement('img'); image.id = 'caption-render-fixture';
            image.style.cssText = 'display:block;width:720px;max-width:100%;height:auto';
            const sentence = 'Go again, even when the road ahead is uncertain. 慢慢来，每一步都有意义。';
            const plain = SvpEudicFrame.composeCaption(frame, sentence);
            const colored = SvpEudicFrame.composeCaption(frame, sentence,
                { start: sentence.indexOf('even'), end: sentence.indexOf('. 慢') });
            image.src = colored.toDataURL('image/jpeg', 0.87);
            document.body.appendChild(image);
            const before = plain.getContext('2d').getImageData(0, 0, plain.width, plain.height).data;
            const after = colored.getContext('2d').getImageData(0, 0, colored.width, colored.height).data;
            const captionStart = frame.height * colored.width * 4;
            const backgroundRed = before[captionStart];
            let orange = 0, white = 0, redMismatches = 0;
            for (let i = captionStart; i < after.length; i += 4) {
                if (after[i] === 255 && after[i + 1] === 173 && after[i + 2] === 51) orange++;
                if (after[i] === 255 && after[i + 1] === 255 && after[i + 2] === 255) white++;
                // White and #FFAD33 share red=255. Solid and gradient fills can round
                // one level apart on antialiased edges.
                const edge = before[i] > backgroundRed && before[i] < 255;
                if (Math.abs(before[i] - after[i]) > (edge ? 1 : 0)) redMismatches++;
            }
            return { orange, white, redMismatches, sameSize: plain.width === colored.width && plain.height === colored.height };
        });
        assert.ok(captionRendering.orange > 20, 'the caption uses exactly #FFAD33 before JPEG encoding');
        assert.ok(captionRendering.white > 20, 'surrounding text stays white');
        assert.equal(captionRendering.redMismatches, 0, 'only antialiased edges may differ by one red level');
        assert.equal(captionRendering.sameSize, true, 'color does not change layout');
        fs.mkdirSync(path.join(root, 'test-results/eudic-frame'), { recursive: true });
        await page.locator('#caption-render-fixture').screenshot({ path: path.join(root, 'test-results/eudic-frame', file + '-caption.png') });
        await page.locator('#caption-render-fixture').evaluate(image => image.remove());
        console.log(file + ' caption cache, tooltip, zoom, readback and cancellation passed');
    } finally {
        await Promise.race([page.evaluate(() => {
            const state = captionTest;
            state.held.splice(0).forEach(release => release());
            state.decoded.splice(0).forEach(release => release());
            state.stabilityActive = false;
            state.stabilityObserver?.disconnect();
            cancelAnimationFrame(state.stabilityFrame);
            CanvasRenderingContext2D.prototype.drawImage = state.drawImage;
            CanvasRenderingContext2D.prototype.fillText = state.fillText;
            HTMLCanvasElement.prototype.toBlob = state.toBlob;
            HTMLImageElement.prototype.decode = state.decode;
            window.fetch = state.fetch;
            Object.assign(testBook, state.book);
        }).catch(() => {}), new Promise(resolve => setTimeout(resolve, 2000))]);
    }
}

async function check(page, file, remote) {
    await page.route(/^https?:/, route => {
        // Emulate a directly opened DUFS video. All unrelated network calls stay offline.
        if (route.request().url() === 'https://media.test/frame.webm' || route.request().url() === 'https://media.test/frame-audio.webm') {
            const body = fs.readFileSync(route.request().url().endsWith('frame-audio.webm')
                ? path.join(root, 'test/fixtures/eudic-frame-audio.webm') : movie);
            const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || '');
            const from = range ? Number(range[1]) : 0;
            const end = range && range[2] ? Math.min(body.length - 1, Number(range[2])) : body.length - 1;
            return route.fulfill({ status: range ? 206 : 200, body: body.subarray(from, end + 1), headers: {
                'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes', 'Content-Type': 'video/webm',
                ...(range ? { 'Content-Range': 'bytes ' + from + '-' + end + '/' + body.length } : {})
            } });
        }
        return route.abort();
    });
    await page.addInitScript(() => {
        localStorage.setItem('EUDIC_STUDY_AUTHORIZATION_V1', 'NIS test');
        const book = window.testBook = { word: null, note: null, requests: [], ignoreWord: false };
        const bookUrl = 'https://api.frdic.com/api/open/v1/studylist/';
        const original = window.fetch;
        window.fetch = async (url, options) => {
            const path = String(url).split('?')[0];
            if (path === bookUrl + 'word' || path === bookUrl + 'note') {
                const field = path.slice(bookUrl.length);
                book.requests.push(options.method + ' ' + field);
                if (options.method === 'GET') {
                    if (field === 'note' && book.note !== null) {
                        return Response.json({ data: { note: '<!--meta files {"image_list":[]} -->' + book.note } });
                    }
                    return Response.json({ data: book[field] === null ? null : { [field]: book[field] } });
                }
                if (field === 'note' || !book.ignoreWord) book[field] = JSON.parse(options.body)[field];
                return Response.json({});
            }
            return original(url, options);
        };
    });
    await page.goto(pathToFileURL(path.join(root, file)).href);
    // Existing selection/frame suites default to audio-checked too; stub only MediaRecorder capture
    // so they exercise full Note + audio tag + noteMatches roundtrip without real-time recording cost.
    const stubAudioB64 = fs.readFileSync(stubAudioFile).toString('base64');
    await page.evaluate(async b64 => {
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const blob = new Blob([bytes], { type: 'audio/webm' });
        window.__realRecordClip = window.SvpEudicAudio.recordClip;
        window.__useStubAudio = true;
        window.SvpEudicAudio.recordClip = (src, start, end, options) => window.__useStubAudio
            ? Promise.resolve({ blob, mimeType: 'audio/webm', duration: Math.max(0.05, end - start) })
            : window.__realRecordClip(src, start, end, options);
    }, stubAudioB64);
    if (remote) {
        await page.locator('#videoUrl').fill('https://media.test/frame.webm');
        await page.locator('#loadVideoUrl').click();
    } else await page.locator('#videoFile').setInputFiles(movie);
    await page.waitForFunction(() => document.querySelector('#video').readyState >= 2);
    await page.locator('#videoFile').setInputFiles(cueFile);
    await page.waitForFunction(() => document.querySelectorAll('#subtitles .subtitle').length === 2);
    if (process.env.SVP_CAPTION_ONLY) {
        await page.locator('#textLength').fill('1');
        await page.locator('#videoFile').setInputFiles({ name: 'caption.srt', mimeType: 'text/plain',
            buffer: Buffer.from('1\n00:00:02,000 --> 00:00:04,000\nGo again.\n\n') });
        await page.waitForFunction(() => document.querySelector('#subtitles .subtitle')?.textContent.includes('Go again.'));
        await checkCaption(page, file, remote);
        return;
    }
    await page.locator('#textLength').fill('40');
    await page.waitForFunction(() => document.querySelectorAll('#subtitles .subtitle').length === 1);
    await page.locator('#subtitleDelay').click();
    await page.locator('#video').evaluate(async video => {
        video.pause();
        const done = new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
        video.currentTime = 5;
        await done;
        window.mainSeeks = 0;
        video.addEventListener('seeking', () => window.mainSeeks++);
    });
    await openWord(page);
    const preview = page.locator('#eudicFrame img');
    await preview.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#eudicFrame output').innerText(), '0:02.200');
    await assertColor(page, 1);
    await page.locator('[data-frame="change"]').click();
    await page.locator('#eudicFrame [type=range]').evaluate(slider => {
        slider.value = '1.4';
        slider.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:01.400');
    await assertColor(page, 0);
    const wanted = await preview.evaluate(async img => window.sha256(await (await fetch(img.src)).arrayBuffer()));
    const entry = remote ? 'went' : 'going';
    await page.locator('#eudicContextEntryWord').fill(entry);
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden' });
    const data = await page.evaluate(async () => {
        const template = document.createElement('template');
        template.innerHTML = testBook.note;
        const image = template.content.querySelector('img');
        return { word: testBook.word, note: testBook.note,
            imageSha256: sha256(await (await fetch(image.src)).arrayBuffer()),
            requests: testBook.requests.slice(), seeks: mainSeeks, paused: document.querySelector('#video').paused };
    });
    assert.equal(data.imageSha256, wanted);
    assert.equal(data.word, entry);
    assert.match(data.note, /\*\*Go\*\*/);
    assert.match(data.note, /First &amp; last\./);
    assert.doesNotMatch(data.note, /<\/?[bi]>/);
    assert.doesNotMatch(data.note, /0:01\.400/);
    assert.equal(data.seeks, 0);
    assert.equal(data.paused, true);
    assert.deepEqual(data.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    await openWord(page);
    assert.equal(await page.locator('[data-frame="include"]').isChecked(), true);
    await page.locator('#eudicContextCancel').click();
    await page.locator('#textLength').fill('1');
    await page.locator('#videoFile').setInputFiles({ name: 'context-layout.srt', mimeType: 'text/plain', buffer: Buffer.from(
        '1\n00:00:00,000 --> 00:00:01,000\nYou wound up in the hospital.\n\n'
        + '2\n00:00:01,000 --> 00:00:03,000\nGo on with the current sentence.\n\n'
        + '3\n00:00:03,000 --> 00:00:05,000\nI am really, really sorry.\n\n'
    ) });
    await page.waitForFunction(() => document.querySelectorAll('#subtitles .subtitle').length === 3);
    await openWord(page);
    await preview.waitFor({ state: 'visible' });
    // The video fixture is only 96x54. Exercise layout with an HD-sized preview.
    await preview.evaluate(async img => {
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        img.src = canvas.toDataURL('image/jpeg');
        await img.decode();
    });
    const originalViewport = page.viewportSize();
    for (const viewport of remote ? [{ width: 390, height: 844 }, { width: 390, height: 667 }]
        : [{ width: 1280, height: 720 }, { width: 1024, height: 768 }, { width: 1920, height: 1080 },
            { width: 701, height: 768 }, { width: 700, height: 768 }]) {
        await page.setViewportSize(viewport);
        const layout = await page.evaluate(() => {
            const body = document.querySelector('.eudic-context-body');
            const selectors = ['#eudicContextEntryWord', '.eudic-context-row.is-current', '#eudicFrame', '#eudicContextPreviousRow', '#eudicContextNextRow'];
            const bounds = selectors.map(selector => {
                const rect = document.querySelector(selector).getBoundingClientRect();
                return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
            });
            const toolbar = document.querySelector('.eudic-frame-toolbar');
            return { bounds, image: document.querySelector('#eudicFrame img').getBoundingClientRect().toJSON(),
                tools: Array.from(toolbar.children, node => node.getBoundingClientRect().toJSON()),
                toolbarHeight: toolbar.getBoundingClientRect().height,
                body: body.getBoundingClientRect().toJSON(), scrollTop: body.scrollTop,
                overflowX: body.scrollWidth - body.clientWidth, resize: getComputedStyle(document.querySelector('#eudicContextDialog')).resize };
        });
        assert.equal(layout.scrollTop, 0);
        assert.equal(layout.resize, 'none');
        assert.ok(layout.overflowX <= 1);
        assert.ok(layout.bounds[0].bottom <= layout.bounds[1].top);
        if (viewport.width > 700) {
            assert.ok(Math.abs(layout.bounds[1].top - layout.bounds[2].top) <= 1);
            assert.ok(Math.abs(layout.bounds[1].bottom - layout.bounds[2].bottom) <= 1);
            assert.ok(layout.bounds[1].right <= layout.bounds[2].left);
            assert.ok(Math.abs(layout.bounds[3].top - layout.bounds[4].top) <= 1);
            assert.ok(layout.bounds[3].right <= layout.bounds[4].left);
            assert.ok(Math.max(layout.bounds[1].bottom, layout.bounds[2].bottom) <= layout.bounds[3].top);
        } else {
            for (let i = 1; i < layout.bounds.length; i++) assert.ok(layout.bounds[i - 1].bottom <= layout.bounds[i].top);
        }
        assert.ok(layout.image.top >= layout.body.top);
        assert.ok(layout.image.bottom <= layout.body.bottom + 1, JSON.stringify({ viewport, layout }));
        if (Math.abs(layout.tools[0].top - layout.tools[1].top) <= 1) {
            assert.ok(layout.tools[0].right <= layout.tools[1].left);
            assert.ok(layout.toolbarHeight <= 33);
        } else {
            assert.ok(Math.abs(layout.tools[0].left - layout.tools[1].left) <= 1);
            assert.ok(layout.toolbarHeight <= 77);
        }
    }
    await page.setViewportSize(originalViewport);
    await page.locator('#eudicContextCurrent').fill('Go changed.');
    await page.locator('#eudicContextReset').click();
    assert.equal(await page.locator('#eudicContextCurrent').inputValue(), 'Go on with the current sentence.');
    await page.evaluate(() => Object.assign(window.testBook, { word: null, note: null, requests: [] }));
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden' });
    const contextNote = await page.evaluate(() => testBook.note);
    assert.ok(contextNote.includes('> You wound up in the hospital.\n'
        + '> **Go** on with the current sentence.\n'
        + '> I am really, really sorry.'));
    await page.locator('#textLength').fill('40');
    for (const [surface, edited] of [["mergin'", "mergin'"], ['mergin’', 'mergin’'], ['mergin’', "mergin'"], ['don’t', 'don’t']]) {
        const contraction = surface === 'don’t';
        const sentence = contraction ? 'I don’t know.' : String.raw`{\an8}It’s just the process itself of ${surface} mind with body`;
        await page.locator('#videoFile').setInputFiles({ name: 'apostrophes.srt', mimeType: 'text/plain',
            buffer: Buffer.from('1\n00:00:01,000 --> 00:00:03,000\n' + sentence + '\n\n') });
        await page.waitForFunction(text => document.querySelector('#subtitles .subtitle')?.textContent === text, sentence);
        await page.evaluate(word => {
            const node = document.querySelector('#subtitles .subtitle').firstChild;
            const start = node.textContent.indexOf(word);
            const range = document.createRange();
            range.setStart(node, start);
            range.setEnd(node, start + 5);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
        }, surface);
        await page.locator('#aiSelectionAddEudic').click();
        await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), contraction ? "don't" : 'mergi');
        assert.equal(await page.locator('#eudicContextSubmit').isEnabled(), true);
        const entryWord = contraction ? "don't" : 'merging';
        await page.locator('#eudicContextEntryWord').fill(entryWord);
        if (edited !== surface) await page.locator('#eudicContextCurrent').fill(sentence.replace(surface, edited));
        assert.equal(await page.locator('#eudicContextSubmit').isEnabled(), true);
        assert.equal(await page.locator('#eudicContextPreview strong').innerText(), edited);
        await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:02.100');
        await page.evaluate(() => Object.assign(window.testBook, { word: null, note: null, requests: [] }));
        await page.locator('#eudicContextSubmit').click();
        await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden' });
        const published = await page.evaluate(() => ({ word: testBook.word, note: testBook.note, requests: testBook.requests }));
        assert.equal(published.word, entryWord);
        assert.ok(published.note.includes('**' + edited + '**'));
        assert.deepEqual(published.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    }
    const json = { diarization_info: [], video_duration: 6, asr_info: [{
        text: '  Go Go Go Go', start: 0, end: 6,
        words: [0, 1, 2, 4].map(t => ({ word: 'Go', start: t, end: t + 0.4 }))
    }] };
    await page.locator('#videoFile').setInputFiles({ name: 'words.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelectorAll('.subtitle-word').length === 4);
    await page.locator('#video').evaluate(async video => {
        video.currentTime = 0.2;
        await new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
        video.playbackRate = 0.5;
        await video.play();
        window.mainSeeks = 0;
    });
    await page.evaluate(() => {
        const original = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (callback) {
            HTMLCanvasElement.prototype.toBlob = original;
            callback(null);
        };
    });
    await openWord(page, 3);
    await page.locator('[data-frame="retry"]').waitFor({ state: 'visible' });
    await page.locator('#eudicContextSubmit').click();
    assert.equal(await page.locator('#eudicContextOverlay').isVisible(), true);
    await page.locator('[data-frame="retry"]').click();
    await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:04.300');
    await assertColor(page, 2);
    assert.match(await page.locator('#eudicContextWordStatus').innerText(), /第 4 处/);
    const playing = await page.locator('#video').evaluate(video => {
        const state = { paused: video.paused, time: video.currentTime, seeks: window.mainSeeks };
        video.pause();
        return state;
    });
    assert.equal(playing.paused, false);
    assert.equal(playing.seeks, 0);
    assert.ok(playing.time < 4, 'main player stayed in its own scene');
    await page.locator('[data-frame="include"]').uncheck();
    assert.equal(await preview.isVisible(), false);
    await page.locator('#eudicContextCancel').click();
    await openWord(page, 1, 2);
    await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:01.800');
    assert.equal((await page.locator('#eudicContextEntryWord').inputValue()).toLowerCase(), 'go go');
    await page.locator('#eudicContextCancel').click();
    json.asr_info = [{ text: 'Hello… world.', start: 1, end: 5, words: [
        { word: 'Hello', start: 1, end: 1.5 },
        { word: '...', start: 1.5, end: 1.7 },
        { word: ' world.', start: 4, end: 4.5 }
    ] }];
    await page.locator('#videoFile').setInputFiles({ name: 'punctuation.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelectorAll('.subtitle-word').length === 3);
    await page.locator('.subtitle-word').last().dblclick();
    await page.locator('#aiSelectionAddEudic').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), 'world');
    assert.equal(await page.locator('#eudicContextPreview strong').innerText(), 'world');
    await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:03.100');
    await page.locator('#eudicContextCancel').click();
    json.asr_info[0].text = 'Hello… Go Go.';
    json.asr_info[0].words.splice(2, 1, { word: ' Go', start: 2, end: 2.5 }, { word: ' Go.', start: 4, end: 4.5 });
    await page.locator('#videoFile').setInputFiles({ name: 'repeated.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelectorAll('.subtitle-word').length === 4);
    for (const index of [2, 3]) {
        await page.locator('.subtitle-word').nth(index).dblclick();
        await page.locator('#aiSelectionAddEudic').click();
        await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), 'Go');
        assert.match(await page.locator('#eudicContextWordStatus').innerText(), new RegExp('第 ' + (index - 1) + ' 处'));
        await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:03.100');
        await page.locator('#eudicContextCancel').click();
    }
    json.asr_info = [{ text: 'Go Go… now', start: 1, end: 5, words: [
        { word: 'Go', start: 1, end: 1.4 },
        { word: 'Go', start: 2, end: 2.4 },
        { word: '...', start: 2.4, end: 2.6 },
        { word: 'now', start: 4, end: 4.5 }
    ] }];
    await page.locator('#videoFile').setInputFiles({ name: 'joined-words.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelectorAll('.subtitle-word').length === 4 && document.querySelector('#subtitles .subtitle').textContent.startsWith('GoGo'));
    const secondGo = await page.locator('.subtitle-word').nth(1).boundingBox();
    await page.mouse.move(secondGo.x + 0.3, secondGo.y + secondGo.height / 2);
    await page.mouse.down();
    await page.mouse.move(secondGo.x + secondGo.width - 0.3, secondGo.y + secondGo.height / 2, { steps: 8 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => getSelection().toString()), 'Go');
    await page.locator('#aiSelectionAddEudic').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), 'Go');
    assert.match(await page.locator('#eudicContextWordStatus').innerText(), /第 2 处/);
    await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:03.100');
    await page.locator('#eudicContextCancel').click();
    json.asr_info = [{ text: 'He needs help because he fell at the café.', start: 1, end: 5,
        words: ['He', ' needs', ' help', ' because', ' he', ' fell', ' at', ' the', ' cafe.']
            .map((word, index) => ({ word, start: 1 + index * 0.4, end: 1.2 + index * 0.4 })) }];
    await page.locator('#videoFile').setInputFiles({ name: 'partial-word.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelectorAll('.subtitle-word').length === 9);
    await page.evaluate(() => {
        const node = document.querySelectorAll('.subtitle-word')[2].firstChild;
        const start = node.textContent.indexOf('help');
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + 2);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
    });
    await page.locator('#aiSelectionAddEudic').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), 'he');
    assert.equal(await page.locator('#eudicContextSurfaceWord').innerText(), 'help');
    assert.equal(await page.locator('#eudicContextPreview strong').innerText(), 'help');
    await page.locator('#eudicContextEntryWord').fill('help');
    await page.evaluate(() => Object.assign(window.testBook, { word: null, note: null, requests: [] }));
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden' });
    const partialNote = await page.evaluate(() => ({ word: testBook.word, note: testBook.note, requests: testBook.requests }));
    assert.equal(partialNote.word, 'help');
    assert.ok(partialNote.note.includes('He needs **help** because he fell at the café.'));
    assert.deepEqual(partialNote.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    json.asr_info = [{ text: 'Go Go Go… now', start: 1, end: 5,
        words: ['Go', 'Go', 'Go', '...', 'now'].map((word, index) => ({ word, start: 1 + index * 0.5, end: 1.2 + index * 0.5 })) }];
    await page.locator('#videoFile').setInputFiles({ name: 'partial-repeated-word.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelectorAll('.subtitle-word').length === 5);
    await page.evaluate(() => {
        const node = document.querySelectorAll('.subtitle-word')[2].firstChild;
        const range = document.createRange();
        range.setStart(node, 1);
        range.setEnd(node, 2);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
    });
    await page.locator('#aiSelectionAddEudic').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), 'o');
    assert.equal(await page.locator('#eudicContextSurfaceWord').innerText(), 'Go');
    assert.match(await page.locator('#eudicContextWordStatus').innerText(), /第 3 处/);
    await page.locator('#eudicContextCancel').click();
    json.asr_info = [{ text: 'Go now.', start: 1, end: 5, words: [
        { word: ' Go', start: 1, end: 2 },
        { word: ' now.', start: 3, end: 5 }
    ] }];
    await page.locator('#videoFile').setInputFiles({ name: 'leading-space.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelectorAll('.subtitle-word').length === 2);
    await page.evaluate(() => {
        const word = document.querySelector('.subtitle-word').firstChild;
        const range = document.createRange();
        range.setStart(word, 0);
        range.setEnd(word, word.textContent.length);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
    });
    await page.locator('#aiSelectionAddEudic').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), 'Go');
    assert.equal(await page.locator('#eudicContextPreview strong').innerText(), 'Go');
    await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:01.600');
    await page.locator('#eudicContextCancel').click();
    json.asr_info = [{ text: 'İstanbul is nice.', start: 1, end: 5, words: [
        { word: 'İstanbul', start: 1, end: 1.8 },
        { word: ' is', start: 2, end: 2.5 },
        { word: ' nice.', start: 3, end: 5 }
    ] }];
    await page.locator('#videoFile').setInputFiles({ name: 'unicode.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelectorAll('.subtitle-word').length === 3);
    await page.locator('.subtitle-word').nth(1).dblclick();
    await page.locator('#aiSelectionAddEudic').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), 'is');
    await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:02.350');
    await page.evaluate(() => Object.assign(window.testBook, { word: null, note: null, requests: [] }));
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden' });
    const unicodeNote = await page.evaluate(() => ({ word: testBook.word, note: testBook.note, requests: testBook.requests }));
    assert.equal(unicodeNote.word, 'is');
    assert.match(unicodeNote.note, /İstanbul \*\*is\*\* nice\./);
    assert.deepEqual(unicodeNote.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    json.asr_info = [{ text: 'İstanbul a café.', start: 1, end: 5, words: [
        { word: 'İstanbul', start: 1, end: 1.8 },
        { word: ' a', start: 2, end: 2.5 },
        { word: ' cafe.', start: 3, end: 5 }
    ] }];
    await page.locator('#videoFile').setInputFiles({ name: 'unicode-fallback.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelector('#subtitles .transparent-sentence')?.textContent === 'İstanbul a café.');
    await page.locator('.subtitle-word').nth(1).dblclick();
    await page.locator('#aiSelectionAddEudic').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), 'a');
    assert.equal(await page.locator('#eudicContextPreview strong').innerText(), 'a');
    await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:03.100');
    await page.evaluate(() => Object.assign(window.testBook, { word: null, note: null, requests: [] }));
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden' });
    const fallbackNote = await page.evaluate(() => ({ word: testBook.word, note: testBook.note, requests: testBook.requests }));
    assert.equal(fallbackNote.word, 'a');
    assert.match(fallbackNote.note, /İstanbul \*\*a\*\* café\./);
    assert.deepEqual(fallbackNote.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    await checkSelectionCases(page);
    json.asr_info = [{ text: 'Go now.', start: 1, end: 5, words: [
        { word: 'Go', start: 1, end: 2 },
        { word: ' now.', start: 4, end: 4 }
    ] }];
    await page.locator('#videoFile').setInputFiles({ name: 'zero-duration.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelectorAll('.subtitle-word').length === 2);
    const clickToPlay = await page.locator('#clickToPlay').isChecked();
    await page.locator('#clickToPlay').uncheck();
    await page.locator('.subtitle-word').nth(1).click();
    await page.waitForFunction(() => Math.abs(document.querySelector('#video').currentTime - 4.1) < 0.01);
    await page.locator('.subtitle-word').nth(1).dblclick();
    await page.locator('#aiSelectionAddEudic').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), 'now');
    await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:03.100');
    await page.locator('#eudicContextCancel').click();
    if (clickToPlay) await page.locator('#clickToPlay').check();
    json.asr_info = [{ text: 'Go again.', start: 2, end: 4 }];
    await page.locator('#videoFile').setInputFiles({ name: 'rows.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
    await page.waitForFunction(() => document.querySelector('#subtitles .subtitle')?.firstChild.textContent === 'Go again.');
    await openWord(page);
    await page.waitForFunction(() => document.querySelector('#eudicFrame output').textContent === '0:03.100');
    await assertColor(page, 1);
    await page.locator('#eudicContextCancel').click();
    await checkCaption(page, file, remote);
    await page.locator('#video').evaluate(video => { video.removeAttribute('src'); video.load(); });
    await openWord(page);
    assert.equal(await page.locator('#eudicFrame').isVisible(), false);
    const textOnlyWidth = await page.locator('.eudic-context-primary').evaluate(group => ({
        group: group.getBoundingClientRect().width,
        current: group.querySelector('.is-current').getBoundingClientRect().width
    }));
    assert.ok(Math.abs(textOnlyWidth.group - textOnlyWidth.current) <= 1);
    await page.locator('#eudicContextEntryWord').fill('go');
    await page.evaluate(() => Object.assign(window.testBook, { note: 'my previous note', requests: [], ignoreWord: true }));
    await page.locator('#eudicContextSubmit').click();
    const error = page.locator('#eudicContextError');
    await error.waitFor({ state: 'visible' });
    assert.match(await error.innerText(), /笔记已保存/);
    assert.equal(await page.locator('#eudicContextSubmit').isEnabled(), true);
    assert.equal(await page.locator('#eudicContextEntryWord').inputValue(), 'go');
    const failed = await page.evaluate(() => window.testBook);
    assert.match(failed.note, /\*\*Go\*\*/);
    assert.deepEqual(failed.requests, [
        'GET word', 'POST note', 'GET note', 'POST word', 'GET word',
        'POST word', 'GET word', 'POST word', 'GET word'
    ]);
    await page.evaluate(() => Object.assign(window.testBook, { ignoreWord: false, requests: [] }));
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => window.testBook.requests), ['GET word', 'POST word', 'GET word']);
    await require('./test_eudic_audio_browser_cases').checkAudio(page, root);
    console.log(file + ' (' + (remote ? 'remote' : 'local') + ') frame preview, selection and publication passed');
}

(async () => {
    const browser = await chromium.launch({ headless: true,
        ...(process.env.SVP_CHROME_EXECUTABLE ? { executablePath: process.env.SVP_CHROME_EXECUTABLE } : { channel: 'chrome' }) });
    try {
        for (const [file, remote] of [['subtitle_video_player.html', false], ['subtitle_video_player.single.html', true]]) {
            const page = await browser.newPage(remote ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {});
            page.setDefaultTimeout(15000);
            try { await check(page, file, remote); } finally { await page.close(); }
        }
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
