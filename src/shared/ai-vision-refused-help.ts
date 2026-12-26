/**
 * Help below a refused node. The library refuses every step from a `restricted` node, `$help` and `$describe` included.
 * A path that only asks for help is answered here from the static part of the descriptors (kind, summary, members,
 * groups, help): no member of the refused node is read, so nothing of a private page is said and nothing is created.
 */
import {
    formatPath,
    parsePath,
    resolveCall,
    type IAiDescription,
    type IAiMember,
    type IAiVisionDescriptor,
    type ICallRequest,
    type ICallResult,
    type PathSegment,
} from "ai-vision";

/** `listedKind` is the kind under which the refused node lists this child, if it lists it. */
type RefusedChild = (listedKind: string | undefined) => IAiVisionDescriptor | undefined;
type StaticNode = Pick<IAiVisionDescriptor, "kind" | "summary" | "members" | "groups"> & { help?: string };

const refusedChildren = new Map<string, RefusedChild>();

/** Declared by the owner of a node member (`"Kind.member"`): what may be said of it while its parent is refused. */
export function declareRefusedChild(key: `${string}.${string}`, child: RefusedChild): void {
    refusedChildren.set(key, child);
}

/** True for a path that only asks for help: it ends in `$help` or `$describe` and calls nothing. */
export function isHelpOnlyPath(path: string): boolean {
    let steps: PathSegment[];
    try {
        steps = parsePath(path);
    } catch {
        return false;
    }
    const last = steps.at(-1)?.type;
    return (last === "help" || last === "describe") && !steps.some((step) => step.type === "call");
}

/** `resolve`, and for a help-only path that it refused, the static help with the reason of the refusal. */
export async function resolveHelpAlways(
    request: ICallRequest,
    resolve: (request: ICallRequest) => Promise<ICallResult>,
): Promise<ICallResult> {
    const refused = await resolve(request);
    const path = request.path ?? "";
    // An empty `resolvedUpTo` is a refused root (a board that is not permitted): that gate stays closed.
    if (refused.reason !== "restricted" || !refused.resolvedUpTo || !isHelpOnlyPath(path)) return refused;
    // `$describe` of the refused node itself does not step from it.
    const described = await resolve({ path: `${refused.resolvedUpTo}.$describe`, maxLength: Number.MAX_SAFE_INTEGER });
    const node = described.result as IAiDescription | undefined;
    if (!node?.members) return refused;
    const { root, standInPath } = buildStandIn(node, parsePath(path), parsePath(refused.resolvedUpTo).length, String(refused.error));
    return { ...await resolveCall(root, { ...request, path: standInPath }), path };
}

function staticPart(node: IAiDescription | IAiVisionDescriptor): StaticNode {
    return {
        kind: node.kind,
        summary: node.summary,
        members: node.members,
        ...(node.groups ? { groups: node.groups } : {}),
        ...(typeof node.help === "string" ? { help: node.help } : {}),
    };
}

function standIn(descriptor: IAiVisionDescriptor, values: Record<string, unknown> = {}): object {
    return { ...values, aiVision: descriptor };
}

/** A chain of objects along the path that ends at the last thing that may be explained. */
function buildStandIn(node: IAiDescription, steps: PathSegment[], refusedAt: number, reason: string) {
    const about = steps[steps.length - 1];
    const rest = steps.slice(refusedAt, -1);
    const note = `Refused now: ${reason}`;
    const withNote = (help: string | undefined) => [note, help].filter(Boolean).join("\n\n");
    const nodeAnswer = (leaf: StaticNode) => standIn({
        ...leaf,
        ...(about.type === "help" ? { help: withNote(leaf.help) } : {}),
        restricted: () => reason, // read by `$describe` only: nothing steps from this object
    });

    let leaf = staticPart(node);
    let listed = node.children;
    let depth = 0;
    let answer: object | undefined;
    /** The steps of `rest` that stay in the path after the answer object: a member, or an unknown name. */
    let named = 0;
    while (!answer && depth < rest.length) {
        const step = rest[depth];
        const name = step.type === "member" ? step.name
            : step.type === "index" && typeof step.key === "string" ? step.key : undefined;
        if (name === undefined) break;
        const member: IAiMember | undefined = leaf.members.find((candidate) => candidate.name === name);
        if (!member) {
            // Keeps the name in the path, so the library answers `unknown-member` with its suggestion.
            answer = standIn(leaf);
            named = 1;
            break;
        }
        const child = refusedChildren.get(`${leaf.kind}.${name}`)?.(
            listed.find((candidate) => candidate.segment === `.${name}`)?.kind);
        if (child) {
            leaf = staticPart(child);
            listed = [];
            depth += 1;
            continue;
        }
        // The member line and the member's own help; nothing below the member is read.
        const value: unknown = member.kind === "method"
            ? (): undefined => undefined
            : about.type === "describe"
                ? standIn({ kind: "Member", summary: member.summary, members: [], restricted: () => reason })
                : undefined;
        answer = standIn(
            { ...leaf, members: leaf.members.map((candidate) => candidate === member ? { ...member, help: withNote(member.help) } : candidate) },
            { [name]: value });
        named = 1;
    }

    const before = steps.slice(0, refusedAt + depth);
    let root: object = answer ?? nodeAnswer(leaf);
    for (let at = before.length - 1; at >= 0; at -= 1) {
        const step = before[at];
        const next = root;
        root = step.type === "member"
            ? standIn({ kind: "Path", summary: "", members: [{ name: step.name, kind: "property", summary: "" }] }, { [step.name]: next })
            : standIn({ kind: "Path", summary: "", members: [], index: () => next });
    }
    return { root, standInPath: formatPath([...steps.slice(0, before.length + named), about]) };
}
