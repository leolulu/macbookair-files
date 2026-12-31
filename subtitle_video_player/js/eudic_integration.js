(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.SvpEudic = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    var API_BASE_URL = 'https://api.frdic.com/api/open/v1/studylist';

    function EudicApiError(code, message, status) {
        this.name = 'EudicApiError';
        this.code = code;
        this.message = message;
        this.status = status || 0;
        this.noteSaved = false;
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, EudicApiError);
        }
    }
    EudicApiError.prototype = Object.create(Error.prototype);
    EudicApiError.prototype.constructor = EudicApiError;

    // 鼠标划选时容易把引号或句末标点一并选中。这里只移除词条首尾的
    // 句子标点，并保留内部撇号、连字符和词间空格，避免把 C++、24/7
    // 等当前不支持的形式悄悄改成另一个词条。
    var WORD_EDGE_PUNCTUATION = /^[\s"'“”‘’.,!?;:，。！？；：…—–\-()\[\]{}<>《》〈〉「」『』【】]+|[\s"'“”‘’.,!?;:，。！？；：…—–\-()\[\]{}<>《》〈〉「」『』【】]+$/g;

    function normalizeSelectedTerm(value) {
        return String(value || '')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(WORD_EDGE_PUNCTUATION, '')
            .trim()
            .replace(/\u2019/g, "'");
    }

    function normalizeWord(value) {
        return normalizeSelectedTerm(value).toLowerCase();
    }

    function maskAuthorization(value) {
        var authorization = String(value || '').trim();
        if (!authorization) {
            return '';
        }
        if (authorization.length <= 2) {
            return authorization;
        }
        if (authorization.length <= 8) {
            return authorization.slice(0, 1)
                + '•'.repeat(authorization.length - 2)
                + authorization.slice(-1);
        }
        if (authorization.length <= 16) {
            return authorization.slice(0, 3)
                + '•'.repeat(authorization.length - 6)
                + authorization.slice(-3);
        }
        if (authorization.length <= 24) {
            return authorization.slice(0, 4)
                + '•'.repeat(authorization.length - 12)
                + authorization.slice(-8);
        }
        return authorization.slice(0, 8)
            + '•'.repeat(authorization.length - 24)
            + authorization.slice(-16);
    }

    function isSupportedWord(value) {
        return /^[a-z]+(?:['-][a-z]+)*(?: [a-z]+(?:['-][a-z]+)*)*$/.test(normalizeWord(value));
    }

    function isWordCharacter(character) {
        return Boolean(character) && /[\p{Script=Latin}\p{M}'\u2018\u2019-]/u.test(character);
    }

    function expandSelectionToWordBoundaries(sentence, selectionStart, selectionEnd) {
        var source = String(sentence || '');
        var start = Number(selectionStart);
        var end = Number(selectionEnd);
        if (!Number.isFinite(start) || !Number.isFinite(end)) {
            return null;
        }
        start = Math.max(0, Math.min(source.length, Math.floor(start)));
        end = Math.max(start, Math.min(source.length, Math.floor(end)));

        while (start < end && !isWordCharacter(source.charAt(start))) {
            start += 1;
        }
        while (end > start && !isWordCharacter(source.charAt(end - 1))) {
            end -= 1;
        }
        if (start >= end) {
            return null;
        }
        while (start > 0 && isWordCharacter(source.charAt(start - 1))) {
            start -= 1;
        }
        while (end < source.length && isWordCharacter(source.charAt(end))) {
            end += 1;
        }
        return {
            text: source.slice(start, end),
            start: start,
            end: end
        };
    }

    function selectionCharacters(text) {
        var chars = [], starts = [], ends = [], words = [], wordStart = 0;
        for (var offset = 0; offset < text.length;) {
            var character = String.fromCodePoint(text.codePointAt(offset));
            var comparable = character.normalize('NFD').toLowerCase().replace(/\p{M}/gu, '');
            for (var letter of comparable) {
                if (/[\p{L}\p{N}]/u.test(letter)) {
                    chars.push(letter);
                    starts.push(offset);
                    ends.push(offset + character.length);
                }
            }
            if (!/[\p{L}\p{N}\p{M}'’\-]/u.test(character) && chars.length > wordStart) {
                words.push({ text: chars.slice(wordStart).join(''), start: wordStart, end: chars.length });
                wordStart = chars.length;
            }
            offset += character.length;
        }
        if (chars.length > wordStart) words.push({ text: chars.slice(wordStart).join(''), start: wordStart, end: chars.length });
        return { chars: chars, starts: starts, ends: ends, words: words };
    }

    // Map the selected characters, not their occurrence number. Spaces, punctuation
    // and ASR span boundaries do not change identity; returned offsets use target text.
    function mapTextSelection(sourceText, start, end, targetText, useWordBoundaries) {
        var source = selectionCharacters(String(sourceText || ''));
        var target = selectionCharacters(String(targetText || ''));
        var charFrom = source.ends.findIndex(function (offset) { return offset > start; });
        var charTo = source.starts.findIndex(function (offset) { return offset >= end; });
        if (charTo < 0) charTo = source.chars.length;
        if (charFrom < 0 || charFrom >= charTo) return null;
        var mappedStart = charFrom, mappedEnd = charTo;
        var sourceKey = source.chars.join(''), targetKey = target.chars.join('');
        if (sourceKey !== targetKey) {
            // Keeping or inserting an entire, unique block preserves its identity even
            // when the block starts with a word repeated in the removed surroundings.
            if (useWordBoundaries) {
                var retainedAt = sourceKey.indexOf(targetKey);
                if (targetKey && retainedAt >= 0 && sourceKey.indexOf(targetKey, retainedAt + 1) < 0) {
                    retainedAt = Array.from(sourceKey.slice(0, retainedAt)).length;
                    if (charFrom < retainedAt || charTo > retainedAt + target.chars.length) return null;
                    return { start: target.starts[charFrom - retainedAt], end: target.ends[charTo - retainedAt - 1] };
                }
                var insertedAt = targetKey.indexOf(sourceKey);
                if (insertedAt >= 0 && targetKey.indexOf(sourceKey, insertedAt + 1) < 0) {
                    insertedAt = Array.from(targetKey.slice(0, insertedAt)).length;
                    return { start: target.starts[charFrom + insertedAt], end: target.ends[charTo + insertedAt - 1] };
                }
            }
            // Edited original sentences have word boundaries; concatenated ASR spans
            // may not. Both use the same alignment and require every selected unit.
            var sourceUnits = useWordBoundaries ? source.words.map(function (word) { return word.text; }) : source.chars;
            var targetUnits = useWordBoundaries ? target.words.map(function (word) { return word.text; }) : target.chars;
            var from = useWordBoundaries ? source.words.findIndex(function (word) { return word.end > charFrom; }) : charFrom;
            var to = useWordBoundaries ? source.words.findIndex(function (word) { return word.start >= charTo; }) : charTo;
            if (to < 0) to = sourceUnits.length;
            var selectedUnits = sourceUnits.slice(from, to);
            var lengths = new Uint32Array(targetUnits.length + 1);
            var positions = new Int32Array(lengths.length).fill(-1);
            var nextLengths = new Uint32Array(lengths.length);
            var nextPositions = new Int32Array(lengths.length);
            for (var i = 0; i < sourceUnits.length;) {
                var selected = i >= from && i < to;
                var block = selected && !useWordBoundaries;
                var width = block ? selectedUnits.length : 1;
                nextLengths[0] = 0;
                nextPositions[0] = i >= from ? -2 : -1;
                for (var j = 1; j < lengths.length; j += 1) {
                    var length = lengths[j];
                    var position = selected ? -2 : positions[j];
                    if (nextLengths[j - 1] > length) {
                        length = nextLengths[j - 1];
                        position = nextPositions[j - 1];
                    } else if (nextLengths[j - 1] === length && position !== nextPositions[j - 1]) {
                        position = -2;
                    }
                    // A selection is one intact block. Do not splice its letters into
                    // neighbouring ASR words (e.g. the t in "it" and the t in "there").
                    var matches = j >= width && (block
                        ? selectedUnits.every(function (unit, offset) { return unit === targetUnits[j - width + offset]; })
                        : sourceUnits[i] === targetUnits[j - 1]);
                    if (matches) {
                        var matchPosition = positions[j - width];
                        if (i === from) matchPosition = j - width;
                        else if (selected && (matchPosition < 0 || j - 1 !== matchPosition + i - from)) matchPosition = -2;
                        if (lengths[j - width] + width > length) {
                            length = lengths[j - width] + width;
                            position = matchPosition;
                        } else if (lengths[j - width] + width === length && position !== matchPosition) {
                            position = -2;
                        }
                    }
                    nextLengths[j] = length;
                    // -1: selection not reached; -2: an optimal alignment drops or
                    // moves selected units. Only a shared nonnegative start is safe.
                    nextPositions[j] = position;
                }
                [lengths, nextLengths] = [nextLengths, lengths];
                [positions, nextPositions] = [nextPositions, positions];
                i += width;
            }
            var unitPosition = positions[targetUnits.length];
            if (unitPosition < 0) return null;
            mappedStart = useWordBoundaries ? target.words[unitPosition].start + charFrom - source.words[from].start : unitPosition;
            mappedEnd = useWordBoundaries
                ? target.words[unitPosition + to - from - 1].start + charTo - source.words[to - 1].start
                : unitPosition + to - from;
        }
        return {
            start: target.starts[mappedStart],
            end: target.ends[mappedEnd - 1]
        };
    }

    function escapeMarkdownInline(value) {
        return String(value || '').replace(/([\\`*_[\]])/g, '\\$1');
    }

    function escapeMarkdownSourceName(value) {
        // DUFS 等上游有时会返回已经带 Markdown 反斜杠转义的文件名（例如 `\_`）。
        // 来源名先还原本播放器支持的已有转义，再统一转义一次，避免 `\_` 被
        // 重复编码成 `\\\_`，最终在滴答清单里留下可见反斜杠。兼容仅作用于
        // 来源文件名，字幕正文继续保留原有的逐字符转义语义。
        var normalized = String(value || '').replace(/\\([\\`*_[\]])/g, '$1');
        return escapeMarkdownInline(normalized);
    }

    function flattenContextLine(value) {
        return String(value || '').replace(/\s+/g, ' ').trim();
    }

    function findSelectionStart(sentence, selectedText, approximateStart) {
        var source = String(sentence || '').replace(/\u2019/g, "'");
        var selected = String(selectedText || '').replace(/\u2019/g, "'");
        if (!selected) {
            return -1;
        }

        var candidates = [];
        var fromIndex = 0;
        while (fromIndex <= source.length) {
            var index = source.indexOf(selected, fromIndex);
            if (index === -1) {
                break;
            }
            candidates.push(index);
            fromIndex = index + 1;
        }

        if (!candidates.length) {
            var lowerSource = source.toLowerCase();
            var lowerSelected = selected.toLowerCase();
            fromIndex = 0;
            while (fromIndex <= lowerSource.length) {
                var lowerIndex = lowerSource.indexOf(lowerSelected, fromIndex);
                if (lowerIndex === -1) {
                    break;
                }
                candidates.push(lowerIndex);
                fromIndex = lowerIndex + 1;
            }
        }

        if (!candidates.length) {
            return -1;
        }
        if (!Number.isFinite(approximateStart)) {
            return candidates[0];
        }
        return candidates.reduce(function (best, candidate) {
            return Math.abs(candidate - approximateStart) < Math.abs(best - approximateStart)
                ? candidate
                : best;
        }, candidates[0]);
    }

    function getCurrentLineSelection(sentence, selectedText, approximateStart) {
        var source = String(sentence || '').trim();
        var original = String(selectedText || '').replace(/\s+/g, ' ').trim();
        // Preserve a word-final elision mark; paired quotation marks remain punctuation.
        var suffix = /[A-Za-z]['’]$/.test(original) && !/^['‘’]/.test(original) ? original.slice(-1) : '';
        var selected = original.replace(WORD_EDGE_PUNCTUATION, '').trim() + suffix;
        // The dialog supplies an exact source slice. Trim punctuation inside that
        // confirmed occurrence; searching the sentence again could select another copy.
        var confirmed = selected && Number.isInteger(approximateStart) && approximateStart >= 0
            && source.slice(approximateStart, approximateStart + original.length) === original;
        var start = confirmed ? approximateStart + original.indexOf(selected)
            : findSelectionStart(source, selected, approximateStart);
        if (start < 0) {
            throw new Error('无法在当前字幕中定位选中的词条');
        }
        return { start: start, end: start + selected.length };
    }

    function formatCurrentLine(sentence, selectedText, approximateStart) {
        var source = String(sentence || '').trim();
        var selection = getCurrentLineSelection(source, selectedText, approximateStart);
        return escapeMarkdownInline(source.slice(0, selection.start))
            + '**'
            + escapeMarkdownInline(source.slice(selection.start, selection.end))
            + '**'
            + escapeMarkdownInline(source.slice(selection.end));
    }

    function buildNote(options) {
        options = options || {};
        var lines = Array.isArray(options.lines) ? options.lines : [];
        var currentIndex = Number(options.currentIndex);
        if (!Number.isInteger(currentIndex) || currentIndex < 0 || currentIndex >= lines.length) {
            throw new Error('当前字幕索引无效');
        }

        return buildNoteFromContext({
            videoName: options.videoName,
            previousLine: currentIndex > 0 ? lines[currentIndex - 1] : '',
            currentLine: lines[currentIndex],
            nextLine: currentIndex + 1 < lines.length ? lines[currentIndex + 1] : '',
            selectedText: options.selectedText,
            selectionStart: options.selectionStart
        });
    }

    function buildNoteFromContext(options) {
        options = options || {};
        var context = [];
        if (options.includePrevious !== false && String(options.previousLine || '').trim()) {
            context.push(escapeMarkdownInline(flattenContextLine(options.previousLine)));
        }
        context.push(flattenContextLine(formatCurrentLine(
            String(options.currentLine || ''),
            options.selectedText,
            Number(options.selectionStart)
        )));
        if (options.includeNext !== false && String(options.nextLine || '').trim()) {
            context.push(escapeMarkdownInline(flattenContextLine(options.nextLine)));
        }

        // 跨项目约定：欧路同步后端通过稳定的“**来源：**《”前缀识别播放器已排版的 Note。
        // 修改此前缀时，必须同步 eudic_auto_vocabulary_task_system/main.py
        // 的播放器 Note 识别规则及两个项目 README 中的说明。
        return '**来源：**《' + escapeMarkdownSourceName(String(options.videoName || '未知').trim() || '未知') + '》\n'
            + context.map(function (line) {
                return '> ' + line;
            }).join('\n');
    }

    function getFetch(fetchImpl) {
        var selectedFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
        if (!selectedFetch) {
            throw new EudicApiError('fetch_unavailable', '当前环境不支持网络请求');
        }
        return selectedFetch;
    }

    async function requestJson(path, authorization, options, fetchImpl) {
        var requestOptions = Object.assign({}, options || {});
        requestOptions.headers = Object.assign({
            'Authorization': String(authorization || '').trim(),
            'Accept': 'application/json'
        }, requestOptions.headers || {});
        if (requestOptions.body !== undefined) {
            requestOptions.headers['Content-Type'] = 'application/json';
        }

        var bodyByteLength = 0;
        if (typeof requestOptions.body === 'string') {
            bodyByteLength = typeof TextEncoder === 'function'
                ? new TextEncoder().encode(requestOptions.body).length
                : requestOptions.body.length;
        }
        // 长句内联音频会显著增大 Note 体积，超出 256KB 时按体积放宽写入超时（仍设上限）。
        var timeoutMs = bodyByteLength > 256 * 1024
            ? Math.min(300000, Math.max(20000, 25000 + bodyByteLength / 40))
            : 20000;
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, timeoutMs);
        var response, text;
        try {
            response = await getFetch(fetchImpl)(API_BASE_URL + path, Object.assign({}, requestOptions, { signal: controller.signal }));
            text = await response.text();
        } catch (error) {
            throw new EudicApiError('network_error', '无法连接欧路词典，请检查网络后重试');
        } finally {
            clearTimeout(timer);
        }

        var payload = null;
        try {
            payload = text ? JSON.parse(text) : null;
        } catch (error) {
            if (response.ok) {
                throw new EudicApiError('invalid_response', '欧路词典返回了无法识别的数据', response.status);
            }
        }

        if (!response.ok) {
            var code = response.status === 401
                ? 'authorization_failed'
                : (response.status === 403 ? 'rate_limited' : 'http_error');
            var message = code === 'authorization_failed'
                ? '欧路认证密钥无效或已失效'
                : (code === 'rate_limited'
                    ? '欧路词典请求过于频繁（触发接口限流），请稍后再试'
                    : '欧路词典请求失败（HTTP ' + response.status + '）');
            throw new EudicApiError(code, message, response.status);
        }
        return payload;
    }

    function isWordPayloadPresent(payload, requestedWord) {
        if (!payload) {
            return false;
        }
        var requested = normalizeWord(requestedWord);
        var candidate = Object.prototype.hasOwnProperty.call(payload, 'data') ? payload.data : payload;
        if (Array.isArray(candidate)) {
            return candidate.some(function (item) {
                return item && normalizeWord(item.word) === requested;
            });
        }
        return Boolean(candidate
            && typeof candidate === 'object'
            && typeof candidate.word === 'string'
            && normalizeWord(candidate.word) === requested);
    }

    async function validateAuthorization(authorization, fetchImpl) {
        if (!String(authorization || '').trim()) {
            throw new EudicApiError('authorization_missing', '请先输入欧路认证密钥');
        }
        await requestJson('/category?language=en', authorization, { method: 'GET' }, fetchImpl);
        return true;
    }

    async function getWord(authorization, word, fetchImpl) {
        var normalized = normalizeWord(word);
        var path = '/word?language=en&word=' + encodeURIComponent(normalized);
        try {
            var payload = await requestJson(path, authorization, { method: 'GET' }, fetchImpl);
            var data = payload && Object.prototype.hasOwnProperty.call(payload, 'data') ? payload.data : payload;
            if (!payload || (!Array.isArray(data) && data !== null && typeof data.word !== 'string')) {
                throw new EudicApiError('invalid_response', '欧路生词状态无法确认');
            }
            return isWordPayloadPresent(payload, normalized) ? payload : null;
        } catch (error) {
            if (error && error.status === 404) {
                return null;
            }
            throw error;
        }
    }

    async function saveNote(authorization, word, note, fetchImpl) {
        return requestJson('/note', authorization, {
            method: 'POST',
            body: JSON.stringify({
                language: 'en',
                word: normalizeWord(word),
                note: String(note || '')
            })
        }, fetchImpl);
    }

    async function addWord(authorization, word, fetchImpl) {
        return requestJson('/word', authorization, {
            method: 'POST',
            body: JSON.stringify({
                language: 'en',
                word: normalizeWord(word)
            })
        }, fetchImpl);
    }

    function isTransient(error) {
        return error && (['network_error', 'invalid_response', 'unconfirmed'].includes(error.code)
            || [408, 425, 429, 500, 502, 503, 504].includes(error.status));
    }

    async function withRetries(action) {
        for (var attempt = 0; ; attempt++) {
            try { return await action(); }
            catch (error) {
                if (attempt >= 2 || !isTransient(error)) throw error;
                await new Promise(function (resolve) { setTimeout(resolve, 300 * (attempt + 1)); });
            }
        }
    }

    function normalizeNote(text) {
        return text.replace(/\r\n?/g, '\n').replace(/&(?:nbsp|#0*160|#x0*a0);|\u00a0/gi, ' ').trim();
    }

    // 欧路回读的 meta files 中，meta.comment 内会再存一份笔记字符串（包含 } 与 -->）。
    // 按字符串转义感知的平衡大括号扫描 JSON 边界，避免非贪婪正则提前截断 JSON。
    function extractMetaFilesBlock(text) {
        var prefixMatch = /^<!--meta files(?=\s|$)/.exec(text);
        if (!prefixMatch) return null;
        var index = prefixMatch[0].length;
        while (index < text.length && /\s/.test(text.charAt(index))) index += 1;
        if (text.charAt(index) !== '{') return null;
        var start = index, depth = 0, inString = false, escaped = false;
        for (; index < text.length; index += 1) {
            var ch = text.charAt(index);
            if (inString) {
                if (escaped) escaped = false;
                else if (ch === '\\') escaped = true;
                else if (ch === '"') inString = false;
            } else if (ch === '"') {
                inString = true;
            } else if (ch === '{') {
                depth += 1;
            } else if (ch === '}') {
                depth -= 1;
                if (depth === 0) {
                    index += 1;
                    while (index < text.length && /\s/.test(text.charAt(index))) index += 1;
                    if (text.slice(index, index + 3) !== '-->') return null;
                    return { jsonText: text.slice(start, index), body: text.slice(index + 3) };
                }
            }
        }
        return null;
    }

    var INLINE_AUDIO_TAG_PATTERN = /(?:<p[^>]*>[ \t\r\n]*)?<audio\b[^>]*?(?:\/>(?:[ \t\r\n]*<\/p>)?|>(?:(?!<\/?audio\b)[\s\S])*?<\/audio\s*>[ \t\r\n]*(?:<\/p>)?)(?:[ \t]*(?:\r?\n))?/gi;

    function stripInlineAudios(bodyText) {
        var audioBase64 = [];
        var cleaned = String(bodyText || '').replace(INLINE_AUDIO_TAG_PATTERN, function (fullTag) {
            var srcMatch = /\bsrc\s*=\s*"([^"]*)"/i.exec(fullTag) || /\bsrc\s*=\s*'([^']*)'/i.exec(fullTag);
            var source = srcMatch ? srcMatch[1].trim() : '';
            if (!source.toLowerCase().startsWith('data:audio/')) {
                return fullTag;
            }
            var commaIndex = source.indexOf(',');
            var encoded = (commaIndex >= 0 ? source.slice(commaIndex + 1) : '').replace(/\s+/g, '');
            if (encoded) audioBase64.push(encoded);
            return '';
        });
        return { text: cleaned, audioSources: audioBase64 };
    }

    function noteContentForMatch(rawNote) {
        var raw = String(rawNote || '').replace(/\r\n?/g, '\n').trim();
        var imageCount = 0;
        if (raw.startsWith('<!--meta files')) {
            var metadata = extractMetaFilesBlock(raw);
            var fields = null;
            try { fields = metadata && JSON.parse(metadata.jsonText); } catch (error) { }
            if (!metadata || !fields || (fields.image_list != null && !Array.isArray(fields.image_list))) {
                throw new EudicApiError('invalid_response', '欧路笔记的图片信息无法核对');
            }
            imageCount = fields.image_list ? fields.image_list.length : 0;
            raw = metadata.body;
        }
        var strippedAudio = stripInlineAudios(raw);
        raw = strippedAudio.text.replace(/<img\b[^>]*>/gi, function () {
            imageCount += 1;
            return '';
        });
        return { text: normalizeNote(raw), imageCount: imageCount, audioSources: strippedAudio.audioSources };
    }

    async function noteMatches(authorization, word, note, fetchImpl) {
        var payload;
        try {
            payload = await requestJson('/note?language=en&word=' + encodeURIComponent(word), authorization, { method: 'GET' }, fetchImpl);
        } catch (error) {
            if (error.status === 404) return false;
            throw error;
        }
        if (!payload || !Object.prototype.hasOwnProperty.call(payload, 'data')) {
            throw new EudicApiError('invalid_response', '无法确认欧路笔记的内容');
        }
        if (payload.data === null) return false;
        if (typeof payload.data !== 'object' || Array.isArray(payload.data) || (payload.data.note != null && typeof payload.data.note !== 'string')) {
            throw new EudicApiError('invalid_response', '欧路笔记的格式无法识别');
        }
        var expected = noteContentForMatch(note);
        var actual = noteContentForMatch(payload.data.note || '');
        // The server may move inline images into image_list or normalize their
        // serialization. Confirm text and image presence, and verify inline audio bytes.
        var audioConfirmed = expected.audioSources.every(function (encoded) {
            return actual.audioSources.indexOf(encoded) !== -1;
        });
        return actual.text === expected.text && actual.imageCount >= expected.imageCount && audioConfirmed;
    }

    async function ensureWritten(check, write, label, checkFirst) {
        return withRetries(async function () {
            if (checkFirst && await check()) return;
            // If the read fails after this write, retry the read before sending another write.
            checkFirst = true;
            try { await write(); }
            catch (error) {
                if (!isTransient(error)) throw error;
            }
            if (await check()) return;
            checkFirst = false;
            throw new EudicApiError('unconfirmed', label + '尚未通过欧路回读确认');
        });
    }

    function normalizeAudioDataUrl(value) {
        var match = /^data:(audio\/[a-z0-9.+-]+)(?:;[a-z0-9=._-]+)*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(value || '').trim());
        if (!match) return null;
        var base64 = match[2].replace(/\s+/g, '');
        if (!base64 || base64.length < 4 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
            return null;
        }
        return 'data:' + match[1].toLowerCase() + ';base64,' + base64;
    }

    async function buildMediaNote(note, image, audioDataUrl) {
        var imageTag = '', audioTag = '';
        if (image) {
            if (!image.size || image.type !== 'image/jpeg') {
                throw new EudicApiError('invalid_image', '截图格式无效，请重试截图');
            }
            var bytes = new Uint8Array(await image.arrayBuffer());
            var binary = '';
            for (var offset = 0; offset < bytes.length; offset += 8192) {
                binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 8192));
            }
            imageTag = '<img src="data:' + image.type + ';base64,' + btoa(binary) + '" alt="视频画面">';
        }
        if (audioDataUrl) {
            var normalizedAudio = normalizeAudioDataUrl(audioDataUrl);
            if (!normalizedAudio) {
                throw new EudicApiError('invalid_audio', '音频格式无效，请重试音频');
            }
            audioTag = '<p><audio controls src="' + normalizedAudio + '"></audio></p>';
        }
        var text = (imageTag || audioTag)
            ? String(note || '').trim().replace(/&/g, '&amp;').replace(/</g, '&lt;')
            : String(note || '');
        return [text, imageTag, audioTag].filter(Boolean).join('\n');
    }

    async function submitWord(options) {
        options = options || {};
        var authorization = String(options.authorization || '').trim();
        var word = normalizeWord(options.word);
        if (!authorization) {
            throw new EudicApiError('authorization_missing', '请先配置欧路认证密钥');
        }
        if (!isSupportedWord(word)) {
            throw new EudicApiError('invalid_word', '请选择完整的英文单词或词组');
        }

        var state = options.attemptState || {};
        var checkWord = function () { return getWord(authorization, word, options.fetchImpl); };
        var existingWord = await withRetries(checkWord);
        if (existingWord) return { status: 'duplicate', word: word };
        var image = options.getImage ? await options.getImage() : null;
        var audioDataUrl = options.getAudio ? await options.getAudio() : null;
        var note = await buildMediaNote(options.note, image, audioDataUrl);
        var sameDraft = state.word === word && state.note === note;
        var noteConfirmed = sameDraft && state.noteConfirmed;
        Object.assign(state, { noteConfirmed: noteConfirmed, word: word, note: note });
        if (note.trim() && !noteConfirmed) {
            await ensureWritten(
                function () { return noteMatches(authorization, word, note, options.fetchImpl); },
                function () { return saveNote(authorization, word, note, options.fetchImpl); },
                '笔记', sameDraft
            );
            state.noteConfirmed = true;
        }
        try {
            await ensureWritten(checkWord, function () { return addWord(authorization, word, options.fetchImpl); }, '生词');
        } catch (error) {
            error.noteSaved = state.noteConfirmed;
            throw error;
        }
        return { status: 'created', word: word };
    }

    return {
        API_BASE_URL: API_BASE_URL,
        EudicApiError: EudicApiError,
        maskAuthorization: maskAuthorization,
        normalizeSelectedTerm: normalizeSelectedTerm,
        normalizeWord: normalizeWord,
        isSupportedWord: isSupportedWord,
        expandSelectionToWordBoundaries: expandSelectionToWordBoundaries,
        mapTextSelection: mapTextSelection,
        findSelectionStart: findSelectionStart,
        getCurrentLineSelection: getCurrentLineSelection,
        formatCurrentLine: formatCurrentLine,
        buildNote: buildNote,
        buildNoteFromContext: buildNoteFromContext,
        buildMediaNote: buildMediaNote,
        noteContentForMatch: noteContentForMatch,
        normalizeContextLine: flattenContextLine,
        isWordPayloadPresent: isWordPayloadPresent,
        validateAuthorization: validateAuthorization,
        getWord: getWord,
        saveNote: saveNote,
        addWord: addWord,
        submitWord: submitWord
    };
});
