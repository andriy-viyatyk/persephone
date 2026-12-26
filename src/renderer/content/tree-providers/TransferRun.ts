import type { ILink } from "../../api/types/io.tree";
import type { IContentPipe } from "../../api/types/io.pipe";
import { pipeFromLink } from "../rebuild-pipe";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { isTransferOntoItself, type TransferEntry, type TreeTransferCapability } from "./tree-provider-capabilities";
import { copyPipeContent } from "./copy-pipe-content";
import {
    checkSignal, isDirectory, sameKind,
    type PlannedItem, type PlannedNode, type TreeConflictAction, type TreeTransferItemResult,
    type TreeTransferOptions, type TreeTransferResult, type TreeTransferSource, type TreeTransferTarget,
} from "./tree-transfer-model";

function compareInside(capability: TreeTransferCapability, parent: string, child: string): boolean {
    const result = capability.isInside(parent, child);
    if (result === undefined) throw new Error(t("dialogs.treeTransferContainmentUnknown"));
    return result;
}

/** One cross-tree transfer call: owns its state and runs plan, copy, delete-moved-sources and cancel-finalize phases. */
export class TransferRun {
    private readonly planned: PlannedItem[] = [];
    private selectedPaths: Array<{ path: string; item: ILink; index: number }> = [];
    private totals: { filesTotal?: number; bytesTotal?: number } = {};
    private filesDone = 0;
    private bytesDone = 0;
    private sharedConflictAction: TreeConflictAction | undefined;

    constructor(
        private readonly source: TreeTransferSource,
        private readonly target: TreeTransferTarget,
        private readonly sourceCapability: TreeTransferCapability,
        private readonly targetCapability: TreeTransferCapability,
        private readonly options: TreeTransferOptions,
    ) {}

    async execute(): Promise<TreeTransferResult> {
        await this.planItems();
        this.totals = this.trustworthyTotals();
        await this.copyPlanned();
        await this.deleteMovedSources();
        this.finalizeCancelled();
        const items = this.planned.map((plan) => plan.result);
        const errors = items.flatMap((item) => item.failures.map((failure) => `${item.source.title}: ${failure}`));
        return { items, copied: this.filesDone, errors };
    }

    private addUnplanned(item: ILink, status: TreeTransferItemResult["status"], message: string): void {
        const result = { source: item, status, failures: [message] };
        this.planned.push({ result, complete: false });
    }

    // ── Phase 1: plan ──────────────────────────────────────────────────────

    private async planItems(): Promise<void> {
        const { signal } = this.options;
        for (const item of this.source.items) {
            if (signal?.aborted) {
                this.addUnplanned(item, "cancelled", t("dialogs.treeTransferCancelled"));
                continue;
            }
            let path: string;
            try { path = this.sourceCapability.pathForLink(item); }
            catch (error: unknown) {
                this.addUnplanned(item, "failed", errMessage(error));
                continue;
            }
            let redundant: typeof this.selectedPaths[number] | undefined;
            let contained: typeof this.selectedPaths = [];
            try {
                redundant = this.selectedPaths.find(({ path: prior }) => prior === path || compareInside(this.sourceCapability, prior, path));
                if (!redundant) {
                    contained = this.selectedPaths.filter(({ path: prior }) => prior !== path && compareInside(this.sourceCapability, path, prior));
                }
            } catch (error: unknown) {
                this.addUnplanned(item, "failed", errMessage(error));
                continue;
            }
            if (redundant) {
                this.addUnplanned(item, "skipped", t("dialogs.treeTransferRedundantSelection"));
                continue;
            }
            for (const selected of contained) {
                const prior = this.planned[selected.index];
                if (!prior) continue;
                prior.result.status = "skipped";
                prior.result.failures.push(t("dialogs.treeTransferRedundantSelection"));
                prior.complete = false;
                this.selectedPaths.splice(this.selectedPaths.indexOf(selected), 1);
            }
            this.selectedPaths.push({ path, item, index: this.planned.length });
            const result = { source: item, status: "failed" as const, failures: [] as string[] };
            const plan: PlannedItem = { result, complete: false };
            this.planned.push(plan);
            await this.planItem(plan, item, path);
        }
    }

