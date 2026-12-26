import type { IEditorRegistry } from "../../../api/types/editors";
import { helpOnlyNode } from "../../../../shared/ai-vision-refused-help";
import { editorRegistry } from "../../../editors/base/editorRegistry";
import { withEditorGuideHelp } from "../../api-wrapper/editor-guide-help";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";

const EDITOR_REGISTRY_MEMBERS: readonly IAiMember[] = [
    { name: "languages", kind: "property", summary: "All valid language ids (Monaco and language-aware editors)." },
    { name: "getAll", kind: "method", signature: "getAll()", summary: "All registered editors." },
    { name: "getById", kind: "method", signature: "getById(id)", summary: "Editor information by id, as listed by getAll()." },
    { name: "resolve", kind: "method", signature: "resolve(filePath)", summary: "The best editor for a file path." },
    { name: "resolveId", kind: "method", signature: "resolveId(filePath)", summary: "Only the best editor id for a file path." },
    { name: "getSwitchOptions", kind: "method", signature: "getSwitchOptions(languageId, filePath?)", summary: "Compatible editor-switch options for a language/path." },
];

/** Editors whose members can be read before a page of theirs is open: id -> kind of the help-only node. */
const HELP_ONLY_EDITORS: Readonly<Record<string, string>> = { "browser-view": "BrowserEditor" };

const EDITOR_ENTRY_MEMBERS: readonly IAiMember[] = [
    { name: "id", kind: "property", summary: "Editor id." },
    { name: "name", kind: "property", summary: "Display name." },
    { name: "hasContentHost", kind: "property", summary: "True when it shows a text document (page.content)." },
];

/** `editors["<id>"]`: the registry entry, or for a help-only editor its whole static descriptor. */
function editorEntry(id: string): IAiVisible | undefined {
    const definition = editorRegistry.resolveDefinition(id);
    if (!definition) return undefined;
    const info = { id: definition.id, name: definition.name, hasContentHost: definition.hasContentHost };
    const kind = HELP_ONLY_EDITORS[definition.id];
    const node = kind ? helpOnlyNode(kind) : undefined;
    if (node) {
        const descriptor = node.describe();
        const help = typeof descriptor.help === "function" ? descriptor.help() : descriptor.help;
        return { aiVision: { ...descriptor, help: `${node.reason}\n\n${help}`, restricted: () => node.reason, summarize: () => info } };
    }
    const help = withEditorGuideHelp(definition.id,
        "The registry entry only. The members are read on an open page with this editor: pages[i].editor.$help.");
    return {
        ...info,
        aiVision: {
            kind: "EditorInfo",
            summary: `${definition.name}: registry entry of one editor.`,
            members: EDITOR_ENTRY_MEMBERS,
            help,
            summarize: () => info,
        },
    } as IAiVisible;
}

/** With `index`, a name in brackets no longer reaches its member: a method answers what a read of it answered. */
function methodInBrackets({ name, signature, summary, help }: IAiMember): IAiVisible {
    const note = `Call it as "editors.${name}()" (or pass "args").`;
    const method = { kind: "method", signature, summary, ...(help ? { help } : {}), note };
    return { aiVision: { kind: "method", summary, members: [], help: [signature, help, note].filter(Boolean).join("\n\n"), summarize: () => method } };
}

export function describeEditorRegistry(instance: unknown): IAiVisionDescriptor {
    const editors = instance as IEditorRegistry;
    return {
        kind: "EditorRegistry",
        summary: "Registry of editors and their file/language matches, with the browser page's help; read-only, opens nothing. Editor guides: guides.editors.",
        members: EDITOR_REGISTRY_MEMBERS,
        help: 'editors["<id>"] is one editor\'s registry entry and guide; editors["browser-view"] also lists the browser page\'s members.',
        children: () => [{ segment: '["browser-view"]', kind: HELP_ONLY_EDITORS["browser-view"], summary: "Browser page (web automation): members and help before one is open.", restricted: "help only" }],
        index: (key) => {
            const member = EDITOR_REGISTRY_MEMBERS.find((row) => row.name === key);
            if (!member) return editorEntry(String(key));
            return member.kind === "method" ? methodInBrackets(member) : editors.languages;
        },
        summarize: () => ({ kind: "EditorRegistry", editorCount: editors.getAll().length }),
    };
}
