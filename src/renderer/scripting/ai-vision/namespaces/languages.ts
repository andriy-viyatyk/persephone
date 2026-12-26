import type { ILanguages } from "../../../api/types/languages";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const LANGUAGE_MEMBERS: readonly IAiMember[] = [
    { name: "current", kind: "property", summary: "Effective locale and whether it is auto-detected or saved." },
    { name: "list", kind: "method", signature: "list()", summary: "Available packs with translation completeness." },
    { name: "get", kind: "method", signature: "get(code) | get(code, area, options?: { offset, limit })", summary: "Pack metadata and counts, or one page of an area's translated messages.", help: "Only translated messages; each entry's from field is user or built-in, and a user pack wins over a built-in one with the same code." },
    { name: "areas", kind: "method", signature: "areas()", summary: "English message areas with entry counts." },
    { name: "english", kind: "method", signature: "english(area, options?: { offset, limit })", summary: "One page of English source messages with placeholders, notes and hashes.", help: "Pages default to 100 entries, at most 200." },
    { name: "missing", kind: "method", signature: "missing(code, area?)", summary: "English keys absent from the effective merged pack." },
    { name: "stale", kind: "method", signature: "stale(code, area?)", summary: "Keys whose source hash differs from current English.", help: "Translations without a source hash are counted as unverified, not stale." },
    { name: "validate", kind: "method", signature: "validate(pack)", summary: "Validate a pack without writing; warnings explain ignored entries." },
    { name: "validateBoard", kind: "method", signature: "validateBoard(boardRoot, code)", summary: "Validate a board's language pack: warnings and keys missing from its default pack.", help: "Missing keys fall back and do not affect valid. Translated board packs also carry manifest.* display keys the default pack lacks; that is expected. The app locale is unchanged." },
    { name: "save", kind: "method", signature: "save(pack, options?: { merge })", summary: "Validate and save a user pack; any warning refuses the write.", help: "Writes only the user language folder. Replaces the user pack by default; { merge: true } merges into the existing user pack.", caution: "overwrites the user pack" },
    { name: "delete", kind: "method", signature: "delete(code)", summary: "Delete a user pack; built-in packs cannot be removed.", caution: "deletes the user pack" },
    { name: "apply", kind: "method", signature: "apply(code)", summary: "Switch to auto, en, or an available pack; ask the user first.", help: "en-XA is accepted in development builds.", caution: "reloads every window; persists the setting" },
];

export function describeLanguages(instance: unknown): IAiVisionDescriptor {
    const languages = instance as ILanguages;
    return {
        kind: "Languages",
        summary: "Interface language packs: read, validate, save, delete, apply. Workflow guide: guides.agents.languages.",
        members: LANGUAGE_MEMBERS,
        summarize: () => ({ kind: "Languages", current: languages.current.code }),
    };
}
