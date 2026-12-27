const test = require('node:test');
const assert = require('node:assert/strict');

const SvpEudicAudio = require('../js/eudic_audio.js');

function createMockVideo(options = {}) {
    const listeners = {};
    const video = {
        muted: false,
        playsInline: false,
        preload: '',
        crossOrigin: '',
        defaultPlaybackRate: 1,
        _playbackRate: 1,
        _currentTime: 0,
        duration: options.duration ?? 10,
        readyState: 2,
        seeking: false,
        paused: true,
        ended: false,
        error: null,
        src: '',
        tracksStopped: 0,
        cleanedSrc: false,
        timers: new Set(),
        set playbackRate(value) {
            this._playbackRate = value;
            (listeners.ratechange || []).slice().forEach(fn => fn({ type: 'ratechange' }));
        },
        get playbackRate() { return this._playbackRate; },
        set currentTime(value) {
            this._currentTime = value;
            this.seeking = true;
            const t = setTimeout(() => { this.seeking = false; }, 5);
            this.timers.add(t);
        },
        get currentTime() { return this._currentTime; },
        addEventListener(name, fn) {
            (listeners[name] || (listeners[name] = [])).push(fn);
        },
        removeEventListener(name, fn) {
            listeners[name] = (listeners[name] || []).filter(item => item !== fn);
        },
        load() {},
        removeAttribute(name) {
            if (name === 'src') { this.src = ''; this.cleanedSrc = true; }
        },
        async play() {
            if (options.playFails) throw new Error('play rejected');
            this.paused = false;
            this.ended = false;
            let last = Date.now();
            const id = setInterval(() => {
                const now = Date.now();
                this._currentTime += ((now - last) / 1000) * this._playbackRate;
                last = now;
                if (this._currentTime >= this.duration) {
                    this._currentTime = this.duration;
                    this.ended = true;
                    this.paused = true;
                    clearInterval(id);
                    this.timers.delete(id);
                }
            }, 10);
            this.timers.add(id);
        },
        pause() {
            this.paused = true;
            for (const id of this.timers) clearInterval(id);
            this.timers.clear();
        },
        captureStream() {
            const self = this;
            const track = { stop() { self.tracksStopped += 1; } };
            return {
                getAudioTracks() { return options.hasAudioTrack === false ? [] : [track]; },
                getTracks() { return options.hasAudioTrack === false ? [] : [track]; }
            };
        }
    };
    return video;
}

class MockMediaRecorder {
    constructor(stream, options = {}) {
        this.stream = stream;
        this.mimeType = options.mimeType || 'audio/webm';
        this.options = options;
        this.state = 'inactive';
        this.listeners = {};
        MockMediaRecorder.instances.push(this);
    }
    static isTypeSupported(type) { return type.startsWith('audio/webm'); }
    addEventListener(name, fn) {
        (this.listeners[name] || (this.listeners[name] = [])).push(fn);
    }
    start() {
        this.state = 'recording';
    }
    stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        setTimeout(() => {
            (this.listeners.dataavailable || []).forEach(fn => fn({ data: new Blob([Buffer.alloc(1024)], { type: this.mimeType }) }));
            (this.listeners.stop || []).forEach(fn => fn());
        }, 5);
    }
}
MockMediaRecorder.instances = [];

test('normalizeAudioDataUrl normalizes MIME header and strips base64 whitespace', async () => {
    const normalized = SvpEudicAudio.normalizeAudioDataUrl('  data:audio/webm;codecs=opus;base64,GkXfo\nIC=  ');
    assert.equal(normalized, 'data:audio/webm;base64,GkXfoIC=');
    const mp4Url = SvpEudicAudio.normalizeAudioDataUrl('data:audio/mp4;codecs=mp4a.40.2;base64,AAAA');
    assert.equal(mp4Url, 'data:audio/mp4;base64,AAAA');
    assert.equal(await SvpEudicAudio.blobToDataUrl(new Blob([Buffer.from('AAAA', 'base64')], { type: 'audio/mp4;codecs=opus' })), mp4Url);
    for (const bad of ['', null, 'https://x/a.mp3', 'data:audio/webm;base64,!!', 'data:audio/webm;base64,abc']) {
        assert.equal(SvpEudicAudio.normalizeAudioDataUrl(bad), null, String(bad));
    }
});

