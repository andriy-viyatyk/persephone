/**
 * Text encoding detection and conversion utilities.
 *
 * Extracted from fs.ts for use by ContentPipe. Handles BOM detection,
 * jschardet-based encoding detection, and iconv-lite encoding/decoding.
 */

import { isWindows } from "../../../shared/platform";

const iconv = require("iconv-lite");
const jschardet = require("jschardet");

export type CodecDiagnostic = (kind: "provided" | "detected" | "encode", encoding: string, error: unknown) => void;

export interface DecodedText {
    content: string;
    encoding: string;
    /** False when bytes that are not text in `encoding` were replaced by U+FFFD: a save would change them. */
    exact: boolean;
}

type Decoded = Omit<DecodedText, "exact">;

const LARGE_FILE_THRESHOLD = 20 * 1024 * 1024; // 20MB
/** Bytes of non-ASCII lines that a large file's encoding is detected from, and how far a line is followed. */
const LARGE_SAMPLE_BYTES = 1024 * 1024;
const LARGE_SAMPLE_LINE_REACH = 256;
/**
 * Lowest jschardet confidence we trust. jschardet 4 scores correct single-byte answers low
 * (Cyrillic windows-1251 text 0.11–0.43, German windows-1252 0.06), while UTF-8 and ASCII score
 * 0.8–1.0. Noise such as `cp720@0.03` on an ASCII file with one `©` stays below it.
 */
const DETECTION_MIN_CONFIDENCE = 0.05;

/**
 * Normalize a locale charset only when it names a supported legacy codec.
 * Arbitrary iconv codecs are intentionally excluded because locale strings are only a hint.
 */
function normalizeLegacyLocaleCharset(charset: string): string | undefined {
    const normalized = charset.toLowerCase().replace(/[^a-z0-9]/g, "");

    if (/^cp\d+$/.test(normalized)) {
        if (!iconv.encodingExists(normalized)) return undefined;
        const encoding = normalized === "cp1251" ? "windows-1251" : normalized;
        return iconv.encodingExists(encoding) ? encoding : undefined;
    }
    if (/^windows\d+$/.test(normalized)) {
        const encoding = normalized.replace(/^windows/, "windows-");
        return iconv.encodingExists(encoding) ? encoding : undefined;
    }
    if (/^iso8859\d+$/.test(normalized)) {
        const encoding = normalized.replace(/^iso8859/, "iso-8859-");
        return iconv.encodingExists(encoding) ? encoding : undefined;
    }
    if (normalized === "koi8r" || normalized === "koi8u") {
        if (!iconv.encodingExists(normalized)) return undefined;
        const encoding = normalized === "koi8r" ? "koi8-r" : "koi8-u";
        return iconv.encodingExists(encoding) ? encoding : undefined;
    }

    return undefined;
}

/** Select the last-resort codec from the host platform and inherited locale environment. */
function defaultTextEncoding(): string {
    if (isWindows) return "windows-1251";

    const locale = [process.env.LC_ALL, process.env.LC_CTYPE, process.env.LANG]
        .find((value) => value?.trim());
    if (!locale) return "utf-8";

    const normalizedLocale = locale.trim();
    if (/^(?:c|posix)$/i.test(normalizedLocale)) return "utf-8";

    const localeParts = normalizedLocale.match(/^[a-z0-9_-]+\.([^.@\s]+)(?:@[a-z0-9_-]+)?$/i);
    if (!localeParts) return "utf-8";

    return normalizeLegacyLocaleCharset(localeParts[1]) ?? "utf-8";
}

/**
 * An encrypted document stored as ASCII. Its Base64 is random, and jschardet reads about 1% of such
 * files as UTF-7, so cipher text is never guessed at and never decoded with a remembered guess.
 */
function isAsciiCipherText(buffer: Buffer): boolean {
    return buffer.subarray(0, 5).toString("latin1") === "ENC-v"
        && /^ENC-v\d+:[A-Za-z0-9+/=\s]*$/.test(buffer.toString("latin1"));
}