    private async planItem(plan: PlannedItem, item: ILink, path: string): Promise<void> {
        const { signal, move } = this.options;
        try {
            if (isTransferOntoItself(this.source.provider, item, this.target.provider, this.target.folderPath)) {
                plan.result.status = "skipped";
                plan.result.failures.push(t("menus.itemsAlreadyInFolder", { count: 1 }));
                return;
            }
            const { stat, kind } = await this.sourceCapability.stat(path);
            if (!stat.exists) throw new Error(t("dialogs.treeTransferSourceMissing", { path }));
            const entry: TransferEntry = { link: item, path, name: item.title, kind, size: stat.size };
            plan.entry = entry;
            if (isDirectory(kind) && this.sourceCapability.backingStoreKey === this.targetCapability.backingStoreKey
                && compareInside(this.sourceCapability, path, this.target.folderPath)) {
                throw new Error(t("dialogs.treeTransferContainmentRefused"));
            }
            plan.tree = await this.walk(entry);
            if (move && !this.hasSkipped(plan.tree) && !this.hasSafeDeletion(plan.tree)) {
                throw new Error(t("dialogs.treeTransferDeletionUnsupported"));
            }
            plan.complete = !this.hasSkipped(plan.tree);
            if (plan.tree.skipped) {
                plan.result.status = "skipped";
                plan.result.failures.push(t("dialogs.treeTransferDirectoryLinkSkipped", { path }));
            }
        } catch (error: unknown) {
            if (signal?.aborted) plan.result.status = "cancelled";
            plan.result.failures.push(errMessage(error));
            plan.complete = false;
        }
    }

    private async walk(entry: TransferEntry): Promise<PlannedNode> {
        const { signal } = this.options;
        checkSignal(signal);
        if (entry.kind === "directory-symlink") return { entry, children: [], skipped: true };
        if (!isDirectory(entry.kind)) return { entry, children: [], skipped: false };
        const children = await this.sourceCapability.listChildren(entry.path);
        const plannedChildren: PlannedNode[] = [];
        for (const child of children) {
            checkSignal(signal);
            const { stat, kind } = await this.sourceCapability.stat(child.path);
            if (!stat.exists) throw new Error(t("dialogs.treeTransferSourceMissing", { path: child.path }));
            const verified = { ...child, kind, size: stat.size };
            plannedChildren.push(await this.walk(verified));
        }
        return { entry, children: plannedChildren, skipped: false };
    }

    private hasSkipped(tree: PlannedNode): boolean {
        return tree.skipped || tree.children.some((child) => this.hasSkipped(child));
    }

    private hasSafeDeletion(tree: PlannedNode): boolean {
        return this.sourceCapability.deletionMode(tree.entry) !== undefined
            && tree.children.every((child) => this.hasSafeDeletion(child));
    }

    private trustworthyTotals(): { filesTotal?: number; bytesTotal?: number } {
        const entries: TransferEntry[] = [];
        let known = true;
        const visit = (node?: PlannedNode): void => {
            if (!node || node.skipped) { known = false; return; }
            if (!isDirectory(node.entry.kind)) {
                entries.push(node.entry);
                if (typeof node.entry.size !== "number"
                    || !Number.isSafeInteger(node.entry.size)
                    || node.entry.size < 0) known = false;
            }
            node.children.forEach(visit);
        };
        this.planned.forEach((item) => visit(item.tree));
        const bytesTotal = entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
        return known && Number.isSafeInteger(bytesTotal) ? { filesTotal: entries.length, bytesTotal } : {};
    }

    // ── Phase 2: copy ──────────────────────────────────────────────────────

