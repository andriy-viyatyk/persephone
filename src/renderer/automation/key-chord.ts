/**
 * Key names for browser automation: the key table, modifier bits and the one parser of key texts.
 *
 * Key layout derived from Playwright's USKeyboardLayout
 * (Apache 2.0, originally from Puppeteer/Google).
 */

export interface KeyDefinition {
    key: string;
    keyCode: number;
    code: string;
    text?: string;
    unmodifiedText?: string;
    location?: number;
    /** Electron `sendInputEvent` key code; `null` when Electron cannot express the key. */
    accelerator?: string | null;
}

export type ModifierName = "Alt" | "Control" | "Meta" | "Shift";

export interface KeyChord {
    modifiers: ModifierName[];
    /** A key id that `keyDefinition` accepts. */
    key: string;
}

export const MODIFIER_BITS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

const KEY_DEFINITIONS: Record<string, KeyDefinition> = {
    // Function keys
    "Escape":    { key: "Escape", keyCode: 27, code: "Escape" },
    "F1":        { key: "F1", keyCode: 112, code: "F1" },
    "F2":        { key: "F2", keyCode: 113, code: "F2" },
    "F3":        { key: "F3", keyCode: 114, code: "F3" },
    "F4":        { key: "F4", keyCode: 115, code: "F4" },
    "F5":        { key: "F5", keyCode: 116, code: "F5" },
    "F6":        { key: "F6", keyCode: 117, code: "F6" },
    "F7":        { key: "F7", keyCode: 118, code: "F7" },
    "F8":        { key: "F8", keyCode: 119, code: "F8" },
    "F9":        { key: "F9", keyCode: 120, code: "F9" },
    "F10":       { key: "F10", keyCode: 121, code: "F10" },
    "F11":       { key: "F11", keyCode: 122, code: "F11" },
    "F12":       { key: "F12", keyCode: 123, code: "F12" },

    // Control keys
    "Backspace": { key: "Backspace", keyCode: 8, code: "Backspace" },
    "Tab":       { key: "Tab", keyCode: 9, code: "Tab" },
    "Enter":     { key: "Enter", keyCode: 13, code: "Enter", text: "\r" },
    " ":         { key: " ", keyCode: 32, code: "Space", text: " ", accelerator: "Space" },
    "Delete":    { key: "Delete", keyCode: 46, code: "Delete" },
    "Insert":    { key: "Insert", keyCode: 45, code: "Insert" },

    // Navigation
    "Home":      { key: "Home", keyCode: 36, code: "Home" },
    "End":       { key: "End", keyCode: 35, code: "End" },
    "PageUp":    { key: "PageUp", keyCode: 33, code: "PageUp" },
    "PageDown":  { key: "PageDown", keyCode: 34, code: "PageDown" },
    "ArrowLeft": { key: "ArrowLeft", keyCode: 37, code: "ArrowLeft", accelerator: "Left" },
    "ArrowUp":   { key: "ArrowUp", keyCode: 38, code: "ArrowUp", accelerator: "Up" },
    "ArrowRight":{ key: "ArrowRight", keyCode: 39, code: "ArrowRight", accelerator: "Right" },
    "ArrowDown": { key: "ArrowDown", keyCode: 40, code: "ArrowDown", accelerator: "Down" },

    // Modifiers
    "Shift":     { key: "Shift", keyCode: 16, code: "ShiftLeft", location: 1 },
    "Control":   { key: "Control", keyCode: 17, code: "ControlLeft", location: 1 },
    "Alt":       { key: "Alt", keyCode: 18, code: "AltLeft", location: 1 },
    "Meta":      { key: "Meta", keyCode: 91, code: "MetaLeft", location: 1 },

    // Locks and system keys
    "CapsLock":    { key: "CapsLock", keyCode: 20, code: "CapsLock", accelerator: "Capslock" },
    "NumLock":     { key: "NumLock", keyCode: 144, code: "NumLock", accelerator: "Numlock" },
    "ScrollLock":  { key: "ScrollLock", keyCode: 145, code: "ScrollLock", accelerator: "Scrolllock" },
    "Pause":       { key: "Pause", keyCode: 19, code: "Pause", accelerator: null },
    "PrintScreen": { key: "PrintScreen", keyCode: 44, code: "PrintScreen" },

    // Media keys
    "AudioVolumeUp":      { key: "AudioVolumeUp", keyCode: 175, code: "AudioVolumeUp", accelerator: "VolumeUp" },
    "AudioVolumeDown":    { key: "AudioVolumeDown", keyCode: 174, code: "AudioVolumeDown", accelerator: "VolumeDown" },
    "AudioVolumeMute":    { key: "AudioVolumeMute", keyCode: 173, code: "AudioVolumeMute", accelerator: "VolumeMute" },
    "MediaPlayPause":     { key: "MediaPlayPause", keyCode: 179, code: "MediaPlayPause" },
    "MediaTrackNext":     { key: "MediaTrackNext", keyCode: 176, code: "MediaTrackNext", accelerator: "MediaNextTrack" },
    "MediaTrackPrevious": { key: "MediaTrackPrevious", keyCode: 177, code: "MediaTrackPrevious", accelerator: "MediaPreviousTrack" },
    "MediaStop":          { key: "MediaStop", keyCode: 178, code: "MediaStop" },
};

