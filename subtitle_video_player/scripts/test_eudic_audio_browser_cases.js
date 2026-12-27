'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Real-browser end-to-end coverage for subtitle context audio:
// live recording, playback preview, scheme-A wait/uncheck degradation, retries,
// remove-frame semantics, read-back healing and trackless fallback.
async function checkAudio(page, root) {
    const movieWithAudio = path.join(root, 'test/fixtures/eudic-frame-audio.webm');
    const moviePlain = path.join(root, 'test/fixtures/eudic-frame.webm');

    await page.route(/^https?:\/\/media\.test\/frame-audio\.webm$/, route => {
        const body = fs.readFileSync(movieWithAudio);
        const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || '');
        const from = range ? Number(range[1]) : 0;
        const end = range && range[2] ? Math.min(body.length - 1, Number(range[2])) : body.length - 1;
        return route.fulfill({
            status: range ? 206 : 200,
            body: body.subarray(from, end + 1),
            headers: {
                'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes', 'Content-Type': 'video/webm',
                ...(range ? { 'Content-Range': `bytes ${from}-${end}/${body.length}` } : {})
            }
        });
    });

    // Load remote CORS-enabled video carrying an Opus audio track.
    await page.locator('#videoUrl').fill('https://media.test/frame-audio.webm');
    await page.locator('#loadVideoUrl').click();
    await page.waitForFunction(() => {
        const v = document.querySelector('#video');
        return v.readyState >= 2 && v.duration > 5 && (v.currentSrc || '').includes('frame-audio.webm');
    });
    await page.locator('#videoFile').setInputFiles({
        name: 'audio-cues.srt', mimeType: 'text/plain', buffer: Buffer.from(
            '1\n00:00:00,200 --> 00:00:02,600\nFirst alpha sentence.\n\n'
            + '2\n00:00:02,800 --> 00:00:05,600\nSecond beta sentence.\n\n'
        )
    });
    await page.locator('#textLength').fill('1');
    await page.waitForFunction(() => document.querySelectorAll('#subtitles .subtitle').length === 2);
    await page.locator('#video').evaluate(async video => {
        video.pause();
        video.currentTime = 0.6;
        await new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
        window.mainSeeks = 0;
        video.addEventListener('seeking', () => window.mainSeeks++);
    });

    // Switch off the shared stub so this suite records real Opus via captureStream.
    await page.evaluate(() => { window.__useStubAudio = false; });

    async function selectInCue(cueText, word) {
        await page.evaluate(([cueText, word]) => {
            const row = Array.from(document.querySelectorAll('#subtitles .subtitle')).find(el => el.textContent.includes(cueText));
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
                const idx = node.textContent.indexOf(word);
                if (idx !== -1) {
                    const range = document.createRange();
                    range.setStart(node, idx);
                    range.setEnd(node, idx + word.length);
                    getSelection().removeAllRanges();
                    getSelection().addRange(range);
                    document.dispatchEvent(new Event('selectionchange'));
                    return;
                }
            }
            throw new Error('target word not found: ' + word);
        }, [cueText, word]);
        await page.locator('#aiSelectionAddEudic').waitFor({ state: 'visible' });
        await page.locator('#aiSelectionAddEudic').click({ force: true });
        await page.locator('#eudicContextOverlay').waitFor({ state: 'visible' });
    }

    const resetBook = () => page.evaluate(() => {
        Object.assign(window.testBook, { word: null, note: null, requests: [], ignoreWord: false });
    });
    const book = () => page.evaluate(() => ({
        word: testBook.word, note: testBook.note, requests: testBook.requests.slice(),
        seeks: window.mainSeeks, mainTime: document.querySelector('#video').currentTime,
        mainPaused: document.querySelector('#video').paused
    }));
    const waitAudioReady = () => page.waitForFunction(() =>
        document.querySelector('[data-audio="status"]').textContent.includes('音频已就绪')
        && document.querySelector('[data-audio="status"]').getAttribute('data-state') === 'ready',
    { timeout: 20000 });

    // A. Default checked + live recording + preview playback + non-intrusive seek + Note delivery.
    await resetBook();
    await selectInCue('First alpha', 'alpha');
    assert.equal(await page.locator('#eudicAudio').isVisible(), true);
    assert.equal(await page.locator('[data-audio="include"]').isChecked(), true, 'audio must be checked by default');
    await page.waitForFunction(() => document.querySelector('[data-frame="include"]').checked);
    await waitAudioReady();
    const isNarrowViewport = await page.evaluate(() => window.innerWidth < 640);
    if (isNarrowViewport) {
        assert.equal(await page.locator('[data-audio="wave"]').isVisible(), false,
            'waveform stays hidden on narrow/mobile viewports to avoid wrapping');
    } else {
        await page.waitForFunction(() => {
            const wave = document.querySelector('[data-audio="wave"]');
            return wave && !wave.hidden && wave.querySelector('canvas').clientWidth > 50;
        });
        const readyGeom = await page.evaluate(() => ({
            waveLeft: document.querySelector('[data-audio="wave"]').getBoundingClientRect().left,
            statusWidth: document.querySelector('[data-audio="status"]').getBoundingClientRect().width
        }));
        assert.equal(Math.round(readyGeom.statusWidth), 168, 'status column must stay fixed-width while waveform is shown');

        await page.locator('[data-audio="play"]').click();
        await page.waitForFunction(() => document.querySelector('[data-audio="play"]').textContent === '停止');
        const waveLefts = [readyGeom.waveLeft];
        let sawProgressColor = false;
        for (let i = 0; i < 8; i++) {
            await page.waitForTimeout(110);
            const sample = await page.evaluate(() => {
                const wave = document.querySelector('[data-audio="wave"]');
                const status = document.querySelector('[data-audio="status"]');
                const canvas = wave.querySelector('canvas');
                const ctx = canvas.getContext('2d');
                const probe = ctx.getImageData(0, 0, Math.floor(canvas.width * 0.3), canvas.height).data;
                let blue = 0;
                for (let p = 0; p < probe.length; p += 4) {
                    if (probe[p] < 120 && probe[p + 2] > 150 && probe[p + 3] > 150) blue++;
                }
                return { left: wave.getBoundingClientRect().left, statusWidth: status.getBoundingClientRect().width, blue };
            });
            waveLefts.push(sample.left);
            if (sample.blue > 20) sawProgressColor = true;
            assert.ok(Math.abs(sample.statusWidth - 168) < 1, 'status width must not change during playback, got ' + sample.statusWidth);
        }
        assert.ok(Math.max(...waveLefts) - Math.min(...waveLefts) < 0.01,
            'waveform left edge must never jump during playback, positions: ' + waveLefts.join(', '));
        assert.ok(sawProgressColor, 'canvas must show played blue bars advancing during playback');

        await page.locator('[data-audio="play"]').click();
        assert.equal(await page.locator('[data-audio="play"]').textContent(), '试听');
        assert.equal(await page.locator('[data-audio="status"]').getAttribute('data-state'), 'ready');
        const afterStopLeft = await page.evaluate(() => document.querySelector('[data-audio="wave"]').getBoundingClientRect().left);
        assert.ok(Math.abs(afterStopLeft - readyGeom.waveLeft) < 0.01, 'waveform left edge after stop must match ready state');
    }
    await page.locator('#eudicContextEntryWord').fill('alpha');
    const before = (await book()).mainTime;
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden', timeout: 20000 });
    const stateA = await book();
    assert.equal(stateA.word, 'alpha');
    assert.deepEqual(stateA.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    assert.equal(stateA.seeks, 0, 'audio capture must never seek main player');
    assert.equal(stateA.mainPaused, true, 'main player must stay paused');
    assert.ok(Math.abs(stateA.mainTime - before) < 0.2, 'main player time must stay put');
    assert.match(stateA.note, /\*\*alpha\*\*/);
    assert.match(stateA.note, /<p><audio controls src="data:audio\/webm;base64,[A-Za-z0-9+/=]+"><\/audio><\/p>$/);

    const decoded = await page.evaluate(async note => {
        const m = note.match(/data:audio\/webm;base64,([A-Za-z0-9+/=]+)/);
        const bytes = Uint8Array.from(atob(m[1]), c => c.charCodeAt(0)).buffer;
        const byteLength = bytes.byteLength;
        const ctx = new OfflineAudioContext(1, 48000 * 5, 48000);
        const decoded = await ctx.decodeAudioData(bytes);
        const data = decoded.getChannelData(0);
        let sumSq = 0, maxAbs = 0, crossings = 0;
        for (let i = 0; i < data.length; i++) {
            sumSq += data[i] * data[i];
            if (Math.abs(data[i]) > maxAbs) maxAbs = Math.abs(data[i]);
            if (i > 0 && (data[i - 1] >= 0) !== (data[i] >= 0)) crossings++;
        }
        return { byteLength, duration: decoded.duration, rms: Math.sqrt(sumSq / data.length), maxAbs, crossings };
    }, stateA.note);
    assert.ok(decoded.byteLength > 5000, 'recorded webm bytes: ' + decoded.byteLength);
    assert.ok(decoded.duration > 1.6 && decoded.duration < 3.2, 'decoded clip duration around 2.4s: ' + decoded.duration);
    assert.ok(decoded.rms > 0.01 && decoded.maxAbs > 0.05, 'audio is not silent: ' + JSON.stringify(decoded));
    console.log('  audio A: live recording + playback preview + tag verified, bytes=' + decoded.byteLength + ' duration=' + decoded.duration.toFixed(2) + 's');

    // B. Scheme A: submit before recording finishes -> uncheck during wait degrades immediately without audio.
    await resetBook();
    await selectInCue('Second beta', 'beta');
    await page.locator('#eudicContextEntryWord').fill('beta');
    await page.waitForTimeout(150);
    await page.locator('#eudicContextSubmit').click();
    await page.waitForTimeout(350);
    const midB = await book();
    assert.equal(await page.locator('#eudicContextOverlay').isVisible(), true, 'dialog stays open while waiting for audio');
    assert.ok(!midB.requests.includes('POST note'), 'note must not be written before audio resolves: ' + JSON.stringify(midB.requests));
    assert.equal(await page.locator('[data-audio="include"]').isEnabled(), true, 'audio checkbox stays interactive while waiting');
    await page.locator('[data-audio="include"]').uncheck();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden', timeout: 10000 });
    const stateB = await book();
    assert.deepEqual(stateB.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    assert.doesNotMatch(stateB.note, /<audio/i, 'unchecking during scheme-A wait degrades to audio-free note');
    console.log('  audio B: scheme-A uncheck mid-wait degraded cleanly without audio');

    // C. Scheme A: submit before recording finishes -> auto-resume after recording without second click.
    await resetBook();
    await selectInCue('Second beta', 'beta');
    await page.locator('#eudicContextEntryWord').fill('beta');
    await page.waitForTimeout(120);
    await page.locator('#eudicContextSubmit').click();
    await page.waitForTimeout(400);
    assert.ok(!(await book()).requests.includes('POST note'), 'audio still recording, note write waits');
    assert.match(await page.locator('#eudicContextSubmit').innerText(), /音频|添加中/);
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden', timeout: 20000 });
    const stateC = await book();
    assert.deepEqual(stateC.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    assert.match(stateC.note, /<p><audio controls src="data:audio\/webm;/);
    console.log('  audio C: scheme-A auto-resumed and submitted with audio without extra click');

    // D. Auto-retry twice then manual retry recovery + "remove frame" button never auto-submits.
    await page.evaluate(() => {
        window.__failAudioTimes = 0;
        window.__recordCalls = 0;
        window.SvpEudicAudio.recordClip = function (...args) {
            window.__recordCalls++;
            if (window.__failAudioTimes > 0) {
                window.__failAudioTimes--;
                return Promise.reject(new Error('injected audio failure'));
            }
            return window.__realRecordClip(...args);
        };
    });
    await resetBook();
    await selectInCue('First alpha', 'alpha');
    await page.evaluate(() => { window.__failAudioTimes = 2; window.__recordCalls = 0; });
    // Trigger fresh recording via uncheck/check to run deterministic failure count.
    await page.locator('[data-audio="include"]').uncheck();
    await page.locator('[data-audio="include"]').check();
    await waitAudioReady();
    assert.ok(await page.evaluate(() => window.__recordCalls) >= 3, 'recordClip auto-retried up to attempt 3');
    await page.locator('#eudicContextCancel').click();

    await resetBook();
    await selectInCue('First alpha', 'alpha');
    await page.evaluate(() => { window.__failAudioTimes = 10; window.__recordCalls = 0; });
    await page.locator('[data-audio="include"]').uncheck();
    await page.locator('[data-audio="include"]').check();
    await page.waitForFunction(() =>
        document.querySelector('[data-audio="status"]').textContent.includes('音频准备失败')
        && !document.querySelector('[data-audio="retry"]').hidden, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.__recordCalls), 3, 'exactly 3 attempts (1 initial + 2 retries) before manual retry');

    // Exhausted -> clicking main submit explains retry/uncheck and sends nothing.
    await page.locator('#eudicContextEntryWord').fill('alpha');
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextError').waitFor({ state: 'visible' });
    assert.match(await page.locator('#eudicContextError').innerText(), /重试音频.*取消勾选/);
    assert.equal(await page.locator('#eudicContextOverlay').isVisible(), true);
    assert.ok(!(await book()).requests.includes('POST note'));

    // Unchecking "附上画面" never auto-submits; combined with recovered audio it produces an audio-only note.
    await page.locator('[data-frame="include"]').uncheck();
    assert.equal(await page.locator('[data-frame="include"]').isChecked(), false);
    assert.equal(await page.locator('#eudicContextOverlay').isVisible(), true, 'unchecking picture must not submit or close');
    assert.ok(!(await book()).requests.includes('POST note'));

    // Recover via retry button -> submit audio-only note (no image, with audio).
    await page.evaluate(() => { window.__failAudioTimes = 0; });
    await page.locator('[data-audio="retry"]').click();
    await waitAudioReady();
    await page.evaluate(() => { window.testBook.requests = []; });
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden', timeout: 15000 });
    const stateD = await book();
    assert.match(stateD.note, /<audio controls/);
    assert.doesNotMatch(stateD.note, /<img\b/, 'removed picture stays excluded');
    assert.deepEqual(stateD.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    console.log('  audio D: 2x auto retry + manual retry recovery + remove-frame semantics verified');

    // E. Read-back missing audio triggers ensureWritten rewrite and self-heals.
    await resetBook();
    await page.evaluate(() => {
        window.SvpEudicAudio.recordClip = (...args) => window.__realRecordClip(...args);
        const innerFetch = window.fetch;
        window.__restoreFetch = () => { window.fetch = innerFetch; };
        let dropped = 0;
        window.fetch = async (url, options) => {
            const res = await innerFetch(url, options);
            if (String(url).split('?')[0].endsWith('/note') && (!options || options.method === 'GET') && testBook.note && testBook.note.includes('<audio') && dropped < 1) {
                dropped++;
                window.__droppedOnce = dropped;
                const stripped = testBook.note.replace(/<p><audio[\s\S]*?<\/audio><\/p>/g, '');
                return Response.json({ data: { note: '<!--meta files {"image_list":[]} -->' + stripped } });
            }
            return res;
        };
    });
    await selectInCue('First alpha', 'alpha');
    await waitAudioReady();
    await page.locator('#eudicContextEntryWord').fill('alpha');
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden', timeout: 20000 });
    await page.evaluate(() => window.__restoreFetch && window.__restoreFetch());
    const stateE = await book();
    assert.equal(await page.evaluate(() => window.__droppedOnce), 1, 'read-back dropped audio once');
    assert.deepEqual(stateE.requests, ['GET word', 'POST note', 'GET note', 'POST note', 'GET note', 'POST word', 'GET word']);
    assert.match(stateE.note, /<audio controls/);
    console.log('  audio E: read-back audio loss detected and healed via Note rewrite');

    // E2. "移除画面" button on a failed frame clears picture without auto-submitting.
    await resetBook();
    await page.evaluate(() => {
        window.__toBlobOriginal = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
            HTMLCanvasElement.prototype.toBlob = window.__toBlobOriginal;
            callback(null);
        };
    });
    await selectInCue('First alpha', 'alpha');
    await page.locator('[data-frame="remove"]').waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('[data-frame="remove"]').click();
    assert.equal(await page.locator('[data-frame="include"]').isChecked(), false);
    assert.equal(await page.locator('#eudicContextOverlay').isVisible(), true, 'remove-frame button must not auto-submit');
    assert.ok(!(await book()).requests.includes('POST note'));
    await page.locator('#eudicContextCancel').click();

    // F. Trackless video source -> retries report track error, uncheck + submit succeeds.
    // Use file input to guarantee a blob: source for the plain trackless fixture.
    await page.locator('#videoFile').setInputFiles(moviePlain);
    await page.waitForFunction(() => {
        const v = document.querySelector('#video');
        return v.readyState >= 2 && (v.currentSrc || '').startsWith('blob:');
    });
    await page.locator('#videoFile').setInputFiles({
        name: 'trackless.srt', mimeType: 'text/plain',
        buffer: Buffer.from('1\n00:00:00,200 --> 00:00:02,600\nTrackless gamma line.\n\n')
    });
    await page.waitForFunction(() => document.querySelectorAll('#subtitles .subtitle').length === 1);
    await resetBook();
    await selectInCue('Trackless gamma', 'gamma');
    await page.waitForFunction(() => {
        const t = document.querySelector('[data-audio="status"]').textContent;
        return t.includes('未检测到视频音轨') && t.includes('音频准备失败') && !document.querySelector('[data-audio="retry"]').hidden;
    }, { timeout: 20000 });
    await page.locator('[data-audio="include"]').uncheck();
    await page.locator('#eudicContextEntryWord').fill('gamma');
    await page.locator('#eudicContextSubmit').click();
    await page.locator('#eudicContextOverlay').waitFor({ state: 'hidden', timeout: 10000 });
    const stateF = await book();
    assert.doesNotMatch(stateF.note, /<audio/i);
    assert.deepEqual(stateF.requests, ['GET word', 'POST note', 'GET note', 'POST word', 'GET word']);
    console.log('  audio F: trackless video cleanly reported and degraded via uncheck');

    // Restore stub behavior so any later steps in check() run fast and isolated.
    await page.evaluate(() => {
        if (window.__realRecordClip) window.SvpEudicAudio.recordClip = window.__realRecordClip;
        window.__useStubAudio = true;
    });
}

module.exports = { checkAudio };