    private async copyPlanned(): Promise<void> {
        const { signal } = this.options;
        for (const plan of this.planned) {
            if (!plan.entry || !plan.tree || plan.result.status === "skipped" || plan.result.failures.length) continue;
            if (signal?.aborted) {
                plan.result.status = "cancelled";
                plan.result.failures.push(t("dialogs.treeTransferCancelled"));
                continue;
            }
            const failures: string[] = [];
            try {
                const copied = await this.copyNode(plan.tree, this.target.folderPath, failures);
                plan.result.failures.push(...failures);
                if (copied.skipped) {
                    plan.complete = false;
                    plan.result.status = "skipped";
                } else {
                    plan.result.destinationPath = copied.destinationPath;
                    plan.complete = plan.complete && copied.complete;
                    plan.result.status = copied.complete ? "copied" : "failed";
                }
            } catch (error: unknown) {
                // Nested failures collected before the throw come first, then the thrown message.
                plan.result.failures.push(...failures);
                plan.complete = false;
                plan.result.status = signal?.aborted ? "cancelled" : "failed";
                plan.result.failures.push(errMessage(error));
            }
        }
    }

    private reportProgress(name: string): void {
        this.options.onProgress?.({
            filesDone: this.filesDone, bytesDone: this.bytesDone, ...this.totals, currentName: name,
        });
    }

    private async copyNode(
        node: PlannedNode,
        targetFolder: string,
        failures: string[],
    ): Promise<{ destinationPath: string; complete: boolean; skipped: boolean }> {
        const { signal, onConflict } = this.options;
        const targetCapability = this.targetCapability;
        checkSignal(signal);
        if (node.skipped) return { destinationPath: "", complete: false, skipped: true };
        const name = node.entry.name;
        targetCapability.validateName(name);
        let destinationPath = targetCapability.joinChild(targetFolder, name);
        let destination = await targetCapability.stat(destinationPath);
        if (destination.stat.exists) {
            let action = this.sharedConflictAction;
            if (!action) {
                const choice = onConflict
                    ? await onConflict({ source: node.entry.link, destinationPath, sourceKind: node.entry.kind, destinationKind: destination.kind })
                    : { action: "skip" as const, applyToAll: false };
                action = choice.action;
                if (choice.applyToAll) this.sharedConflictAction = choice.action;
            }
            if (action === "skip") return { destinationPath, complete: false, skipped: true };
            if (action === "keep-both") {
                destinationPath = await this.keepBothPath(targetFolder, name, isDirectory(node.entry.kind));
                destination = await targetCapability.stat(destinationPath);
            } else if (destination.kind === "file-symlink" || destination.kind === "directory-symlink") {
                throw new Error(t("dialogs.treeTransferSymlinkOverwriteUnsupported"));
            } else if (!sameKind(node.entry.kind, destination.kind)) {
                throw new Error(t("dialogs.treeTransferKindMismatch", {
                    sourceKind: t(isDirectory(node.entry.kind) ? "dialogs.treeTransferFolder" : "dialogs.treeTransferFile"),
                    destinationKind: t(isDirectory(destination.kind) ? "dialogs.treeTransferFolder" : "dialogs.treeTransferFile"),
                }));
            }
        }
        if (isDirectory(node.entry.kind)) {
            if (!destination.stat.exists) {
                if (typeof this.target.provider.mkdir !== "function") throw new Error(t("dialogs.treeTransferMkdirUnsupported"));
                await this.target.provider.mkdir(destinationPath);
            }
            let complete = true;
            for (const child of node.children) {
                try {
                    const childResult = await this.copyNode(child, destinationPath, failures);
                    if (!childResult.complete) complete = false;
                } catch (error: unknown) {
                    if (signal?.aborted) throw error;
                    complete = false;
                    failures.push(t("dialogs.treeTransferNestedFailure", { name: child.entry.name, error: errMessage(error) }));
                }
            }
            return { destinationPath, complete, skipped: false };
        }
        await this.copyFile(node.entry, destinationPath);
        return { destinationPath, complete: true, skipped: false };
    }