// Generate a-z and A-Z
for (let i = 0; i < 26; i++) {
    const lower = String.fromCharCode(97 + i);
    const upper = String.fromCharCode(65 + i);
    const code = `Key${upper}`;
    const keyCode = 65 + i;
    KEY_DEFINITIONS[lower] = { key: lower, keyCode, code, text: lower };
    KEY_DEFINITIONS[upper] = { key: upper, keyCode, code, text: upper };
}

// Generate 0-9, F13-F24 and the number pad
for (let i = 0; i < 10; i++) {
    const d = String(i);
    KEY_DEFINITIONS[d] = { key: d, keyCode: 48 + i, code: `Digit${d}`, text: d };
    KEY_DEFINITIONS[`num${d}`] = { key: d, keyCode: 96 + i, code: `Numpad${d}`, text: d, location: 3 };
}
for (let i = 13; i <= 24; i++) {
    KEY_DEFINITIONS[`F${i}`] = { key: `F${i}`, keyCode: 111 + i, code: `F${i}` };
}
const NUMPAD_OPERATORS: Array<[string, string, number, string]> = [
    ["numadd", "+", 107, "NumpadAdd"], ["numsub", "-", 109, "NumpadSubtract"],
    ["nummult", "*", 106, "NumpadMultiply"], ["numdiv", "/", 111, "NumpadDivide"],
    ["numdec", ".", 110, "NumpadDecimal"],
];
for (const [id, key, keyCode, code] of NUMPAD_OPERATORS) {
    KEY_DEFINITIONS[id] = { key, keyCode, code, text: key, location: 3 };
}

// DOM key names with no virtual key code: the page sees `key` only.
for (const name of [
    "ContextMenu", "Help", "Clear", "Cancel", "AltGraph", "BrowserBack", "BrowserForward", "BrowserRefresh",
    "BrowserStop", "BrowserSearch", "BrowserFavorites", "BrowserHome", "Copy", "Cut", "Paste", "Undo", "Redo", "Find",
    "ZoomIn", "ZoomOut", "Power", "Execute", "Select",
]) {
    KEY_DEFINITIONS[name] = { key: name, keyCode: 0, code: "", accelerator: name === "AltGraph" ? "AltGr" : null };
}

// Common punctuation
const PUNCTUATION: Array<[string, number, string]> = [
    [";", 186, "Semicolon"], ["=", 187, "Equal"], [",", 188, "Comma"],
    ["-", 189, "Minus"], [".", 190, "Period"], ["/", 191, "Slash"],
    ["`", 192, "Backquote"], ["[", 219, "BracketLeft"],
    ["\\", 220, "Backslash"], ["]", 221, "BracketRight"],
    ["'", 222, "Quote"],
];
for (const [key, keyCode, code] of PUNCTUATION) {
    KEY_DEFINITIONS[key] = { key, keyCode, code, text: key };
}

// US layout: the character that Shift makes of a key, and the key that makes a character.
const SHIFTED_CHARACTERS = "~!@#$%^&*()_+{}|:\"<>?";
const UNSHIFTED_KEYS = "`1234567890-=[]\\;',./";
const SHIFTED_US = new Map([...SHIFTED_CHARACTERS].map((character, index) => [character, UNSHIFTED_KEYS[index]]));
const SHIFT_OF_KEY = new Map([...SHIFTED_US].map(([character, key]) => [key, character]));

const MODIFIER_NAMES = new Map<string, ModifierName>([
    ["control", "Control"], ["ctrl", "Control"], ["controlormeta", "Control"], ["commandorcontrol", "Control"],
    ["cmdorctrl", "Control"], ["alt", "Alt"], ["option", "Alt"], ["shift", "Shift"], ["meta", "Meta"], ["cmd", "Meta"],
    ["command", "Meta"], ["super", "Meta"], ["win", "Meta"],
]);

