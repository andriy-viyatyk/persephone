import type { IAiMember, IAiVisionDescriptor } from "ai-vision";
import type { IContentPipe } from "../../api/types/io.pipe";

const CONTENT_PIPE_MEMBERS: readonly IAiMember[] = [
    { name: "stages", kind: "property", summary: "Provider, then transformers, each with role, type, name and current status." },
    { name: "summary", kind: "property", summary: "An error status first, else the most recently updated stage status, or undefined." },
];

/** Describe only the bounded status data exposed by a page's content pipe. */
export function describeContentPipe(pipe: IContentPipe): IAiVisionDescriptor {
    return {
        kind: "ContentPipe",
        summary: "Read-only status of the page's content provider and transformers.",
        members: CONTENT_PIPE_MEMBERS,
        help: "Progress is in bytes and rate in bytes per second. Status is transient: it is not saved with the page.",
        summarize: () => ({ stages: pipe.stages, summary: pipe.summary }),
    };
}