    private async keepBothPath(folder: string, name: string, directory: boolean): Promise<string> {
        const capability = this.targetCapability;
        const dot = !directory ? name.lastIndexOf(".") : -1;
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const extension = dot > 0 ? name.slice(dot) : "";
        for (let index = 1; ; index++) {
            const candidateName = `${stem} (${index})${extension}`;
            capability.validateName(candidateName);
            const candidate = capability.joinChild(folder, candidateName);
            const result = await capability.stat(candidate);
            if (!result.stat.exists) return candidate;
        }
    }

    private async copyFile(entry: TransferEntry, destinationPath: string): Promise<void> {
        const { signal } = this.options;
        checkSignal(signal);
        const sourceHref = this.source.provider.resolveLink(entry.path);
        const destinationHref = await this.targetCapability.resolveContentHref(destinationPath);
        const sourcePipe = await pipeFromLink(sourceHref);
        let targetPipe: IContentPipe;
        try {
            targetPipe = await pipeFromLink(destinationHref);
        } catch (error: unknown) {
            sourcePipe.dispose();
            throw error;
        }
        try {
            await copyPipeContent(sourcePipe, targetPipe, {
                signal,
                onBytes: (bytes) => { this.bytesDone += bytes; this.reportProgress(entry.name); },
            });
            this.filesDone++;
            this.reportProgress(entry.name);
        } finally {
            sourcePipe.dispose();
            targetPipe.dispose();
        }
    }

    // ── Phase 3: delete moved sources ──────────────────────────────────────

    private async deleteMovedSources(): Promise<void> {
        if (!this.options.move || this.options.signal?.aborted) return;
        for (const plan of this.planned) {
            if (this.options.signal?.aborted) break;
            if (!plan.entry || !plan.tree || !plan.complete || plan.result.status !== "copied") continue;
            await this.moveSource(plan, plan.tree);
        }
    }

    private async moveSource(plan: PlannedItem, tree: PlannedNode): Promise<void> {
        const mode = this.sourceCapability.deletionMode(tree.entry);
        if (!mode) {
            plan.result.status = "copied-not-deleted";
            plan.result.failures.push(t("dialogs.treeTransferDeletionUnsupported"));
            return;
        }
        try {
            const deletedPaths: string[] = [];
            try {
                await this.deleteTree(tree, mode, deletedPaths);
            } catch (error: unknown) {
                const message = deletedPaths.length
                    ? t("dialogs.treeTransferPartialDeleteFailure", { error: errMessage(error), paths: deletedPaths.join(", ") })
                    : errMessage(error);
                throw new Error(message, { cause: error });
            }
            plan.result.status = "moved";
        } catch (error: unknown) {
            plan.result.status = "copied-not-deleted";
            plan.result.failures.push(errMessage(error));
        }
    }

    private async deleteTree(node: PlannedNode, mode: "recursive" | "empty-only", deletedPaths: string[]): Promise<void> {
        const capability = this.sourceCapability;
        checkSignal(this.options.signal);
        if (mode === "recursive") {
            await capability.deleteEntry(node.entry);
            deletedPaths.push(node.entry.path);
            return;
        }
        for (const child of node.children) {
            const childMode = capability.deletionMode(child.entry);
            if (!childMode) throw new Error(t("dialogs.treeTransferDeletionSemanticsUnknown", { path: child.entry.path }));
            await this.deleteTree(child, childMode, deletedPaths);
        }
        checkSignal(this.options.signal);
        await capability.deleteEntry(node.entry);
        deletedPaths.push(node.entry.path);
    }

    // ── Phase 4: cancel finalize ───────────────────────────────────────────

    /** An aborted run never leaves a `copied` status: the source was retained. */
    private finalizeCancelled(): void {
        if (!this.options.signal?.aborted) return;
        for (const plan of this.planned) {
            if (plan.result.status === "copied") {
                plan.result.status = "cancelled";
                plan.result.failures.push(t("dialogs.treeTransferSourceRetainedCancelled"));
            }
        }
    }
}