/** The lines of `buffer` that hold a byte >= 0x80, up to `LARGE_SAMPLE_BYTES`. */
function nonAsciiSample(buffer: Buffer): Buffer {
    const segments: Buffer[] = [];
    let size = 0;
    let from = 0;
    for (let i = 0; i < buffer.length && size < LARGE_SAMPLE_BYTES; i++) {
        if (buffer[i] < 0x80) continue;
        let start = i;
        const min = Math.max(from, i - LARGE_SAMPLE_LINE_REACH);
        while (start > min && buffer[start - 1] !== 0x0a) start--;
        let end = i + 1;
        const max = Math.min(buffer.length, i + LARGE_SAMPLE_LINE_REACH);
        while (end < max && buffer[end - 1] !== 0x0a) end++;
        const segment = buffer.subarray(start, end);
        segments.push(segment);
        size += segment.length;
        from = end;
        i = end - 1;
    }
    return Buffer.concat(segments);
}

/** More valid non-ASCII characters than replacement characters: UTF-8 with a few damaged bytes. */
function looksLikeDamagedUtf8(sample: Buffer): boolean {
    let valid = 0;
    let replaced = 0;
    for (const char of sample.toString("utf-8")) {
        if (char === "\ufffd") replaced++;
        else if (char > "\x7f") valid++;
    }
    return valid > replaced;
}

/** Above the threshold detection reads a sample of the non-ASCII lines, so its cost stays bounded. */
function decodeLarge(buffer: Buffer, encoding?: string, diagnostic?: CodecDiagnostic): Decoded {
    if (isAsciiCipherText(buffer)) return { content: buffer.toString("latin1"), encoding: "utf-8" };

    // A remembered UTF-8 takes the strict check below: on invalid data it could never be exact.
    if (encoding && !/^utf-?8$/i.test(encoding)) {
        try {
            return { content: iconv.decode(buffer, encoding), encoding };
        } catch (error) {
            diagnostic?.("provided", encoding, error);
        }
    }

    try {
        return { content: new TextDecoder("utf-8", { fatal: true }).decode(buffer), encoding: "utf-8" };
    } catch { /* not UTF-8 */ }

    const sample = nonAsciiSample(buffer);
    if (looksLikeDamagedUtf8(sample)) return { content: buffer.toString("utf-8"), encoding: "utf-8" };

    const detected = jschardet.detect(sample);
    if (detected && detected.encoding && detected.confidence > DETECTION_MIN_CONFIDENCE) {
        try {
            let detectedEncoding = detected.encoding.toLowerCase();
            if (detectedEncoding === "ascii") detectedEncoding = "utf-8";
            return { content: iconv.decode(buffer, detectedEncoding), encoding: detectedEncoding };
        } catch (error) {
            diagnostic?.("detected", detected.encoding, error);
        }
    }

    const fallback = defaultTextEncoding();
    return { content: iconv.decode(buffer, fallback), encoding: fallback };
}

/**
 * The encoding to decode with when `remembered` comes from an earlier read (not from a caller who asked for
 * it): a legacy codec gives way to UTF-8 text with non-ASCII characters, because the file was converted.
 */
export function rememberedEncoding(buffer: Buffer, remembered: string | undefined): string | undefined {
    if (!remembered || /^utf-?(8|16|32)/i.test(remembered)) return remembered;
    const { isAscii, isUtf8 } = require("buffer") as typeof import("buffer");
    return !isAscii(buffer) && isUtf8(buffer) ? "utf-8" : remembered;
}

/**
 * Decode a binary buffer to string with automatic encoding detection.
 *
 * Detection order:
 * 1. BOM (UTF-8-BOM, UTF-16LE, UTF-16BE) — O(1)
 * 2. ASCII cipher text is UTF-8, whatever the override says
 * 3. Explicit encoding override (if provided; above 20MB a UTF-8 override is checked like no override)
 * 4. Above 20MB: strict UTF-8, then damaged UTF-8, then detection on a sample of the non-ASCII lines
 * 5. jschardet detection (above DETECTION_MIN_CONFIDENCE)
 * 6. UTF-8 without replacement characters
 * 7. Fallback: Windows-1251 on Windows; supported legacy charset from locale elsewhere, else UTF-8
 */
export function decodeBuffer(buffer: Buffer, encoding?: string, diagnostic?: CodecDiagnostic): DecodedText {
    const decoded = decodeText(buffer, encoding, diagnostic);
    // A real U+FFFD in the file encodes back to the same bytes.
    const exact = !decoded.content.includes("\ufffd")
        || encodeString(decoded.content, decoded.encoding).equals(buffer);
    return { ...decoded, exact };
}

