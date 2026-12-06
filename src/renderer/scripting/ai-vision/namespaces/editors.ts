import type { IEditorRegistry } from "../../../api/types/editors";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const EDITOR_REGISTRY_MEMBERS: readonly IAiMember[] = [
    { name: "languages", kind: "property", summary: "All valid language ids (Monaco and language-aware editors)." },
    { name: "getAll", kind: "method", signature: "getAll()", summary: "All registered editors." },
    { name: "getById", kind: "method", signature: "getById(id: EditorView)", summary: "Editor information by id." },
    { name: "resolve", kind: "method", signature: "resolve(filePath)", summary: "The best editor for a file path." },
    { name: "resolveId", kind: "method", signature: "resolveId(filePath)", summary: "Only the best editor id for a file path." },
    { name: "getSwitchOptions", kind: "method", signature: "getSwitchOptions(languageId, filePath?)", summary: "Compatible editor-switch options for a language/path." },
];

export function describeEditorRegistry(instance: unknown): IAiVisionDescriptor {
    const editors = instance as IEditorRegistry;
    return {
        kind: "EditorRegistry",
        summary: "Registry of editors and their file/language matches; read-only, opens nothing. Editor guides: guides.editors.",
        members: EDITOR_REGISTRY_MEMBERS,
        summarize: () => ({ kind: "EditorRegistry", editorCount: editors.getAll().length }),
    };
}
