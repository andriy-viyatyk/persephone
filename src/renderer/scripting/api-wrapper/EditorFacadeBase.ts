import { toAgentMember } from "../../../shared/ai-vision-call-policy";
import type { EditorModelInstance } from "../../editors/base/EditorModel";
import type { ElementSet } from "../ai-vision/element-highlights";
import type { ScriptOrigin } from "../script-origin";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";
import { withEditorGuideHelp } from "./editor-guide-help";

export interface EditorFacadeDescription {
    kind: string;
    summary: string;
    members: readonly IAiMember[];
    identitySummaries?: { id: string; name: string };
    /** Position of `id`/`name` among the members. */
    identityIndex?: number;
    /** The member group of the curated controls' rows, for a facade whose members are grouped. */
    elementGroup?: string;
    help: string;
    summarize?: IAiVisionDescriptor["summarize"];
    /** Agent-only values; a member that a script also has is a real getter or method. */
    provide?: IAiVisionDescriptor["provide"];
    suggest?: IAiVisionDescriptor["suggest"];
    restricted?: IAiVisionDescriptor["restricted"];
}

/** Shared page identity, attachment validation, and AiVision descriptor assembly for editor facades. */
export abstract class EditorFacadeBase<TEditor extends EditorModelInstance> {
    #attachedEditor?: TEditor | (() => TEditor | undefined);
    #ensureAttached?: () => void;
    #caller?: { readonly origin: ScriptOrigin | undefined };

    protected constructor(readonly id: string, readonly name: string) {}

    /** Set once by the facade registry; a script cannot replace it. */
    bindCaller(origin: ScriptOrigin | undefined): void {
        this.#caller ??= { origin };
    }

    protected get callerOrigin(): ScriptOrigin | undefined {
        return this.#caller?.origin;
    }

    /** The curated controls, for a facade that declares some (ElementEditorFacade). */
    protected elementSet(): ElementSet | undefined {
        return undefined;
    }

    protected setEditor(editor: TEditor | (() => TEditor | undefined), ensure?: () => void): void {
        this.#attachedEditor = editor;
        this.#ensureAttached = ensure;
    }

    protected get editorModel(): TEditor | undefined {
        return typeof this.#attachedEditor === "function" ? this.#attachedEditor() : this.#attachedEditor;
    }

    protected get pageId(): string | undefined {
        return this.editorModel?.page?.id;
    }

    protected requireAttached(action: string, message?: (action: string) => string): string {
        this.#ensureAttached?.();
        const pageId = this.pageId;
        if (!pageId) {
            throw new Error(message?.(action) ?? `${this.name} ${action} unavailable: no page host attached.`);
        }
        return pageId;
    }

    protected describeEditor(description: EditorFacadeDescription): IAiVisionDescriptor {
        return assembleEditorDescriptor(this.id, description, this.elementSet());
    }
}

/** A facade's descriptor from its description; without a facade instance it holds the static part only. */
export function assembleEditorDescriptor(
    editorId: string,
    description: EditorFacadeDescription,
    set?: ElementSet,
): IAiVisionDescriptor {
    const members = description.members.map(toAgentMember);
    if (description.identitySummaries) {
        members.splice(description.identityIndex ?? 0, 0,
            { name: "id", kind: "property", summary: description.identitySummaries.id },
            { name: "name", kind: "property", summary: description.identitySummaries.name });
    }
    const { elementGroup } = description;
    const elementRows = set && elementGroup ? set.members.map(member => ({ ...member, group: elementGroup })) : set?.members ?? [];
    return {
        kind: description.kind,
        summary: description.summary,
        members: [...members, ...elementRows],
        ...(set ? { elements: set.declarations } : {}),
        ...(description.provide ? { provide: description.provide } : {}),
        help: withEditorGuideHelp(editorId, description.help),
        ...(description.summarize ? { summarize: description.summarize } : {}),
        ...(description.restricted ? { restricted: description.restricted } : {}),
        ...(description.suggest ? { suggest: description.suggest } : {}),
    };
}