function decodeText(buffer: Buffer, encoding?: string, diagnostic?: CodecDiagnostic): Decoded {
    // BOM detection
    if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
        return { content: buffer.slice(3).toString("utf-8"), encoding: "utf-8-bom" };
    }
    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
        return { content: iconv.decode(buffer.slice(2), "utf16le"), encoding: "utf-16le" };
    }
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
        return { content: iconv.decode(buffer.slice(2), "utf16be"), encoding: "utf-16be" };
    }

    if (buffer.length > LARGE_FILE_THRESHOLD) return decodeLarge(buffer, encoding, diagnostic);

    if (isAsciiCipherText(buffer)) {
        return { content: buffer.toString("latin1"), encoding: "utf-8" };
    }

    // Explicit encoding override
    if (encoding) {
        try {
            return { content: iconv.decode(buffer, encoding), encoding };
        } catch (error) {
            diagnostic?.("provided", encoding, error);
            // Fall through to auto-detection
        }
    }

    // jschardet detection
    const detected = jschardet.detect(buffer);
    if (detected && detected.encoding && detected.confidence > DETECTION_MIN_CONFIDENCE) {
        try {
            let detectedEncoding = detected.encoding.toLowerCase();
            if (detectedEncoding === "ascii") {
                detectedEncoding = "utf-8";
            }
            return { content: iconv.decode(buffer, detectedEncoding), encoding: detectedEncoding };
        } catch (error) {
            diagnostic?.("detected", detected.encoding, error);
            // Fall through
        }
    }

    // UTF-8 without replacement characters
    try {
        const utf8Text = buffer.toString("utf-8");
        if (!utf8Text.includes("\ufffd")) {
            return { content: utf8Text, encoding: "utf-8" };
        }
    } catch {
        // Fall through
    }

    // Final fallback
    const fallback = defaultTextEncoding();
    return { content: iconv.decode(buffer, fallback), encoding: fallback };
}

/**
 * Encode a string into a binary buffer with the specified encoding.
 * Includes BOM for UTF-8-BOM, UTF-16LE, UTF-16BE.
 */
export function encodeString(content: string, encoding?: string, diagnostic?: CodecDiagnostic): Buffer {
    const enc = encoding?.toLowerCase() || "utf-8";

    if (enc === "utf-8" || enc === "utf8") {
        return Buffer.from(content, "utf-8");
    } else if (enc === "utf-8-bom" || enc === "utf8bom") {
        const bom = Buffer.from([0xef, 0xbb, 0xbf]);
        return Buffer.concat([bom, Buffer.from(content, "utf-8")]);
    } else if (enc === "utf-16le" || enc === "utf16le") {
        const bom = Buffer.from([0xff, 0xfe]);
        return Buffer.concat([bom, iconv.encode(content, "utf16le")]);
    } else if (enc === "utf-16be" || enc === "utf16be") {
        const bom = Buffer.from([0xfe, 0xff]);
        return Buffer.concat([bom, iconv.encode(content, "utf16be")]);
    } else {
        try {
            return iconv.encode(content, enc);
        } catch (error) {
            diagnostic?.("encode", enc, error);
            return Buffer.from(content, "utf-8");
        }
    }
}

/**
 * Decode a draft written by 5.0.25 or earlier. Such drafts are UTF-8 in most cases (also for non-UTF-8 sources
 * and archive entries); after a restart, rename or Save As some were written in the source encoding.
 */
export function decodeLegacyDraft(buffer: Buffer, sourceEncoding?: string): string {
    const source = sourceEncoding?.toLowerCase();
    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
        // BOM-less UTF-16 is often valid UTF-8 full of NUL characters.
        if (!(source?.startsWith("utf-16") && text.includes("\0"))) return text;
    } catch { /* not UTF-8 */ }
    const hasUtf16Bom = buffer.length >= 2
        && ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff));
    if (!hasUtf16Bom && source && iconv.encodingExists(source)) return iconv.decode(buffer, source);
    return decodeBuffer(buffer).content;
}

/** False when saving `content` in `encoding` would change characters. */
export function canEncode(content: string, encoding?: string): boolean {
    const enc = encoding?.toLowerCase() || "utf-8";
    if (/^utf-?(8|16|32)/.test(enc)) return true;
    try {
        return iconv.decode(iconv.encode(content, enc), enc, { stripBOM: false }) === content;
    } catch {
        return true; // `encodeString` writes UTF-8 for an unknown codec.
    }
}
