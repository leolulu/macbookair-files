(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.SvpEudicFrame = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    var WORD_TEXT = /[\p{Script=Latin}\p{M}\p{N}]/u;
    var MAX_FRAME_SIZE = 1600;
    var CAPTION_ERROR = '当前句过长，无法清晰显示，请精简当前句或取消添加字幕';
    var captionSegmenters = {};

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

    function captionSegments(text, type) {
        if (captionSegmenters[type] === undefined) {
            captionSegmenters[type] = null;
            if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
                captionSegmenters[type] = new Intl.Segmenter(undefined, { granularity: type });
            }
        }
        if (captionSegmenters[type]) {
            return Array.from(captionSegmenters[type].segment(text), function (item) { return item.segment; });
        }
        if (type === 'word') return text.match(/[\p{L}\p{M}\p{N}'’\-]+|\s+|[^\s]/gu) || [];
        var parts = [];
        for (var character of text) {
            var last = parts.length - 1;
            if (last >= 0 && (/[\p{M}\p{Emoji_Modifier}\u200d\ufe0e\ufe0f]/u.test(character)
                || parts[last].endsWith('\u200d'))) parts[last] += character;
            else parts.push(character);
        }
        return parts;
    }

    function layoutCaption(text, width, measureText) {
        text = String(text || '').replace(/\s+/g, ' ').trim();
        if (text.length > 20000) throw new Error(CAPTION_ERROR);
        var size = Math.max(12, Math.round(width * 0.04));
        var font = '500 ' + size + 'px Arial, "PingFang SC", "Microsoft YaHei", sans-serif';
        var paddingX = Math.round(width * 0.04);
        var paddingY = Math.round(size * 0.55);
        var lineHeight = Math.round(size * 1.35);
        var available = width - paddingX * 2;
        var tokens = [];
        captionSegments(text, 'word').forEach(function (token) {
            if (tokens.length && /^[.,!?;:，。！？；：、）】》〉」』”’]+$/.test(token)) tokens[tokens.length - 1] += token;
            else tokens.push(token);
        });
        var lines = [], line = '';
        tokens.forEach(function (token) {
            var candidate = line ? line + token : token.trimStart();
            if (measureText(candidate, font) <= available) { line = candidate; return; }
            if (line.trim()) { lines.push(line.trimEnd()); line = ''; }
            token = token.trimStart();
            if (measureText(token, font) <= available) { line = token; return; }
            captionSegments(token, 'grapheme').forEach(function (character) {
                if (measureText(character, font) > available) throw new Error(CAPTION_ERROR);
                if (line && measureText(line + character, font) > available) { lines.push(line); line = ''; }
                line += character;
            });
        });
        if (line.trim()) lines.push(line.trimEnd());
        var cursor = 0;
        var lineStarts = lines.map(function (textLine) {
            while (text.charAt(cursor) === ' ') cursor += 1;
            var start = cursor;
            cursor += textLine.length;
            return start;
        });
        return { text: text, lines: lines, lineStarts: lineStarts, font: font, fontSize: size, lineHeight: lineHeight, paddingY: paddingY,
            height: lines.length ? lines.length * lineHeight + paddingY * 2 : 0 };
    }

    function captionRange(text, range) {
        if (!range || !Number.isInteger(range.start) || !Number.isInteger(range.end) ||
            range.start < 0 || range.end <= range.start || range.end > text.length) return null;
        return { start: range.start, end: range.end };
    }

    function composeCaption(frame, text, highlight) {
        var canvas = document.createElement('canvas');
        var context = canvas.getContext('2d');
        var layout = layoutCaption(text, frame.width, function (line, font) {
            context.font = font;
            return context.measureText(line).width;
        });
        if (!layout.height) return frame;
        highlight = captionRange(layout.text, highlight);
        var scale = Math.min(1, MAX_FRAME_SIZE / Math.max(frame.width, frame.height + layout.height));
        if (layout.fontSize * scale < Math.min(20, layout.fontSize)) throw new Error(CAPTION_ERROR);
        canvas.width = Math.max(1, Math.round(frame.width * scale));
        canvas.height = Math.max(1, Math.round((frame.height + layout.height) * scale));
        context.scale(scale, scale);
        context.drawImage(frame, 0, 0);
        context.fillStyle = '#17191d';
        context.fillRect(0, frame.height, frame.width, layout.height);
        context.font = layout.font;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        layout.lines.forEach(function (line, index) {
            var y = frame.height + layout.paddingY + layout.lineHeight * (index + 0.5);
            context.fillStyle = '#ffffff';
            var start = highlight ? Math.max(0, highlight.start - layout.lineStarts[index]) : 0;
            var end = highlight ? Math.min(line.length, highlight.end - layout.lineStarts[index]) : 0;
            if (start < end) {
                var left = (frame.width - context.measureText(line).width) / 2;
                var from = (left + context.measureText(line.slice(0, start)).width) / frame.width;
                var until = (left + context.measureText(line.slice(0, end)).width) / frame.width;
                // Hard color stops preserve shaping, spacing and antialiasing in one text draw.
                var colors = context.createLinearGradient(0, 0, frame.width, 0);
                colors.addColorStop(0, '#ffffff');
                colors.addColorStop(from, '#ffffff');
                colors.addColorStop(from, '#ffad33');
                colors.addColorStop(until, '#ffad33');
                colors.addColorStop(until, '#ffffff');
                colors.addColorStop(1, '#ffffff');
                context.fillStyle = colors;
            }
            context.fillText(line, frame.width / 2, y);
        });
        return canvas;
    }

    function waitForVideo(video, signal, time, firstFrame) {
        var metadataOnly = time === undefined;
        var events = metadataOnly ? ['loadedmetadata'] : ['seeked', 'loadeddata', 'canplay'];
        return new Promise(function (resolve, reject) {
            var frameId = null;
            function finish(error) {
                clearTimeout(timer);
                if (frameId !== null) video.cancelVideoFrameCallback(frameId);
                events.forEach(function (name) { video.removeEventListener(name, check); });
                video.removeEventListener('error', failed);
                signal.removeEventListener('abort', aborted);
                if (error) reject(error);
                else resolve();
            }
            function check() {
                if (metadataOnly) {
                    if (video.readyState >= 1) finish();
                } else if (frameId === null && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - time) < 0.1) finish();
            }
            function failed() { finish(new Error('无法读取视频画面，请检查视频来源或重试')); }
            function aborted() { finish(new DOMException('取帧已取消', 'AbortError')); }
            var timer = setTimeout(function () { finish(new Error('取帧超时，请重试')); }, 18000);
            events.forEach(function (name) { video.addEventListener(name, check); });
            video.addEventListener('error', failed);
            signal.addEventListener('abort', aborted, { once: true });
            if (signal.aborted) aborted();
            else if (video.error) failed();
            else {
                // A new reader may report seeked before its first frame is drawable.
                // Register before seeking: the paused video may only present one frame.
                if (firstFrame && video.requestVideoFrameCallback) {
                    frameId = video.requestVideoFrameCallback(function () {
                        frameId = null;
                        check();
                    });
                }
                if (!metadataOnly) video.currentTime = time;
                check();
            }
        });
    }

    async function capture(video, time, signal, firstFrame) {
        await waitForVideo(video, signal);
        if (signal.aborted) throw new DOMException('取帧已取消', 'AbortError');
        if (!Number.isFinite(time) || time < 0 || time >= video.duration) throw new Error('该字幕时间超出视频范围');
        await waitForVideo(video, signal, time, firstFrame);
        if (signal.aborted) throw new DOMException('取帧已取消', 'AbortError');
        var canvas = document.createElement('canvas');
        var scale = Math.min(1, MAX_FRAME_SIZE / Math.max(video.videoWidth, video.videoHeight));
        if (!video.videoWidth || !video.videoHeight) throw new Error('视频还没有可用画面');
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        return canvas;
    }

    function createPicker(box) {
        var include = box.querySelector('[data-frame="include"]');
        var preview = box.querySelector('img');
        var clock = box.querySelector('output');
        var slider = box.querySelector('[type=range]');
        var change = box.querySelector('[data-frame="change"]');
        var retry = box.querySelector('[data-frame="retry"]');
        var removePicture = box.querySelector('[data-frame="remove"]');
        var message = box.querySelector('[role=status]');
        var caption = box.querySelector('[data-frame="caption"]');
        var captionLabel = caption.closest('label');
        var help = box.querySelector('[data-frame="caption-help"]');
        var tooltip = box.querySelector('[role=tooltip]');
        var zoomButton = box.querySelector('[data-frame="zoom"]');
        var source = '', target = null, video = null, controller = null, framePending = null, url = '';
        var frame = null, frameTime = 0, captionText = '', captionHighlight = null, revision = 0, renderedRevision = -1;
        var blob = null, rendering = null, renderTimer = null, lastError = '', zoom = null, helpPinned = false;

        function hideHelp() {
            if (tooltip.hidden) return;
            tooltip.hidden = true;
            helpPinned = false;
            help.setAttribute('aria-expanded', 'false');
        }
        function showHelp() {
            tooltip.hidden = false;
            tooltip.style.left = '0px';
            tooltip.style.top = '0px';
            var rect = help.getBoundingClientRect();
            var bounds = tooltip.getBoundingClientRect();
            tooltip.style.left = Math.max(12, Math.min(window.innerWidth - bounds.width - 12,
                rect.right - bounds.width)) + 'px';
            tooltip.style.top = (rect.top >= bounds.height + 20 ? rect.top - bounds.height - 8 : rect.bottom + 8) + 'px';
            help.setAttribute('aria-expanded', 'true');
        }
        help.addEventListener('mouseenter', showHelp);
        help.addEventListener('mouseleave', function () { if (!helpPinned && document.activeElement !== help) hideHelp(); });
        help.addEventListener('focus', showHelp);
        help.addEventListener('blur', hideHelp);
        help.addEventListener('click', function () {
            if (helpPinned) hideHelp();
            else { helpPinned = true; showHelp(); }
        });
        help.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && !tooltip.hidden && !event.isComposing) {
                event.preventDefault(); event.stopPropagation(); hideHelp();
            }
        });
        document.addEventListener('pointerdown', function (event) { if (!help.contains(event.target)) hideHelp(); }, true);
        function repositionHelp() {
            if (!tooltip.hidden) {
                if (helpPinned || document.activeElement === help) showHelp();
                else hideHelp();
            }
        }
        document.addEventListener('scroll', repositionHelp, true);
        window.addEventListener('resize', repositionHelp);

        function closeZoom(restoreFocus) {
            if (!zoom) return;
            zoom.remove();
            zoom = null;
            if (restoreFocus && !box.hidden) zoomButton.focus({ preventScroll: true });
        }
        zoomButton.addEventListener('click', async function () {
            try {
                if (!await imageForSubmit() || !url || zoom) return;
                hideHelp();
                zoom = document.createElement('div');
                zoom.className = 'eudic-frame-zoom';
                zoom.setAttribute('role', 'dialog');
                zoom.setAttribute('aria-modal', 'true');
                zoom.setAttribute('aria-label', '将保存的图片');
                var closeButton = document.createElement('button');
                closeButton.type = 'button';
                closeButton.textContent = '×';
                closeButton.setAttribute('aria-label', '关闭图片预览');
                var image = document.createElement('img');
                image.alt = '将随生词保存的完整图片';
                image.src = url;
                zoom.append(closeButton, image);
                closeButton.addEventListener('click', function () { closeZoom(true); });
                zoom.addEventListener('click', function (event) { if (event.target === zoom) closeZoom(true); });
                zoom.addEventListener('keydown', function (event) {
                    if (event.key === 'Escape' && !event.isComposing && !document.fullscreenElement) {
                        event.preventDefault(); event.stopPropagation(); closeZoom(true);
                    } else if (event.key === 'Tab') { event.preventDefault(); closeButton.focus(); }
                });
                document.body.appendChild(zoom);
                closeButton.focus({ preventScroll: true });
            } catch (error) { setMessage(error.message); }
        });

        function setMessage(text, updating) {
            message.textContent = text;
            message.classList.toggle('is-updating', Boolean(updating));
        }
        function clearImage() {
            preview.hidden = true;
            zoomButton.hidden = true;
            preview.removeAttribute('src');
            if (url) URL.revokeObjectURL(url);
            url = '';
            clock.textContent = '';
        }
        function invalidate() {
            revision += 1;
            renderedRevision = -1;
            blob = null;
            lastError = '';
            clearTimeout(renderTimer);
            renderTimer = null;
            closeZoom(false);
        }
        function showError(error) {
            clearImage();
            lastError = error.name === 'SecurityError' ? '视频来源未允许读取画面' : error.message;
            setMessage(lastError);
            retry.hidden = !target;
            removePicture.hidden = false;
        }
        function renderImage() {
            if (rendering) return rendering;
            rendering = (async function () {
                // Coalesce edits while an uncancellable JPEG encode is in flight.
                while (source && include.checked && frame && !renderTimer && renderedRevision !== revision) {
                    var currentRevision = revision, currentFrame = frame;
                    var canvas, nextUrl = '';
                    try {
                        canvas = caption.checked ? composeCaption(currentFrame, captionText, captionHighlight) : currentFrame;
                        var nextBlob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.87); });
                        if (currentRevision !== revision || frame !== currentFrame || !include.checked || !source) continue;
                        if (!nextBlob || !nextBlob.size || nextBlob.type !== 'image/jpeg') throw new Error('浏览器未能导出 JPEG 截图');
                        nextUrl = URL.createObjectURL(nextBlob);
                        var nextPreview = preview.cloneNode(false);
                        nextPreview.src = nextUrl;
                        await nextPreview.decode();
                        if (currentRevision !== revision || frame !== currentFrame || !include.checked || !source) continue;
                        var previousUrl = url;
                        blob = nextBlob;
                        renderedRevision = currentRevision;
                        url = nextUrl;
                        nextUrl = '';
                        nextPreview.hidden = false;
                        preview.replaceWith(nextPreview);
                        preview = nextPreview;
                        zoomButton.hidden = false;
                        if (previousUrl) URL.revokeObjectURL(previousUrl);
                        var ms = Math.round(frameTime * 1000);
                        clock.textContent = Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0')
                            + '.' + String(ms % 1000).padStart(3, '0');
                        retry.hidden = true;
                        removePicture.hidden = true;
                        setMessage('');
                    } catch (error) {
                        if (currentRevision !== revision || frame !== currentFrame || !include.checked || !source) continue;
                        renderedRevision = currentRevision;
                        showError(error);
                    } finally {
                        if (nextUrl) URL.revokeObjectURL(nextUrl);
                        if (canvas && canvas !== currentFrame) { canvas.width = 0; canvas.height = 0; }
                    }
                }
            })().finally(function () { rendering = null; });
            return rendering;
        }
        function scheduleRender(delay) {
            if (!source || !include.checked || !frame || framePending) return;
            setMessage('正在更新画面…', true);
            if (delay) renderTimer = setTimeout(function () { renderTimer = null; renderImage(); }, delay);
            else renderImage();
        }
        function stopReader() {
            if (controller) controller.abort();
            controller = null;
            framePending = null;
            if (video) {
                video.removeAttribute('src');
                video.load();
                video = null;
            }
        }
        function close() {
            invalidate();
            hideHelp();
            stopReader();
            clearImage();
            setMessage('');
            frame = null;
            captionText = '';
            captionHighlight = null;
            source = '';
            target = null;
            box.hidden = true;
        }
        function refresh() {
            if (controller) controller.abort();
            framePending = null;
            invalidate();
            hideHelp();
            retry.hidden = true;
            removePicture.hidden = true;
            change.hidden = !include.checked || !target;
            caption.disabled = !include.checked;
            captionLabel.setAttribute('aria-disabled', String(!include.checked));
            if (!include.checked) {
                stopReader();
                clearImage();
                slider.hidden = true;
                setMessage('');
                return;
            }
            var request = new AbortController();
            controller = request;
            var time = Number(slider.value);
            if (frame && frameTime === time) { scheduleRender(0); return; }
            frame = null;
            setMessage('正在截取画面…', !preview.hidden);
            framePending = (async function () {
                try {
                    if (!target) throw new Error('无法确定所选字幕在视频中的时间');
                    var firstFrame = !video || Boolean(video.error);
                    if (firstFrame) {
                        if (video) { video.removeAttribute('src'); video.load(); }
                        video = document.createElement('video');
                        video.muted = true;
                        video.playsInline = true;
                        video.preload = 'metadata';
                        video.crossOrigin = 'anonymous';
                        video.src = source;
                    }
                    var nextFrame = await capture(video, time, request.signal, firstFrame);
                    if (request.signal.aborted) return null;
                    frame = nextFrame;
                    frameTime = time;
                } catch (error) {
                    if (request.signal.aborted) return null;
                    showError(error);
                }
            })().then(function () {
                if (controller === request) { framePending = null; scheduleRender(0); }
            });
        }
        function open(src, range) {
            close();
            source = src;
            target = range;
            if (!source) return;
            box.hidden = false;
            include.checked = true;
            caption.checked = false;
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
        caption.addEventListener('change', function () { invalidate(); scheduleRender(0); });
        retry.addEventListener('click', refresh);
        // 只取消勾选画面、保留弹窗和音频状态，由主按钮统一提交，避免一键误触发提交。
        removePicture.addEventListener('click', function () {
            include.checked = false;
            refresh();
        });
        async function imageForSubmit() {
            while (source && include.checked) {
                if (framePending) { await framePending; continue; }
                if (!frame) throw new Error(lastError || '截图尚未就绪，请重试截图或取消“附上画面”');
                clearTimeout(renderTimer);
                renderTimer = null;
                await renderImage();
                if (framePending || renderedRevision !== revision) continue;
                if (!blob) throw new Error(lastError || '截图尚未就绪，请重试截图或取消“附上画面”');
                return blob;
            }
            return null;
        }
        return {
            open: open, close: close,
            includesImage: function () { return Boolean(source && include.checked); },
            setBusy: function (busy) { box.disabled = busy; if (busy) hideHelp(); },
            setCaptionText: function (text, range) {
                var normalized = String(text || '').replace(/\s+/g, ' ').trim();
                var highlight = captionRange(normalized, range);
                var sameHighlight = highlight ? captionHighlight && highlight.start === captionHighlight.start
                    && highlight.end === captionHighlight.end : !captionHighlight;
                if (normalized === captionText && sameHighlight) return;
                captionText = normalized;
                captionHighlight = highlight;
                if (caption.checked) { invalidate(); scheduleRender(180); }
            },
            imageForSubmit: imageForSubmit
        };
    }

    return { normalizeMatchText: normalizeMatchText, alignWords: alignWords, locateFrame: locateFrame,
        layoutCaption: layoutCaption, composeCaption: composeCaption, createPicker: createPicker };
});