test('buildAudioTag wraps normalized data URL in a closed paragraph audio tag', () => {
    assert.equal(
        SvpEudicAudio.buildAudioTag('data:audio/webm;codecs=opus;base64,GkXfoA=='),
        '<p><audio controls src="data:audio/webm;base64,GkXfoA=="></audio></p>'
    );
});

test('blobToDataUrl encodes blob bytes and pickMimeType prefers opus webm', async () => {
    const dataUrl = await SvpEudicAudio.blobToDataUrl(new Blob(['hello'], { type: 'audio/webm;codecs=opus' }));
    assert.equal(dataUrl, 'data:audio/webm;base64,aGVsbG8=');
    assert.equal(SvpEudicAudio.pickMimeType(MockMediaRecorder), 'audio/webm;codecs=opus');
    assert.equal(SvpEudicAudio.pickMimeType(class { static isTypeSupported() { return false; } }), '');
    assert.throws(() => SvpEudicAudio.pickMimeType(null), /MediaRecorder/);
});

test('recordClip records muted at playbackRate 1 between requested bounds and cleans up', async () => {
    const video = createMockVideo({ duration: 20 });
    const progress = [];
    video.playbackRate = 2; // 模拟外部残留倍速，创建后必须被强制重置为 1
    const result = await SvpEudicAudio.recordClip('https://media.test/a.mp4', 1, 2.2, {
        videoFactory: () => video,
        mediaRecorderClass: MockMediaRecorder,
        onProgress: info => progress.push(info.remaining)
    });
    assert.equal(result.blob.size, 1024);
    assert.ok(Math.abs(result.duration - 1.2) < 0.01);
    assert.equal(video.muted, true);
    assert.equal(video.crossOrigin, 'anonymous');
    assert.equal(video._playbackRate, 1);
    assert.equal(video.paused, true);
    assert.ok(video.cleanedSrc);
    assert.ok(video.tracksStopped >= 1);
    assert.ok(progress.length > 0 && progress.at(-1) <= progress[0]);
    video.pause();
});

test('recordClip resists external playbackRate changes during recording', async () => {
    const video = createMockVideo({ duration: 20 });
    setTimeout(() => { video.playbackRate = 2; }, 80);
    const start = Date.now();
    await SvpEudicAudio.recordClip('blob:video', 0.5, 1.7, {
        videoFactory: () => video,
        mediaRecorderClass: MockMediaRecorder
    });
    const elapsed = Date.now() - start;
    assert.ok(elapsed > 1000, 'expected ~1.2s wall time despite 2x attempt, got ' + elapsed);
    assert.equal(video._playbackRate, 1);
    video.pause();
});

test('recordClip aborts immediately on signal abort and releases tracks', async () => {
    const video = createMockVideo({ duration: 20 });
    const controller = new AbortController();
    const start = Date.now();
    const pending = SvpEudicAudio.recordClip('blob:video', 1, 8, {
        signal: controller.signal,
        videoFactory: () => video,
        mediaRecorderClass: MockMediaRecorder
    });
    setTimeout(() => controller.abort(), 150);
    await assert.rejects(pending, error => error.name === 'AbortError');
    assert.ok(Date.now() - start < 900, 'abort should be prompt');
    assert.ok(video.cleanedSrc);
    assert.equal(video.paused, true);
    video.pause();
});