/** Names of two or more characters, in lower case, to key ids. */
const KEY_NAMES = new Map<string, string>([
    ...Object.keys(KEY_DEFINITIONS).filter(id => id.length > 1).map((id): [string, string] => [id.toLowerCase(), id]),
    ...MODIFIER_NAMES,
    ["esc", "Escape"], ["return", "Enter"], ["del", "Delete"], ["ins", "Insert"], ["left", "ArrowLeft"],
    ["right", "ArrowRight"], ["up", "ArrowUp"], ["down", "ArrowDown"], ["plus", "+"], ["space", " "],
    ["spacebar", " "], ["volumeup", "AudioVolumeUp"], ["volumedown", "AudioVolumeDown"],
    ["volumemute", "AudioVolumeMute"], ["medianexttrack", "MediaTrackNext"],
    ["mediaprevioustrack", "MediaTrackPrevious"], ["altgr", "AltGraph"],
]);

function isSingleCharacter(text: string): boolean {
    return [...text].length === 1;
}

function resolveKeyName(name: string): string | undefined {
    if (!isSingleCharacter(name)) return KEY_NAMES.get(name.toLowerCase());
    if (name === "\n" || name === "\r") return "Enter";
    return name === "\t" ? "Tab" : name;
}

function unknownKey(name: string, text: string): Error {
    return new Error(`Unknown key "${name}" in "${text}". Use one character or a key name such as Enter, Tab, Escape, ArrowLeft, PageDown, Delete, F1-F24.`);
}

/** Parse a key or a "+"-joined chord such as "Control+Shift+a". */
export function parseKeyChord(text: string): KeyChord {
    if (isSingleCharacter(text)) return { modifiers: [], key: resolveKeyName(text) as string };
    let modifierParts: string[] = [];
    let keyPart = text;
    const separator = text.endsWith("++") ? text.length - 2 : text.lastIndexOf("+");
    if (separator >= 0) {
        modifierParts = text.slice(0, separator).split("+");
        keyPart = text.slice(separator + 1);
    }
    const modifiers = new Set<ModifierName>();
    for (const part of modifierParts) {
        const modifier = MODIFIER_NAMES.get((part.trim() || part).toLowerCase());
        if (!modifier) {
            throw new Error(`Unknown modifier "${part}" in "${text}". Modifiers: Control (Ctrl, ControlOrMeta), Alt, Shift, Meta (Cmd).`);
        }
        modifiers.add(modifier);
    }
    const name = keyPart.trim() || keyPart;
    if (!name) throw new Error(`No key after "+" in "${text}". The plus key is "+" or "Plus", e.g. "Control++".`);
    const key = resolveKeyName(name);
    if (key === undefined) throw unknownKey(name, text);
    return { modifiers: [...modifiers], key };
}

/** The key id of a text that names one key, for keyDown and keyUp. */
export function parseSingleKey(text: string, method: "keyDown" | "keyUp"): string {
    const single = resolveKeyName(text);
    if (single !== undefined) return single;
    const { modifiers, key } = parseKeyChord(text);
    if (!modifiers.length) return key;
    const calls = [...modifiers, key].map(name => `${method}("${name}")`).join(" then ");
    throw new Error(`${method} takes one key, not "${text}". Call ${calls}, or use pressKey("${text}").`);
}

/** A character that a US keyboard types with one key and no Shift (upper-case letters included). */
export function hasKeyOfItsOwn(character: string): boolean {
    if (!Object.prototype.hasOwnProperty.call(KEY_DEFINITIONS, character)) return false;
    const { code, text } = KEY_DEFINITIONS[character];
    return code !== "" && text !== undefined;
}

/** The definition of a parsed key id, as it is with or without Shift. */
export function keyDefinition(id: string, shift: boolean): KeyDefinition {
    const letter = /^[a-z]$/i.test(id);
    if (Object.prototype.hasOwnProperty.call(KEY_DEFINITIONS, id)) {
        const row = { accelerator: letter ? id.toUpperCase() : id, ...KEY_DEFINITIONS[id] };
        if (letter) {
            const value = shift ? id.toUpperCase() : id;
            return { ...row, key: value, text: value, unmodifiedText: id.toLowerCase() };
        }
        const shifted = shift ? SHIFT_OF_KEY.get(id) : undefined;
        if (shifted !== undefined) return { ...row, key: shifted, text: shifted, unmodifiedText: row.text };
        return { ...row, unmodifiedText: row.text };
    }
    const base = SHIFTED_US.get(id);
    if (base !== undefined) {
        const { keyCode, code } = KEY_DEFINITIONS[base];
        return { key: id, keyCode, code, text: id, unmodifiedText: id, accelerator: id === "+" ? "Plus" : id };
    }
    return { key: id, keyCode: 0, code: "", text: id, unmodifiedText: id, accelerator: null };
}
