(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.SvpEudicFrame = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    var WORD_TEXT = /[\p{Script=Latin}\p{M}\p{N}]/u;

    function normalizeMatchText(text) {
        // Keep source character positions unchanged when matching words.
        return text.replace(/[\p{Script=Latin}‘’]/gu, function (character) {
            if (character === '‘' || character === '’') return "'";
            var lower = character.toLowerCase();
            return lower.length === character.length ? lower : character;
        });
    }

    function alignWords(cue) {
        if (!Array.isArray(cue.words)) return null;
        var text = normalizeMatchText(cue.text);
        var cursor = 0;
        var spans = [];
        for (var word of cue.words) {
            if (!word || typeof word.word !== 'string') return null;
            var token = normalizeMatchText(String(word.word || '').trim());
            if (!token) { spans.push(null); continue; }
            var index = text.indexOf(token, cursor);
            if (index < 0 || WORD_TEXT.test(text.slice(cursor, index))) return null;
            cursor = index + token.length;
            spans.push({ word: word, start: index, end: cursor });
        }
        return WORD_TEXT.test(text.slice(cursor)) ? null : spans;
    }

    function wordInterval(cue, start, end) {
        var spans = alignWords(cue);
        if (!spans) return null;
        var selected = spans.filter(function (span) { return span && span.end > start && span.start < end; });
        if (!selected.length || WORD_TEXT.test(cue.text.slice(start, selected[0].start)) ||
            WORD_TEXT.test(cue.text.slice(selected[selected.length - 1].end, end))) return null;
        // Cue boundaries are rounded to milliseconds; word timestamps retain source precision.
        var previousStart = cue.start - 0.0005;
        var previousEnd = previousStart;
        for (var item of selected) {
            var timed = item.word;
            if (!Number.isFinite(timed.start) || !Number.isFinite(timed.end) || timed.start < previousStart ||
                timed.end <= timed.start || timed.end < previousEnd || timed.end > cue.end + 0.0005) return null;
            previousStart = timed.start;
            previousEnd = timed.end;
        }
        return [selected[0].word.start, selected[selected.length - 1].word.end];
    }

    // Offsets are in the original displayed sentence, before editing/lemmatizing the note.
    function locateFrame(parts, start, end, shift, duration) {
        var cursor = 0;
        for (var cue of parts) {
            var next = cursor + cue.text.length;
            if (start >= cursor && end <= next && end > start) {
                if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start) return null;
                var from = Math.max(0, cue.start + shift);
                var until = cue.end + shift;
                if (Number.isFinite(duration)) until = Math.min(duration, until);
                if (!(until > from)) return null;
                // The next subtitle/shot can start at the exact end timestamp.
                var last = until - Math.min(0.001, (until - from) / 2);
                var interval = wordInterval(cue, start - cursor, end - cursor) || [cue.start, cue.end];
                var midpoint = (interval[0] + interval[1]) / 2 + shift;
                return { start: from, end: last, time: Math.max(from, Math.min(last, midpoint)) };
            }
            cursor = next + 1; // the player joins adjacent original cues with one comma
        }
        return null;
    }

    function waitForVideo(video, events, ready, signal) {
        return new Promise(function (resolve, reject) {
            function finish(error) {
                clearTimeout(timer);
                events.forEach(function (name) { video.removeEventListener(name, check); });
                video.removeEventListener('error', failed);
                signal.removeEventListener('abort', aborted);
                if (error) reject(error);
                else resolve();
            }
            function check() { if (ready()) finish(); }
            function failed() { finish(new Error('无法读取视频画面，请检查视频来源或重试')); }
            function aborted() { finish(new DOMException('取帧已取消', 'AbortError')); }
            var timer = setTimeout(function () { finish(new Error('取帧超时，请重试')); }, 18000);
            events.forEach(function (name) { video.addEventListener(name, check); });
            video.addEventListener('error', failed);
            signal.addEventListener('abort', aborted, { once: true });
            if (signal.aborted) aborted();
            else if (video.error) failed();
            else check();
        });
    }

    async function capture(video, time, signal) {
        await waitForVideo(video, ['loadedmetadata'], function () { return video.readyState >= 1; }, signal);
        if (!Number.isFinite(time) || time < 0 || time >= video.duration) throw new Error('该字幕时间超出视频范围');
        video.currentTime = time;
        await waitForVideo(video, ['seeked', 'loadeddata', 'canplay'], function () {
            return !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - time) < 0.1;
        }, signal);
        var canvas = document.createElement('canvas');
        var scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
        if (!video.videoWidth || !video.videoHeight) throw new Error('视频还没有可用画面');
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        var image = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.87); });
        if (!image || !image.size) throw new Error('浏览器未能导出截图');
        return image;
    }

    function createPicker(box, submitText) {
        var include = box.querySelector('[data-frame="include"]');
        var preview = box.querySelector('img');
        var clock = box.querySelector('output');
        var slider = box.querySelector('[type=range]');
        var change = box.querySelector('[data-frame="change"]');
        var retry = box.querySelector('[data-frame="retry"]');
        var textOnly = box.querySelector('[data-frame="text"]');
        var message = box.querySelector('[role=status]');
        var source = '', target = null, video = null, controller = null, pending = null, url = '';

        function clearImage() {
            preview.hidden = true;
            preview.removeAttribute('src');
            if (url) URL.revokeObjectURL(url);
            url = '';
            clock.textContent = '';
        }
        function stopReader() {
            if (controller) controller.abort();
            controller = null;
            pending = null;
            if (video) {
                video.removeAttribute('src');
                video.load();
                video = null;
            }
        }
        function close() {
            stopReader();
            clearImage();
            source = '';
            target = null;
            box.hidden = true;
        }
        function refresh() {
            if (controller) controller.abort();
            clearImage();
            retry.hidden = true;
            textOnly.hidden = true;
            change.hidden = !include.checked || !target;
            if (!include.checked) {
                stopReader();
                slider.hidden = true;
                message.textContent = '';
                return;
            }
            var request = new AbortController();
            controller = request;
            var time = Number(slider.value);
            message.textContent = '正在截取画面…';
            pending = (async function () {
                try {
                    if (!target) throw new Error('无法确定所选字幕在视频中的时间');
                    if (!video || video.error) {
                        if (video) { video.removeAttribute('src'); video.load(); }
                        video = document.createElement('video');
                        video.muted = true;
                        video.playsInline = true;
                        video.preload = 'metadata';
                        video.crossOrigin = 'anonymous';
                        video.src = source;
                    }
                    var blob = await capture(video, time, request.signal);
                    if (request.signal.aborted) return null;
                    url = URL.createObjectURL(blob);
                    preview.src = url;
                    preview.hidden = false;
                    var ms = Math.round(time * 1000);
                    clock.textContent = Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0')
                        + '.' + String(ms % 1000).padStart(3, '0');
                    message.textContent = '';
                    return blob;
                } catch (error) {
                    if (request.signal.aborted) return null;
                    message.textContent = error.name === 'SecurityError' ? '视频来源未允许读取画面' : error.message;
                    retry.hidden = !target;
                    textOnly.hidden = false;
                    return null;
                }
            })();
        }
        function open(src, range) {
            close();
            source = src;
            target = range;
            if (!source) return;
            box.hidden = false;
            include.checked = true;
            slider.hidden = true;
            change.setAttribute('aria-expanded', 'false');
            if (target) {
                slider.min = target.start;
                slider.max = target.end;
                slider.value = target.time;
            }
            refresh();
        }
        include.addEventListener('change', function () {
            change.setAttribute('aria-expanded', 'false');
            slider.hidden = true;
            refresh();
        });
        change.addEventListener('click', function () {
            slider.hidden = !slider.hidden;
            change.setAttribute('aria-expanded', String(!slider.hidden));
            if (!slider.hidden) slider.focus();
        });
        slider.addEventListener('change', refresh);
        retry.addEventListener('click', refresh);
        textOnly.addEventListener('click', function () {
            include.checked = false;
            refresh();
            submitText();
        });
        return {
            open: open, close: close,
            includesImage: function () { return Boolean(source && include.checked); },
            setBusy: function (busy) { box.disabled = busy; },
            imageForSubmit: async function () {
                if (!source || !include.checked) return null;
                var blob = await pending;
                if (!blob) throw new Error('截图尚未就绪，请重试截图或选择仅添加文字');
                return blob;
            }
        };
    }

    return { normalizeMatchText: normalizeMatchText, alignWords: alignWords, locateFrame: locateFrame, createPicker: createPicker };
});