test('recordClip rejects missing audio tracks and invalid intervals without leaking timers', async () => {
    const silent = createMockVideo({ duration: 20, hasAudioTrack: false });
    await assert.rejects(
        SvpEudicAudio.recordClip('blob:video', 1, 2, {
            videoFactory: () => silent,
            mediaRecorderClass: MockMediaRecorder
        }),
        /未检测到视频音轨/
    );
    silent.pause();
    await assert.rejects(
        SvpEudicAudio.recordClip('blob:video', 2, 2.05, { mediaRecorderClass: MockMediaRecorder }),
        /音频区间无效/
    );
});

// Minimal DOM stand-in for createAudioPicker state machine tests.
class FakeNode {
    constructor() {
        this.hidden = false;
        this.disabled = false;
        this.checked = false;
        this.textContent = '';
        this.attributes = {};
        this.listeners = {};
    }
    addEventListener(name, fn) { (this.listeners[name] || (this.listeners[name] = [])).push(fn); }
    removeEventListener(name, fn) { this.listeners[name] = (this.listeners[name] || []).filter(item => item !== fn); }
    dispatch(name) { (this.listeners[name] || []).slice().forEach(fn => fn({ type: name, target: this })); }
    getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    removeAttribute(name) { delete this.attributes[name]; }
    click() { if (!this.disabled) { if (this.type === 'checkbox') this.checked = !this.checked; this.dispatch('click'); if (this.type === 'checkbox') this.dispatch('change'); } }
}

function createPickerBox() {
    const drawCalls = [];
    const ctx = {
        fillStyle: '',
        setTransform() {},
        clearRect() { drawCalls.push({ clear: true }); },
        beginPath() {},
        roundRect(x, y, w, h) { this._last = { x, y, w, h }; },
        rect(x, y, w, h) { this._last = { x, y, w, h }; },
        fill() { drawCalls.push({ color: this.fillStyle, bar: this._last }); }
    };
    const canvas = Object.assign(new FakeNode(), {
        clientWidth: 500,
        clientHeight: 28,
        width: 0,
        height: 0,
        getContext: () => ctx
    });
    const wave = Object.assign(new FakeNode(), { hidden: true, querySelector: sel => (sel === 'canvas' ? canvas : null) });
    const nodes = {
        '[data-audio="include"]': Object.assign(new FakeNode(), { type: 'checkbox', checked: true }),
        '[data-audio="play"]': new FakeNode(),
        '[data-audio="retry"]': new FakeNode(),
        '[data-audio="status"]': new FakeNode(),
        '[data-audio="wave"]': wave
    };
    const box = Object.assign(new FakeNode(), { querySelector: sel => nodes[sel] || null });
    return { box, nodes, drawCalls };
}

