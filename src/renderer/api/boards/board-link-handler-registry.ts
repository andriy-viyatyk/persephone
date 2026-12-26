import { BoardRoot } from "../../../shared/board/board-root";
import type { NormalizedBoardManifest } from "../../../shared/board/board-manifest-schema";
import { t } from "../../../shared/i18n/t";
import {
    boardLinkHandlerClaim,
    canonicalizeScheme,
    registerScheme,
    schemeOf,
    type SchemeHooks,
    type SchemeLinkBinding,
} from "../../content/scheme-registry";
import { capabilityIndex } from "../capabilities/capability-index";

/** The part of a board source this collaborator needs. */
export interface BoardLinkHandlerSource {
    readonly root: string;
    readonly manifest: NormalizedBoardManifest | null;
}

export type BoardLinkHandlerIssueReporter = (
    boardRoot: string,
    name: string,
    reason: string | undefined,
    owner: string | undefined,
) => void;

/**
 * Hooks for a claimed link scheme. Parsing keeps the raw URL; resolving records one pinned capability
 * action (open mode only) so the common link pipeline delivers the URL to the claiming board.
 * The claim is rechecked at resolve time, so a revoked or disabled claim no longer routes.
 */
function createLinkHandlerHooks(boardRoot: string): SchemeHooks {
    return {
        async parse(data, context) {
            data.url = data.href;
            await context.handoff();
        },
        resolve(data, context) {
            if (context.phase === "source-path") return;
            const url = canonicalizeScheme(data.url ?? data.href ?? "");
            const scheme = schemeOf(url) ?? "";
            const claim = boardLinkHandlerClaim(scheme);
            const provider = claim && BoardRoot.tryFrom(claim.owner)?.equals(boardRoot)
                ? capabilityIndex.boardOpenProvider(boardRoot, claim.binding.capability, claim.binding.version)
                : undefined;
            if (!claim || !provider) {
                data.action = { kind: "notice", message: t("api.boardLinkHandlerUnavailable", { scheme }), level: "warning" };
                return;
            }
            data.action = {
                kind: "capability",
                id: claim.binding.capability,
                version: claim.binding.version,
                provider,
                payload: { url, source: data.sourceId ?? "unknown" },
            };
        },
    };
}

/**
 * Register every accepted board's link-handler claims on the shared scheme registry. Call after the
 * content-provider axis so a provider claim wins; among handlers the first source wins. Refusals
 * (reserved, owned by a provider or another handler) are reported with their owner.
 */
export function commitBoardLinkHandlers(
    sources: readonly BoardLinkHandlerSource[],
    report: BoardLinkHandlerIssueReporter,
): void {
    for (const source of sources) {
        for (const issue of source.manifest?.issues ?? []) {
            if (issue.kind === "link-handler") report(source.root, issue.name, issue.reason, undefined);
        }
        for (const handler of source.manifest?.linkHandlers ?? []) {
            const binding: SchemeLinkBinding = { capability: handler.capability, version: handler.version };
            for (const scheme of handler.schemes) {
                const result = registerScheme(scheme, createLinkHandlerHooks(source.root), { origin: "board", owner: source.root }, binding);
                if (!result.accepted) report(source.root, scheme, result.reason, result.owner);
            }
        }
    }
}
