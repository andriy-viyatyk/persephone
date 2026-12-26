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
    /** Position of `id`/`name`: a number, or after the member with this name (survives rows added before it). */
    identityIndex?: number;
    identityAfter?: string;
    help: string;
    summarize?: IAiVisionDescriptor["summarize"];
    /** Agent-only values; a member that a script also has is a real getter or method. */
    provide?: IAiVisionDescriptor["provide"];
    suggest?: IAiVisionDescriptor["suggest"];
    restricted?: IAiVisionDescriptor["restricted"];
}

function identityPosition(description: EditorFacadeDescription, members: readonly IAiMember[]): number {
    if (description.identityAfter === undefined) return description.identityIndex ?? 0;
    const anchor = members.findIndex(member => member.name === description.identityAfter);
    if (anchor < 0) throw new Error(`${description.kind}: identityAfter "${description.identityAfter}" names no member.`);
    return anchor + 1;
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
        members.splice(identityPosition(description, members), 0,
            { name: "id", kind: "property", summary: description.identitySummaries.id },
            { name: "name", kind: "property", summary: description.identitySummaries.name });
    }
    return {
        kind: description.kind,
        summary: description.summary,
        members: set ? [...members, ...set.members] : members,
        ...(set ? { elements: set.declarations } : {}),
        ...(description.provide ? { provide: description.provide } : {}),
        help: withEditorGuideHelp(editorId, description.help),
        ...(description.summarize ? { summarize: description.summarize } : {}),
        ...(description.restricted ? { restricted: description.restricted } : {}),
        ...(description.suggest ? { suggest: description.suggest } : {}),
    };
}
