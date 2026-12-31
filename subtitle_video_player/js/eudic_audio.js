(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.SvpEudicAudio = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    var AUDIO_DATA_URL_PATTERN = /^data:(audio\/[a-z0-9.+-]+)(?:;[a-z0-9=._-]+)*;base64,([A-Za-z0-9+/=\s]+)$/i;
    var MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm'];
    var MIN_AUDIO_BLOB_BYTES = 256;
    var MAX_ATTEMPTS = 3;
    var VIDEO_TIMEOUT_MS = 15000;

    function createAbortError(message) {
        if (typeof DOMException === 'function') {
            return new DOMException(message || '音频录制已取消', 'AbortError');
        }
        var error = new Error(message || '音频录制已取消');
        error.name = 'AbortError';
        return error;
    }

    function isAbortError(error) {
        return Boolean(error && error.name === 'AbortError');
    }

    function pickMimeType(recorderClass) {
        var Ctor = recorderClass || (typeof MediaRecorder !== 'undefined' ? MediaRecorder : null);
        if (!Ctor) {
            throw new Error('当前浏览器不支持音频录制（缺少 MediaRecorder）');
        }
        if (typeof Ctor.isTypeSupported === 'function') {
            for (var candidate of MIME_CANDIDATES) {
                if (Ctor.isTypeSupported(candidate)) return candidate;
            }
        }
        return '';
    }

    function bytesToBase64(bytes) {
        var binary = '';
        for (var offset = 0; offset < bytes.length; offset += 8192) {
            binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 8192));
        }
        if (typeof btoa === 'function') return btoa(binary);
        return Buffer.from(bytes).toString('base64');
    }

    function normalizeAudioDataUrl(value) {
        var match = AUDIO_DATA_URL_PATTERN.exec(String(value || '').trim());
        if (!match) return null;
        var base64 = match[2].replace(/\s+/g, '');
        if (!base64 || base64.length < 4 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
            return null;
        }
        return 'data:' + match[1].toLowerCase() + ';base64,' + base64;
    }

    async function blobToDataUrl(blob) {
        if (!blob || typeof blob.arrayBuffer !== 'function') {
            throw new Error('音频数据无效');
        }
        var mimeMatch = /^audio\/[a-z0-9.+-]+/i.exec(String(blob.type || '').trim());
        var baseMime = mimeMatch ? mimeMatch[0].toLowerCase() : 'audio/webm';
        var bytes = new Uint8Array(await blob.arrayBuffer());
        return 'data:' + baseMime + ';base64,' + bytesToBase64(bytes);
    }

    function buildAudioTag(dataUrl) {
        var normalized = normalizeAudioDataUrl(dataUrl);
        if (!normalized) {
            throw new Error('音频数据格式无效');
        }
        return '<p><audio controls src="' + normalized + '"></audio></p>';
    }

    // 隐藏 video 静音播放即可把音轨送入 captureStream，强制 playbackRate=1 避免倍速导致音调与时长失真。
    function recordClip(source, start, end, options) {
        options = options || {};
        var signal = options.signal || null;
        var onProgress = typeof options.onProgress === 'function' ? options.onProgress : function () { };
        var videoFactory = options.videoFactory || function () { return document.createElement('video'); };
        var recorderClass = options.mediaRecorderClass || (typeof MediaRecorder !== 'undefined' ? MediaRecorder : null);

        var from = Number(start);
        var to = Number(end);
        if (!source || !Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to - from < 0.1) {
            return Promise.reject(new Error('当前字幕的音频区间无效或过短'));
        }
        if (signal && signal.aborted) {
            return Promise.reject(createAbortError());
        }

        return new Promise(function (resolve, reject) {
            var video = null, stream = null, recorder = null;
            var timer = null, wallStart = 0, lastPosition = -1, lastProgressWall = 0;
            var settled = false, stopping = false, wallLimitMs = 0;

            function cleanup() {
                if (timer !== null) {
                    clearInterval(timer);
                    timer = null;
                }
                if (video) {
                    video.removeEventListener('ratechange', enforceRate);
                    try { video.pause(); } catch (e) { }
                    video.removeAttribute('src');
                    try { video.load(); } catch (e) { }
                }
                if (stream && typeof stream.getTracks === 'function') {
                    stream.getTracks().forEach(function (track) {
                        try { track.stop(); } catch (e) { }
                    });
                }
            }

            function finish(error, result) {
                if (settled) return;
                settled = true;
                if (signal) signal.removeEventListener('abort', onAbort);
                cleanup();
                if (error) reject(error);
                else resolve(result);
            }

            function onAbort() {
                if (settled) return;
                if (recorder && recorder.state !== 'inactive') {
                    try { recorder.stop(); } catch (e) { }
                }
                finish(createAbortError());
            }

            function enforceRate() {
                if (video && video.playbackRate !== 1) {
                    try { video.playbackRate = 1; } catch (e) { }
                }
            }

            // Bounded event/predicate waiter with timeout and abort support.
            function waitFor(predicate, timeoutMs, timeoutMessage) {
                return new Promise(function (res, rej) {
                    var started = Date.now();
                    var id = setInterval(function () {
                        if (settled || (signal && signal.aborted)) {
                            clearInterval(id);
                            rej(createAbortError());
                            return;
                        }
                        if (video && video.error) {
                            clearInterval(id);
                            rej(new Error('无法读取视频音频，请检查视频来源或重试'));
                            return;
                        }
                        var ok = false;
                        try { ok = Boolean(predicate()); } catch (e) { }
                        if (ok) {
                            clearInterval(id);
                            res();
                            return;
                        }
                        if (Date.now() - started > timeoutMs) {
                            clearInterval(id);
                            rej(new Error(timeoutMessage));
                        }
                    }, 20);
                });
            }

            if (signal) signal.addEventListener('abort', onAbort, { once: true });

            (async function () {
                video = videoFactory();
                video.muted = true;
                video.playsInline = true;
                video.preload = 'auto';
                video.crossOrigin = 'anonymous';
                video.defaultPlaybackRate = 1;
                video.playbackRate = 1;
                video.addEventListener('ratechange', enforceRate);

                video.src = source;
                video.load();
                await waitFor(function () { return video.readyState >= 1; }, VIDEO_TIMEOUT_MS, '读取视频音频信息超时，请重试');
                if (Number.isFinite(video.duration) && video.duration > 0) {
                    to = Math.min(to, video.duration);
                }
                if (!(to > from + 0.02)) {
                    throw new Error('字幕音频区间超出视频范围');
                }

                video.currentTime = from;
                await waitFor(function () {
                    return !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - from) < 0.15;
                }, VIDEO_TIMEOUT_MS, '视频定位音频起点超时，请重试');

                if (signal && signal.aborted) throw createAbortError();

                var capture = video.captureStream || video.mozCaptureStream;
                if (typeof capture !== 'function') {
                    throw new Error('当前浏览器不支持视频音轨抓取');
                }
                stream = capture.call(video);
                await waitFor(function () {
                    return typeof stream.getAudioTracks !== 'function' || stream.getAudioTracks().length > 0;
                }, 1500, '未检测到视频音轨，无法录制音频');

                // captureStream() 同时包含画面轨和音轨；纯音频 MIME 与多轨流冲突会抛 NotSupportedError，
                // 且直接录整条流会把画面也编码进去。这里只取音轨构建纯音频流。
                var audioTracks = stream.getAudioTracks();
                var audioStream = typeof MediaStream === 'function'
                    ? new MediaStream(audioTracks)
                    : { getTracks: function () { return audioTracks.slice(); }, getAudioTracks: function () { return audioTracks.slice(); } };
                var mimeType = pickMimeType(recorderClass);
                var recorderOptions = { audioBitsPerSecond: 48000 };
                if (mimeType) recorderOptions.mimeType = mimeType;
                try {
                    recorder = new recorderClass(audioStream, recorderOptions);
                } catch (e) {
                    recorder = new recorderClass(audioStream);
                }
                var chunks = [];
                recorder.addEventListener('dataavailable', function (event) {
                    if (event.data && event.data.size) chunks.push(event.data);
                });
                var stoppedPromise = new Promise(function (res) {
                    recorder.addEventListener('stop', function () { res(); }, { once: true });
                });

                wallLimitMs = (to - from) * 1000 * 3 + 15000;
                wallStart = Date.now();
                lastProgressWall = wallStart;
                recorder.start();

                try {
                    await video.play();
                } catch (error) {
                    if (recorder.state !== 'inactive') recorder.stop();
                    throw new Error('音频预览播放启动失败，请重试');
                }

                await new Promise(function (res, rej) {
                    timer = setInterval(function () {
                        if (settled || (signal && signal.aborted)) {
                            res();
                            return;
                        }
                        var position = Number(video.currentTime) || 0;
                        var now = Date.now();
                        if (position !== lastPosition) {
                            lastPosition = position;
                            lastProgressWall = now;
                        }
                        try {
                            onProgress({
                                elapsed: Math.max(0, position - from),
                                duration: to - from,
                                remaining: Math.max(0, to - position)
                            });
                        } catch (e) { }
                        if (video.ended || position >= to) {
                            res();
                            return;
                        }
                        if (now - wallStart > wallLimitMs || now - lastProgressWall > 6000) {
                            rej(new Error('音频录制进度异常，请重试'));
                        }
                    }, 30);
                });

                if (timer !== null) {
                    clearInterval(timer);
                    timer = null;
                }
                if (settled || (signal && signal.aborted)) {
                    onAbort();
                    return;
                }
                if (video && !video.paused) video.pause();
                if (recorder.state !== 'inactive') recorder.stop();
                await stoppedPromise;
                if (signal && signal.aborted) throw createAbortError();

                var finalType = recorder.mimeType || mimeType || 'audio/webm';
                var blob = new Blob(chunks, { type: finalType });
                if (!blob.size || blob.size < MIN_AUDIO_BLOB_BYTES) {
                    throw new Error('录制到的音频为空，请重试');
                }
                finish(null, { blob: blob, mimeType: finalType, duration: to - from });
            })().catch(function (error) {
                finish(error);
            });
        });
    }

    function formatSeconds(seconds) {
        var safe = Number(seconds);
        return (Math.max(0, Math.round((Number.isFinite(safe) ? safe : 0) * 10) / 10)).toFixed(1);
    }

    var WAVE_BUCKETS = 256;
    var WAVE_PITCH = 5;
    var WAVE_BAR_W = 2.5;
    var WAVE_MIN_H = 2.8;
    var WAVE_PLAYED_COLOR = '#4b7ec4';
    var WAVE_UNPLAYED_COLOR = '#d0daea';
    var sharedDecodeContext = null;

    function smoothPeakEnvelope(buckets) {
        var n = buckets.length;
        if (!n) return [];
        var smooth = buckets.map(function (v, i) {
            var sum = 0, count = 0, max = v;
            for (var k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
                sum += buckets[k];
                count++;
                if (buckets[k] > max) max = buckets[k];
            }
            return max * 0.55 + (sum / count) * 0.45;
        });
        var out = [];
        for (var i = 0; i < WAVE_BUCKETS; i++) {
            var start = (i * n) / WAVE_BUCKETS;
            var end = ((i + 1) * n) / WAVE_BUCKETS;
            var i0 = Math.floor(start);
            var i1 = Math.min(n, Math.max(i0 + 1, Math.ceil(end)));
            var s = 0, m = 0, c = 0;
            for (var j = i0; j < i1; j++) {
                s += smooth[j];
                c++;
                if (smooth[j] > m) m = smooth[j];
            }
            out.push(Math.min(1, m * 0.75 + (s / Math.max(1, c)) * 0.25));
        }
        return normalizeWaveEnvelope(out);
    }

    // 只在结果峰值数组上做归一化（不改动任何音频数据）：
    // 以约 20% 分位为参考底噪线（分布均匀时不扣），把最大峰值拉伸到 1，再做轻度幂次提升中低音量起伏。
    function normalizeWaveEnvelope(buckets) {
        var n = buckets.length;
        if (!n) return [];
        var max = 0;
        for (var i = 0; i < n; i++) {
            var value = Number(buckets[i]) || 0;
            if (value > max) max = value;
        }
        if (!(max > 0)) return new Array(n).fill(0.12);
        var sorted = buckets.map(function (v) { return Math.max(0, Number(v) || 0); }).sort(function (a, b) { return a - b; });
        var floor = sorted[Math.floor(sorted.length * 0.2)];
        if ((max - floor) / max <= 0.25) floor = 0;
        var span = (max - floor) || max;
        return buckets.map(function (v) {
            var norm = Math.max(0, Math.min(1, ((Number(v) || 0) - floor) / span));
            return 0.12 + 0.88 * Math.pow(norm, 0.7);
        });
    }

    function fallbackWavePeaks(arrayBuffer) {
        var bytes = arrayBuffer ? new Uint8Array(arrayBuffer) : null;
        var seed = 2166136261;
        if (bytes && bytes.length) {
            for (var i = 0; i < bytes.length; i += Math.max(1, Math.floor(bytes.length / 512))) {
                seed ^= bytes[i];
                seed = (seed * 16777619) >>> 0;
            }
        } else {
            seed = 987654321;
        }
        var raw = [];
        for (var b = 0; b < 512; b++) {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            raw.push(0.15 + ((seed >>> 8) / 16777216) * 0.85);
        }
        return smoothPeakEnvelope(raw);
    }

    function extractWavePeaks(blob) {
        if (!blob || typeof blob.arrayBuffer !== 'function') {
            return Promise.resolve(fallbackWavePeaks(null));
        }
        return blob.arrayBuffer().then(function (buffer) {
            var AudioCtx = (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)) || null;
            if (!AudioCtx || typeof buffer.byteLength !== 'number' || buffer.byteLength === 0) {
                return fallbackWavePeaks(buffer);
            }
            try {
                if (!sharedDecodeContext || sharedDecodeContext.state === 'closed') {
                    sharedDecodeContext = new AudioCtx();
                }
                return Promise.resolve(sharedDecodeContext.decodeAudioData(buffer.slice(0))).then(function (decoded) {
                    var length = decoded && decoded.length;
                    var channels = (decoded && decoded.numberOfChannels) || 0;
                    if (!length || !channels) return fallbackWavePeaks(buffer);
                    var channelData = [];
                    for (var c = 0; c < channels; c++) channelData.push(decoded.getChannelData(c));
                    var raw = [];
                    for (var b = 0; b < WAVE_BUCKETS; b++) {
                        var start = Math.floor((b * length) / WAVE_BUCKETS);
                        var end = Math.max(start + 1, Math.floor(((b + 1) * length) / WAVE_BUCKETS));
                        var peak = 0;
                        for (var ch = 0; ch < channels; ch++) {
                            var data = channelData[ch];
                            for (var j = start; j < end && j < length; j++) {
                                var amp = Math.abs(data[j]);
                                if (amp > peak) peak = amp;
                            }
                        }
                        raw.push(peak);
                    }
                    return smoothPeakEnvelope(raw);
                }).catch(function () { return fallbackWavePeaks(buffer); });
            } catch (e) {
                return Promise.resolve(fallbackWavePeaks(buffer));
            }
        }).catch(function () {
            return fallbackWavePeaks(null);
        });
    }

    function sampleWavePeaks(basePeaks, count) {
        if (!basePeaks || !basePeaks.length) return new Array(count).fill(0.3);
        var out = [];
        for (var i = 0; i < count; i++) {
            var start = (i * basePeaks.length) / count;
            var end = ((i + 1) * basePeaks.length) / count;
            var i0 = Math.floor(start);
            var i1 = Math.min(basePeaks.length, Math.max(i0 + 1, Math.ceil(end)));
            var sum = 0, max = 0, n = 0;
            for (var k = i0; k < i1; k++) {
                sum += basePeaks[k];
                n++;
                if (basePeaks[k] > max) max = basePeaks[k];
            }
            out.push(Math.min(1, max * 0.75 + (sum / Math.max(1, n)) * 0.25));
        }
        return out;
    }

    function createAudioPicker(box) {
        var include = box.querySelector('[data-audio="include"]');
        var playButton = box.querySelector('[data-audio="play"]');
        var retryButton = box.querySelector('[data-audio="retry"]');
        var status = box.querySelector('[data-audio="status"]');
        var waveBox = box.querySelector('[data-audio="wave"]');
        var waveCanvas = waveBox && waveBox.querySelector ? waveBox.querySelector('canvas') : null;

        var source = '', target = null, revision = 0;
        var controller = null, pending = null;
        var blob = null, dataUrl = '', objectUrl = '', durationSec = 0, lastError = '';
        var player = null, preparingBusy = false, submitBusy = false, submitLabelHandler = null, lastRemaining = null;
        var wavePeaks = null, waveProgress = 0, waveLoadToken = 0, waveFrameId = null;

        function drawWaveform(progress) {
            if (!waveBox || !waveCanvas || waveBox.hidden || box.hidden || !include.checked) return;
            if (!waveCanvas.getContext) return;
            var ctx = waveCanvas.getContext('2d');
            if (!ctx) return;
            var cssW = waveCanvas.clientWidth || waveBox.clientWidth || 0;
            var cssH = waveCanvas.clientHeight || 28;
            if (cssW < 8) return;
            var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
            var pixelW = Math.round(cssW * dpr);
            var pixelH = Math.round(cssH * dpr);
            if (waveCanvas.width !== pixelW || waveCanvas.height !== pixelH) {
                waveCanvas.width = pixelW;
                waveCanvas.height = pixelH;
            }
            if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, cssW, cssH);
            var maxH = cssH - 4;
            var baselineY = cssH / 2;
            // 首根柱子固定从容器左侧 x=0 起画，不随宽度做居中浮动，左边缘绝对锚定。
            var count = Math.max(8, Math.floor(cssW / WAVE_PITCH));
            var peaks = sampleWavePeaks(wavePeaks, count);
            var framePeak = 0;
            for (var p = 0; p < peaks.length; p++) {
                if (peaks[p] > framePeak) framePeak = peaks[p];
            }
            var heightScale = framePeak > 0 ? (maxH / framePeak) : 0;
            var playedColumns = progress * count;
            for (var i = 0; i < count; i++) {
                var h = Math.max(WAVE_MIN_H, Math.round(peaks[i] * heightScale * 10) / 10);
                var x = Math.round(i * WAVE_PITCH * 10) / 10;
                var y = Math.round((baselineY - h / 2) * 10) / 10;
                ctx.fillStyle = (playedColumns - i) > 0 ? WAVE_PLAYED_COLOR : WAVE_UNPLAYED_COLOR;
                ctx.beginPath();
                if (ctx.roundRect) ctx.roundRect(x, y, WAVE_BAR_W, h, 1.2);
                else ctx.rect(x, y, WAVE_BAR_W, h);
                ctx.fill();
            }
        }

        function isWaveReady() {
            return Boolean(blob && dataUrl && !lastError && include.checked && !box.hidden);
        }

        function syncWaveform() {
            var show = isWaveReady();
            box.setAttribute('data-wave-visible', show ? 'true' : 'false');
            if (waveBox) waveBox.hidden = !show;
            if (show) drawWaveform(waveProgress);
        }

        function setStatus(text, stateName) {
            var next = text || '';
            if (status.textContent !== next) status.textContent = next;
            if (status.title !== next) status.title = next;
            if (stateName) status.setAttribute('data-state', stateName);
            else status.removeAttribute('data-state');
            syncWaveform();
        }

        function notifySubmitLabel(text) {
            if (submitLabelHandler) submitLabelHandler(text || '');
        }

        function cancelWaveFrame() {
            if (waveFrameId === null) return;
            if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
                window.cancelAnimationFrame(waveFrameId);
            } else {
                clearTimeout(waveFrameId);
            }
            waveFrameId = null;
        }

        function scheduleWaveFrame(callback) {
            if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
                return window.requestAnimationFrame(callback);
            }
            return setTimeout(callback, 40);
        }

        function refreshPlayingProgress() {
            if (!player || player.paused) return;
            var dur = durationSec || (Number.isFinite(player.duration) ? player.duration : 0);
            var cur = Number(player.currentTime) || 0;
            if (dur > 0 && cur >= dur - 0.02) {
                stopPlayback();
                return;
            }
            waveProgress = dur > 0 ? Math.min(1, Math.max(0, cur / dur)) : 0;
            setStatus('正在播放 ' + formatSeconds(cur) + ' / ' + formatSeconds(dur) + ' 秒', 'playing');
            waveFrameId = scheduleWaveFrame(refreshPlayingProgress);
        }

        function stopPlayback() {
            cancelWaveFrame();
            if (player) {
                try { player.pause(); player.currentTime = 0; } catch (e) { }
            }
            playButton.textContent = '试听';
            waveProgress = 0;
            if (status.getAttribute('data-state') === 'playing' && isWaveReady()) {
                setStatus('音频已就绪（' + formatSeconds(durationSec) + ' 秒）', 'ready');
            } else {
                syncWaveform();
            }
        }

        function clearResult() {
            blob = null;
            dataUrl = '';
            lastError = '';
            lastRemaining = null;
            wavePeaks = null;
            waveProgress = 0;
            waveLoadToken += 1;
            if (objectUrl) {
                URL.revokeObjectURL(objectUrl);
                objectUrl = '';
            }
            syncWaveform();
        }

        function loadWaveformForBlob(targetBlob) {
            var token = ++waveLoadToken;
            return extractWavePeaks(targetBlob).then(function (peaks) {
                if (token !== waveLoadToken || blob !== targetBlob) return;
                wavePeaks = peaks;
                syncWaveform();
            });
        }

        function syncControls() {
            box.disabled = Boolean(submitBusy);
            include.disabled = Boolean(submitBusy);
            playButton.disabled = Boolean(preparingBusy || submitBusy || !dataUrl);
            retryButton.hidden = !(source && target && include.checked && lastError && !pending);
            retryButton.disabled = Boolean(preparingBusy || submitBusy);
        }

        function sleepAbortable(ms, signal) {
            return new Promise(function (resolve) {
                var timer = setTimeout(done, ms);
                function done() {
                    clearTimeout(timer);
                    if (signal) signal.removeEventListener('abort', done);
                    resolve();
                }
                if (signal) signal.addEventListener('abort', done, { once: true });
            });
        }

        function reportProgress(info, attempt) {
            lastRemaining = info.remaining;
            var remainingText = info.remaining.toFixed(1);
            if (attempt > 1) {
                setStatus('正在重试录制音频（第 ' + attempt + '/' + MAX_ATTEMPTS + ' 次），剩余约 ' + remainingText + ' 秒', '');
            } else {
                setStatus('正在录制音频，剩余约 ' + remainingText + ' 秒', '');
            }
            notifySubmitLabel('音频录制中，还需约 ' + Math.ceil(info.remaining) + ' 秒');
        }

        function runPreparation() {
            abortCurrent();
            stopPlayback();
            clearResult();
            syncControls();

            if (!source || !target || !include.checked) {
                setStatus('', '');
                return Promise.resolve();
            }

            var currentRevision = ++revision;
            var attemptController = new AbortController();
            controller = attemptController;
            setStatus('音频准备中…', '');

            pending = (async function () {
                for (var attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
                    if (attemptController.signal.aborted || !include.checked || currentRevision !== revision) return;
                    if (attempt > 1) {
                        setStatus('音频准备未成功，正在第 ' + attempt + ' 次尝试…', '');
                        notifySubmitLabel('音频重试中，请稍候');
                        await sleepAbortable(attempt === 2 ? 400 : 800, attemptController.signal);
                        if (attemptController.signal.aborted || !include.checked || currentRevision !== revision) return;
                    }
                    try {
                        var result = await api.recordClip(source, target.start, target.end, {
                            signal: attemptController.signal,
                            onProgress: function (info) {
                                if (!attemptController.signal.aborted && currentRevision === revision) {
                                    reportProgress(info, attempt);
                                }
                            }
                        });
                        if (attemptController.signal.aborted || !include.checked || currentRevision !== revision) return;
                        var nextDataUrl = await blobToDataUrl(result.blob);
                        if (attemptController.signal.aborted || !include.checked || currentRevision !== revision) return;
                        blob = result.blob;
                        dataUrl = nextDataUrl;
                        durationSec = result.duration;
                        objectUrl = URL.createObjectURL(blob);
                        lastError = '';
                        loadWaveformForBlob(blob);
                        setStatus('音频已就绪（' + formatSeconds(durationSec) + ' 秒）', 'ready');
                        notifySubmitLabel('');
                        return;
                    } catch (error) {
                        if (isAbortError(error) || attemptController.signal.aborted || currentRevision !== revision) return;
                        lastError = (error && error.message) ? error.message : '音频录制失败';
                        if (attempt < MAX_ATTEMPTS) {
                            setStatus('音频准备失败：' + lastError + '，即将重试', 'error');
                        }
                    }
                }
                if (!attemptController.signal.aborted && include.checked && currentRevision === revision) {
                    setStatus('音频准备失败：' + (lastError || '录制未成功') + '。可点击“重试音频”，或取消“附上音频”后继续添加。', 'error');
                    notifySubmitLabel('');
                }
            })().then(function () {
                if (currentRevision === revision) {
                    pending = null;
                    if (controller === attemptController) controller = null;
                    syncControls();
                    syncWaveform();
                }
            });
            return pending;
        }

        function abortCurrent() {
            if (controller) {
                controller.abort();
                controller = null;
            }
        }

        include.addEventListener('change', function () {
            stopPlayback();
            if (include.checked) {
                if (dataUrl) {
                    setStatus('音频已就绪（' + formatSeconds(durationSec) + ' 秒）', 'ready');
                } else if (!pending) {
                    runPreparation();
                    return;
                }
            } else {
                var hadReadyAudio = Boolean(dataUrl);
                revision += 1;
                abortCurrent();
                pending = null;
                if (!hadReadyAudio) clearResult();
                else lastError = '';
                setStatus('', '');
                notifySubmitLabel('');
            }
            syncControls();
            syncWaveform();
        });

        retryButton.addEventListener('click', function () {
            if (preparingBusy || submitBusy || !include.checked || pending) return;
            runPreparation();
        });

        playButton.addEventListener('click', function () {
            if (!objectUrl || playButton.disabled) return;
            if (player && !player.paused) {
                stopPlayback();
                return;
            }
            stopPlayback();
            if (!player) {
                player = new Audio(objectUrl);
                player.addEventListener('ended', stopPlayback);
                player.addEventListener('pause', function () {
                    if (player && player.paused) stopPlayback();
                });
                player.addEventListener('error', function () {
                    stopPlayback();
                    setStatus('音频试听播放失败，可直接提交后重试', 'error');
                });
            } else {
                player.src = objectUrl;
            }
            playButton.textContent = '停止';
            waveProgress = 0;
            var playing = player.play();
            if (playing && typeof playing.catch === 'function') {
                playing.catch(function () { stopPlayback(); });
            }
            refreshPlayingProgress();
        });

        function open(src, range) {
            close();
            source = String(src || '');
            target = (range && Number.isFinite(Number(range.start)) && Number.isFinite(Number(range.end))
                && Number(range.end) > Number(range.start))
                ? { start: Number(range.start), end: Number(range.end) }
                : null;
            if (!source || !target) {
                box.hidden = true;
                return;
            }
            box.hidden = false;
            include.checked = true;
            include.disabled = false;
            box.disabled = false;
            playButton.textContent = '试听';
            runPreparation();
        }

        function close() {
            revision += 1;
            abortCurrent();
            stopPlayback();
            if (player) {
                try { player.removeAttribute('src'); player.load(); } catch (e) { }
            }
            clearResult();
            controller = null;
            pending = null;
            preparingBusy = false;
            submitBusy = false;
            submitLabelHandler = null;
            source = '';
            target = null;
            include.checked = false;
            include.disabled = false;
            box.disabled = false;
            playButton.disabled = true;
            playButton.textContent = '试听';
            retryButton.hidden = true;
            retryButton.disabled = false;
            setStatus('', '');
            box.hidden = true;
            box.setAttribute('data-wave-visible', 'false');
        }

        async function audioForSubmit() {
            while (source && target && include.checked && !box.hidden) {
                if (dataUrl) return dataUrl;
                if (pending) {
                    await pending;
                    continue;
                }
                throw new Error('音频录制失败：' + (lastError || '尚未准备完成') + '。可点击“重试音频”，或取消勾选“附上音频”后继续添加。');
            }
            return null;
        }

        return {
            open: open,
            close: close,
            includesAudio: function () { return Boolean(source && target && include.checked && !box.hidden); },
            // 方案 A 等待录制阶段：保持“附上音频”勾选框可点，允许用户随时取消勾选降级。
            setPreparing: function (busy) {
                preparingBusy = Boolean(busy);
                if (preparingBusy) submitBusy = false;
                syncControls();
            },
            setBusy: function (busy) {
                submitBusy = Boolean(busy);
                preparingBusy = false;
                if (submitBusy) stopPlayback();
                syncControls();
            },
            setSubmitLabelHandler: function (handler) {
                submitLabelHandler = typeof handler === 'function' ? handler : null;
                if (submitLabelHandler && pending && lastRemaining != null) {
                    submitLabelHandler('音频录制中，还需约 ' + Math.ceil(lastRemaining) + ' 秒');
                }
            },
            audioForSubmit: audioForSubmit
        };
    }

    var api = {
        normalizeAudioDataUrl: normalizeAudioDataUrl,
        blobToDataUrl: blobToDataUrl,
        buildAudioTag: buildAudioTag,
        pickMimeType: pickMimeType,
        recordClip: recordClip,
        normalizeWaveEnvelope: normalizeWaveEnvelope,
        createAudioPicker: createAudioPicker
    };
    return api;
});