function deferred() {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('createAudioPicker pre-records on open, supports playback state and reuses cached audio', async (t) => {
    const originalRecord = SvpEudicAudio.recordClip;
    t.after(() => { SvpEudicAudio.recordClip = originalRecord; });
    let calls = 0;
    SvpEudicAudio.recordClip = async (src, start, end) => {
        calls += 1;
        return { blob: new Blob(['fake-webm-bytes-000000000000000000000000000000000000000'], { type: 'audio/webm' }), duration: end - start };
    };
    const { box, nodes } = createPickerBox();
    const picker = SvpEudicAudio.createAudioPicker(box);
    picker.open('blob:video', { start: 1, end: 4 });
    assert.equal(picker.includesAudio(), true);
    assert.equal(box.hidden, false);
    assert.equal(nodes['[data-audio="include"]'].checked, true);
    const cachedUrl = await picker.audioForSubmit();
    assert.match(cachedUrl, /^data:audio\/webm;base64,/);
    await sleep(20);
    assert.equal(calls, 1);
    assert.equal(nodes['[data-audio="play"]'].disabled, false);
    assert.match(nodes['[data-audio="status"]'].textContent, /音频已就绪/);
    assert.equal(nodes['[data-audio="retry"]'].hidden, true);

    // Uncheck and re-check with cache: no re-recording.
    const include = nodes['[data-audio="include"]'];
    include.click();
    assert.equal(picker.includesAudio(), false);
    assert.equal(await picker.audioForSubmit(), null);
    include.click();
    assert.equal(await picker.audioForSubmit(), cachedUrl);
    assert.equal(calls, 1);
    picker.close();
    assert.equal(box.hidden, true);
});

test('createAudioPicker scheme A: audioForSubmit resolves null immediately when user unchecks during wait', async (t) => {
    const originalRecord = SvpEudicAudio.recordClip;
    t.after(() => { SvpEudicAudio.recordClip = originalRecord; });
    let aborted = false;
    SvpEudicAudio.recordClip = (src, start, end, options) => new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => {
            aborted = true;
            const err = new Error('aborted'); err.name = 'AbortError'; reject(err);
        }, { once: true });
    });
    const { box, nodes } = createPickerBox();
    const picker = SvpEudicAudio.createAudioPicker(box);
    picker.open('blob:video', { start: 0, end: 10 });
    picker.setPreparing(true);
    assert.equal(nodes['[data-audio="include"]'].disabled, false);
    assert.equal(nodes['[data-audio="retry"]'].disabled, true);
    const waiting = picker.audioForSubmit();
    let settled = false;
    waiting.then(() => { settled = true; });
    await sleep(30);
    assert.equal(settled, false, 'must still be waiting before uncheck');
    nodes['[data-audio="include"]'].click();
    assert.equal(await waiting, null);
    assert.equal(aborted, true);
    picker.close();
});

test('createAudioPicker auto-retries twice then succeeds and recovers manual retry after 3 failures', async (t) => {
    const originalRecord = SvpEudicAudio.recordClip;
    t.after(() => { SvpEudicAudio.recordClip = originalRecord; });
    let mode = 'flaky', attempts = 0;
    SvpEudicAudio.recordClip = async () => {
        attempts += 1;
        if (mode === 'flaky' && attempts < 3) throw new Error('transient decode hiccup');
        if (mode === 'always-fail') throw new Error('codec unavailable');
        return { blob: new Blob([Buffer.alloc(2048)], { type: 'audio/webm' }), duration: 2.5 };
    };
    const { box, nodes } = createPickerBox();
    const picker = SvpEudicAudio.createAudioPicker(box);
    picker.open('blob:video', { start: 1, end: 3.5 });
    const url = await picker.audioForSubmit();
    assert.ok(url.startsWith('data:audio/webm;base64,'));
    assert.equal(attempts, 3, 'should succeed on third attempt');

    // Now force persistent failure via a new picker open.
    attempts = 0; mode = 'always-fail';
    picker.open('blob:video', { start: 1, end: 3.5 });
    await assert.rejects(picker.audioForSubmit(), /音频录制失败：codec unavailable/);
    assert.equal(attempts, 3);
    assert.equal(nodes['[data-audio="retry"]'].hidden, false);

    // Manual retry succeeds.
    mode = 'ok';
    nodes['[data-audio="retry"]'].click();
    const recovered = await picker.audioForSubmit();
    assert.ok(recovered.startsWith('data:audio/webm;base64,'));

    // After another failure, unchecking downgrades cleanly to null.
    attempts = 0; mode = 'always-fail';
    picker.open('blob:video', { start: 1, end: 3.5 });
    await assert.rejects(picker.audioForSubmit());
    nodes['[data-audio="include"]'].click();
    assert.equal(await picker.audioForSubmit(), null);
    picker.close();
});

