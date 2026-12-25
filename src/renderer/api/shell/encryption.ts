import type { MessageKey } from "../../../shared/i18n/en";
import { englishMessage } from "../../../shared/i18n/t";
import type { IEncryptionService } from "../types/shell";

const algorithm = {
    name: "AES-GCM",
    length: 256,
};

const VERSION_PREFIX = /^ENC-v(\d+):/;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

interface EncryptionFormat {
    /** Not in the text: a changed file could name a count that blocks the app, or a low one. */
    iterations: number;
    /** Set for a format that has no salt in the text. */
    fixedSalt?: string;
    /** The prefix is the additional data of AES-GCM. */
    authenticatesPrefix: boolean;
}

export type DecryptionMessageKey = Extract<MessageKey,
    "editors.decryptWrongPassword" | "editors.decryptDamaged" | "editors.decryptNewerVersion">;

/** Why a text did not decrypt. The message is English (scripts, agents); the UI shows `t(messageKey)`. */
export class DecryptionError extends Error {
    constructor(readonly messageKey: DecryptionMessageKey) {
        super(englishMessage(messageKey));
        this.name = "DecryptionError";
    }
}

/** Never change a format: files on disk depend on it. */
const FORMAT_V1: EncryptionFormat =
    { iterations: 100_000, fixedSalt: "saltgggdd@#4d;lj)(hnl23674UU", authenticatesPrefix: false };
const FORMAT_V2: EncryptionFormat = { iterations: 600_000, authenticatesPrefix: true };

/** Version -> reader. */
const FORMATS: Record<number, EncryptionFormat | undefined> = { 1: FORMAT_V1, 2: FORMAT_V2 };

/** The only format that is written is `FORMAT_V2`. */
const WRITE_PREFIX = "ENC-v002:";

function encryptionVersion(content: string): number | undefined {
    const match = content.match(VERSION_PREFIX);
    if (match) {
        return parseInt(match[1], 10);
    }
    return undefined;
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
    const keyMaterial = await crypto.subtle.importKey(
        "raw", new TextEncoder().encode(password), { name: "PBKDF2" }, false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
        keyMaterial, algorithm, false, ["encrypt", "decrypt"]);
}

/** `prefix` is the text's own, so a changed version number never decrypts. */
function cipherParameters(format: EncryptionFormat, prefix: string, iv: Uint8Array<ArrayBuffer>): AesGcmParams {
    return format.authenticatesPrefix
        ? { name: algorithm.name, iv, additionalData: new TextEncoder().encode(prefix) }
        : { name: algorithm.name, iv };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
    const u8Array = new Uint8Array(buffer);
    const binary = u8Array.reduce((acc, i) => {
        const char = String.fromCharCode(i);
        return acc + char;
    }, "");
    return btoa(binary);
}

async function encryptText(text: string, password: string): Promise<string> {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
    const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
    const key = await deriveKey(password, salt, FORMAT_V2.iterations);
    const encrypted = await crypto.subtle.encrypt(
        cipherParameters(FORMAT_V2, WRITE_PREFIX, iv), key, new TextEncoder().encode(text));

    const combined = new Uint8Array(SALT_LENGTH + IV_LENGTH + encrypted.byteLength);
    combined.set(salt, 0);
    combined.set(iv, SALT_LENGTH);
    combined.set(new Uint8Array(encrypted), SALT_LENGTH + IV_LENGTH);
    return WRITE_PREFIX + arrayBufferToBase64(combined.buffer);
}

/** Accepts whitespace inside the Base64, as `atob` does. `undefined`: not Base64. */
function decodeBase64(data: string): Uint8Array<ArrayBuffer> | undefined {
    try {
        return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    } catch {
        return undefined;
    }
}

async function decryptText(encryptedText: string, password: string): Promise<string> {
    const match = encryptedText.match(VERSION_PREFIX);
    if (!match) throw new Error("Text is not encrypted");
    const format = FORMATS[parseInt(match[1], 10)];
    if (!format) throw new DecryptionError("editors.decryptNewerVersion");

    const saltLength = format.fixedSalt === undefined ? SALT_LENGTH : 0;
    const combined = decodeBase64(encryptedText.substring(match[0].length));
    if (!combined || combined.length < saltLength + IV_LENGTH + TAG_LENGTH) {
        throw new DecryptionError("editors.decryptDamaged");
    }
    const salt = format.fixedSalt === undefined
        ? combined.slice(0, saltLength)
        : new TextEncoder().encode(format.fixedSalt);
    const iv = combined.slice(saltLength, saltLength + IV_LENGTH);
    const key = await deriveKey(password, salt, format.iterations);
    try {
        const decrypted = await crypto.subtle.decrypt(
            cipherParameters(format, match[0], iv), key, combined.slice(saltLength + IV_LENGTH));
        return new TextDecoder().decode(decrypted);
    } catch (error) {
        // AES-GCM cannot tell a wrong password from changed bytes.
        if ((error as DOMException).name !== "OperationError") throw error;
        throw new DecryptionError("editors.decryptWrongPassword");
    }
}

class EncryptionService implements IEncryptionService {
    async encrypt(text: string, password: string): Promise<string> {
        return encryptText(text, password);
    }

    async decrypt(encryptedText: string, password: string): Promise<string> {
        return decryptText(encryptedText, password);
    }

    isEncrypted(text: string): boolean {
        const version = text ? encryptionVersion(text) : undefined;
        return version !== undefined && version > 0;
    }
}

export const encryption = new EncryptionService();
