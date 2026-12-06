import { mergeCapabilityDeclarations, type BoardCapabilityDeclaration } from "../capability-contract";
import { normalizeStringList } from "./normalize-string-list";

/**
 * A board's claim on URL schemes, bound to one of its own capabilities that has an `open` method.
 * `version` is copied from that capability so the link pipeline can name it exactly.
 */
export interface BoardLinkHandlerDeclaration {
    schemes: string[];
    capability: string;
    version: number;
}

const SCHEME_GRAMMAR = /^[a-z][a-z\d+.-]*$/;

/** Trim, lowercase and strip one trailing colon. */
export function normalizeLinkHandlerScheme(raw: string): string {
    return raw.trim().toLowerCase().replace(/:$/, "");
}

/** Syntax check only; platform-reserved names are refused by the scheme registry at claim time. */
export function linkHandlerSchemeProblem(scheme: string): string | undefined {
    if (scheme.length < 2) return `Scheme "${scheme}" must have at least two characters.`;
    if (!SCHEME_GRAMMAR.test(scheme)) return `Scheme "${scheme}" is not a valid URL scheme.`;
    return undefined;
}

const record = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);

/**
 * Normalize `linkHandlers` against the board's already normalized capability declarations.
 * Invalid entries are dropped with a reported reason; nothing disappears silently.
 */
export function normalizeBoardLinkHandlers(
    raw: unknown,
    capabilities: readonly BoardCapabilityDeclaration[],
    reportIssue: (name: string, reason: string) => void,
): BoardLinkHandlerDeclaration[] {
    if (!Array.isArray(raw)) return [];
    const merged = mergeCapabilityDeclarations(capabilities, []);
    const result: BoardLinkHandlerDeclaration[] = [];
    raw.forEach((entry, index) => {
        const label = `<link handler ${index + 1}>`;
        if (!record(entry)) { reportIssue(label, "A link handler must be an object."); return; }
        const capability = typeof entry.capability === "string" ? entry.capability.trim() : "";
        const name = capability || label;
        if (!capability) { reportIssue(name, "A link handler must name one of the board's capabilities."); return; }
        const schemes: string[] = [];
        for (const candidate of Array.isArray(entry.schemes) ? entry.schemes : []) {
            if (typeof candidate !== "string") { reportIssue(name, "Link handler schemes must be strings."); continue; }
            const scheme = normalizeLinkHandlerScheme(candidate);
            const problem = linkHandlerSchemeProblem(scheme);
            if (problem) reportIssue(name, problem);
            else schemes.push(scheme);
        }
        const unique = normalizeStringList(schemes, { map: (value) => value });
        if (!unique.length) { reportIssue(name, "A link handler needs at least one valid scheme."); return; }
        const matches = merged.filter((declaration) => declaration.id === capability);
        if (matches.length !== 1) {
            reportIssue(name, matches.length ? `Capability "${capability}" is declared more than once, so the binding is ambiguous.`
                : `Capability "${capability}" is not declared by this board.`);
            return;
        }
        const declaration = matches[0];
        if (declaration.headless === true || declaration.alwaysOpensNewPage === true) {
            reportIssue(name, `Capability "${capability}" cannot be headless or always open a new page.`);
            return;
        }
        if (declaration.methods?.open?.kind !== "open") {
            reportIssue(name, `Capability "${capability}" has no "open" method of kind "open".`);
            return;
        }
        result.push({ schemes: unique, capability, version: declaration.version ?? 1 });
    });
    return result;
}
