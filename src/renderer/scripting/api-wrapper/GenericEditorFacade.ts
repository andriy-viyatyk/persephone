import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";

const GENERIC_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "id", kind: "property", summary: "Current editor id." },
    { name: "name", kind: "property", summary: "Editor display name." },
];

const GENERIC_EDITOR_HELP = "This editor has no scripting operations; id and name identify it.";

export class GenericEditorFacade implements IAiVisible {
    constructor(
        readonly id: string,
        readonly name: string,
    ) {}

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Editor",
            summary: "An editor with identity only.",
            members: GENERIC_EDITOR_MEMBERS,
            help: GENERIC_EDITOR_HELP,
            summarize: () => ({ kind: "Editor", id: this.id, name: this.name }),
        };
    }
}