test('waveform visibility contract follows ready and include states without layout re-creation', async (t) => {
    const originalRecord = SvpEudicAudio.recordClip;
    t.after(() => { SvpEudicAudio.recordClip = originalRecord; });
    SvpEudicAudio.recordClip = async (src, start, end) => ({
        blob: new Blob(['waveform-visibility-blob-bytes-012345678901234567890123456789'], { type: 'audio/webm' }),
        duration: end - start
    });
    const { box, nodes, drawCalls } = createPickerBox();
    const picker = SvpEudicAudio.createAudioPicker(box);
    picker.open('blob:video', { start: 1, end: 5 });
    assert.equal(nodes['[data-audio="wave"]'].hidden, true);
    assert.equal(box.getAttribute('data-wave-visible'), 'false');

    await picker.audioForSubmit();
    await sleep(30);
    assert.equal(nodes['[data-audio="wave"]'].hidden, false);
    assert.equal(box.getAttribute('data-wave-visible'), 'true');
    assert.ok(drawCalls.some(call => call.bar && call.bar.w === 2.5), 'expected scheme B 2.5px bars drawn');

    const include = nodes['[data-audio="include"]'];
    include.click();
    assert.equal(nodes['[data-audio="wave"]'].hidden, true);
    assert.equal(box.getAttribute('data-wave-visible'), 'false');
    include.click();
    assert.equal(nodes['[data-audio="wave"]'].hidden, false);
    assert.equal(box.getAttribute('data-wave-visible'), 'true');

    picker.close();
    assert.equal(nodes['[data-audio="wave"]'].hidden, true);
    assert.equal(box.getAttribute('data-wave-visible'), 'false');
});

test('waveform progress tracks playback using interval duration even when WebM duration is Infinity and resets on stop', async (t) => {
    const originalRecord = SvpEudicAudio.recordClip;
    const originalAudio = globalThis.Audio;
    t.after(() => {
        SvpEudicAudio.recordClip = originalRecord;
        if (originalAudio === undefined) delete globalThis.Audio;
        else globalThis.Audio = originalAudio;
    });
    SvpEudicAudio.recordClip = async (src, start, end) => ({
        blob: new Blob(['playback-waveform-blob-bytes-012345678901234567890123456789'], { type: 'audio/webm' }),
        duration: end - start
    });
    const players = [];
    class FakeAudioPlayer {
        constructor(url) {
            this.src = url;
            this.paused = true;
            this.ended = false;
            this.currentTime = 0;
            this.duration = Infinity; // MediaRecorder WebM often exposes Infinity in Chrome
            this.listeners = {};
            players.push(this);
        }
        addEventListener(name, fn) { (this.listeners[name] || (this.listeners[name] = [])).push(fn); }
        removeEventListener(name, fn) { this.listeners[name] = (this.listeners[name] || []).filter(fn2 => fn2 !== fn); }
        play() { this.paused = false; this.ended = false; return Promise.resolve(); }
        pause() { this.paused = true; (this.listeners.pause || []).forEach(fn => fn()); }
        removeAttribute(name) { if (name === 'src') this.src = ''; }
        load() {}
    }
    globalThis.Audio = FakeAudioPlayer;

    const { box, nodes, drawCalls } = createPickerBox();
    const picker = SvpEudicAudio.createAudioPicker(box);
    picker.open('blob:video', { start: 1, end: 5 });
    await picker.audioForSubmit();
    await sleep(30);

    nodes['[data-audio="play"]'].click();
    assert.equal(players.length, 1);
    assert.equal(nodes['[data-audio="play"]'].textContent, '停止');
    assert.equal(nodes['[data-audio="status"]'].getAttribute('data-state'), 'playing');
    assert.ok(!nodes['[data-audio="status"]'].textContent.includes('Infinity'), 'must use interval duration, not Infinity');

    function lastFrameBars() {
        const bars = [];
        for (const item of drawCalls) {
            if (item.clear) bars.length = 0;
            else if (item.bar) bars.push(item);
        }
        return bars;
    }

    players[0].currentTime = 0.2;
    await sleep(90);
    const earlyPlayed = lastFrameBars().filter(b => b.color === '#4b7ec4').length;

    players[0].currentTime = 2.1;
    await sleep(90);
    const lateBars = lastFrameBars();
    const latePlayed = lateBars.filter(b => b.color === '#4b7ec4').length;
    assert.ok(earlyPlayed > 0 && latePlayed > earlyPlayed, 'played bars should advance: ' + earlyPlayed + ' -> ' + latePlayed);
    assert.ok(lateBars.every(b => Math.abs(b.bar.x % 5) < 1e-9), 'bars stay anchored to fixed 5px pitch from x=0');

    nodes['[data-audio="play"]'].click();
    assert.equal(nodes['[data-audio="play"]'].textContent, '试听');
    assert.equal(nodes['[data-audio="status"]'].getAttribute('data-state'), 'ready');
    assert.match(nodes['[data-audio="status"]'].textContent, /音频已就绪（4.0 秒）/);
    assert.equal(lastFrameBars().filter(b => b.color === '#4b7ec4').length, 0);

    picker.close();
});

