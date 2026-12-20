import type { NormalizedBoardManifest } from "./board-manifest-schema";
import { stableBoardIdentity } from "./board-stable-identity";
import { boardManifestCompatibility } from "./board-manifest-queries";
import { BoardRoot } from "./board-root";

export interface ActiveBoardSource<T> {
    readonly root: string;
    readonly manifest: NormalizedBoardManifest | null;
    readonly bundledId?: string;
    readonly source: T;
}

export interface ActiveBoardSourceSelection<T> {
    readonly trusted: ActiveBoardSource<T>[];
    readonly bundled: ActiveBoardSource<T>[];
    readonly replacements: Record<string, string>;
}

/** Bundled compatible boards replace trusted sources declaring the same nonempty identity. */
export function selectActiveBoardSources<T extends { root: string; manifest: NormalizedBoardManifest | null; bundledId?: string }>(
    trustedSources: readonly T[], bundledSources: readonly T[],
): ActiveBoardSourceSelection<T> {
    const bundled = bundledSources.map((source) => ({ ...source, source }));
    const winningIdentity = new Map<string, string>();
    for (const source of bundled) {
        const identity = stableBoardIdentity(source.manifest);
        if (identity && boardManifestCompatibility(source.manifest).compatible) winningIdentity.set(identity, source.root);
    }
    const replacements: Record<string, string> = {};
    const trusted = trustedSources.map((source) => ({ ...source, source })).filter((source) => {
        const identity = stableBoardIdentity(source.manifest);
        const replacement = identity ? winningIdentity.get(identity) : undefined;
        if (!replacement || BoardRoot.from(replacement).equals(source.root)) return true;
        replacements[source.root] = replacement;
        return false;
    });
    return { trusted, bundled, replacements };
}