test('normalizeWaveEnvelope stretches quiet noisy peaks to full height and keeps floor low', () => {
    // 模拟原声偏小（峰值仅 0.12）且带持续底噪（0.05）的情况
    const quiet = [];
    for (let i = 0; i < 200; i++) {
        quiet.push(i % 20 < 8 ? 0.05 + (i % 5) * 0.001 : 0.04 + (i % 9) * 0.009); // peaks up to ~0.11, floor ~0.05
    }
    quiet[95] = 0.12; // 最大峰值
    const normalized = SvpEudicAudio.normalizeWaveEnvelope(quiet);
    assert.equal(normalized.length, quiet.length);
    assert.ok(normalized.every(v => Number.isFinite(v) && v >= 0 && v <= 1));
    const maxVal = Math.max(...normalized);
    const minVal = Math.min(...normalized);
    assert.ok(Math.abs(maxVal - 1) < 1e-9, 'peak must normalize to exactly 1, got ' + maxVal);
    assert.ok(minVal <= 0.16, 'noise floor must be pressed low, got ' + minVal);
    assert.ok(maxVal / minVal >= 6, 'contrast must expand strongly, ratio=' + (maxVal / minVal));

    // 极端输入不产生 NaN
    assert.deepEqual(SvpEudicAudio.normalizeWaveEnvelope([0, 0, 0]), [0.12, 0.12, 0.12]);
    assert.deepEqual(SvpEudicAudio.normalizeWaveEnvelope([]), []);
});

test('picker draws quiet noisy audio with tallest bar filling full 24px height', async (t) => {
    const originalRecord = SvpEudicAudio.recordClip;
    t.after(() => { SvpEudicAudio.recordClip = originalRecord; });
    // 用可解码的真实短音频字节交给 picker：在 Node 无 AudioContext 时走 fallbackWavePeaks，同样经过归一化
    SvpEudicAudio.recordClip = async (src, start, end) => ({
        blob: new Blob([new Uint8Array(512).map((_, i) => (i * 37 + 11) & 0xff)], { type: 'audio/webm' }),
        duration: end - start
    });
    const { box, drawCalls } = createPickerBox();
    const picker = SvpEudicAudio.createAudioPicker(box);
    picker.open('blob:video', { start: 1, end: 4 });
    await picker.audioForSubmit();
    await sleep(40);
    // 取最后一帧完整绘制记录
    const bars = [];
    for (const item of drawCalls) {
        if (item.clear) bars.length = 0;
        else if (item.bar) bars.push(item.bar.h);
    }
    assert.ok(bars.length > 20, 'expected many bars drawn');
    assert.ok(Math.max(...bars) === 24, 'tallest bar must fill maxH = 24px, got ' + Math.max(...bars));
    assert.ok(Math.min(...bars) <= 4, 'low bars must be pressed near bottom, got min=' + Math.min(...bars));
    picker.close();
});
