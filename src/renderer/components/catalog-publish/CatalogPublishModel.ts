import type { CatalogChangedFile, CatalogKindPublishRequest, CatalogKindPublishResult, CatalogKindReleaseResult, CatalogPublishFile } from "../../../shared/catalog/catalog-publish";
import type { CatalogInstallRecord } from "../../../shared/catalog/catalog-install";
import type { OnDemandCatalogKind } from "../../../shared/catalog/catalog-result";
export type CatalogPublishAction = "publish" | "release";
/** What the dialog asks of the catalog lifecycle that opened it. */
export interface CatalogPublishHost {
    readonly kind: OnDemandCatalogKind;
    publishItem(request: CatalogKindPublishRequest): Promise<CatalogKindPublishResult>;
    releaseItem(record: CatalogInstallRecord, input: { include: string[]; reviewed: CatalogChangedFile[]; version: string; pullRequest: boolean; notes: string }): Promise<CatalogKindReleaseResult>;
    /** `sourceKey`: the repository that was published or released to. */
    afterPublish(sourceKey: string): Promise<void>;
}
export interface CatalogPublishSurfaceOptions {
    host: CatalogPublishHost;
    id: string;
    root: string;
    path: string;
    action: CatalogPublishAction;
    record?: CatalogInstallRecord;
    onChanged: () => Promise<void>;
}
export interface CatalogPublishState {
    action: "publish" | "push" | "release";
    sources: { key: string; label: string }[];
    sourceKey: string;
    files: CatalogPublishFile[];
    /** Tracked changes that go along; empty for Publish. */
    changed?: CatalogChangedFile[];
    selected: string[];
    version: string;
    notes: string;
    pullRequest: boolean;
    loading: boolean;
    busy: boolean;
    error?: string;
    outcome?: CatalogKindPublishResult | CatalogKindReleaseResult;
    message?: string;
    identityRequired?: boolean;
    identityName?: string;
    identityEmail?: string;
    versionSuggestionInvalid?: boolean;
}

export interface CatalogPublishOutcomeDisplay { text: string; kind: string; url?: string; guidance?: string; }

export interface CatalogPublishPolicy {
    readonly title: string;
    readonly kindLabel: string;
    readonly dataNamePrefix: string;
    readonly sourceSelectName: string;
    readonly versionPrompt: string;
    readonly dataNames: Record<string, string>;
    readonly submitLabel: string;
    readonly noSourcesText?: string;
    readonly reviewSummaryText?: (count: number) => string;
    readonly workingText?: string;
    readonly identityNotice?: string;
    readonly versionWarning?: string;
    readonly pushMessagePlaceholder?: string;
    readonly releaseNotesPlaceholder?: string;
    readonly fileRowType?: string;
    readonly defaultPath?: string;
    readonly identityRequired?: boolean;
    readonly identityName?: string;
    readonly identityEmail?: string;
    getState(): CatalogPublishState;
    subscribe(listener: () => void): () => void;
    open(): Promise<void>;
    selectSource(sourceKey: string): Promise<void>;
    setSelected(path: string, checked: boolean): void;
    setVersion(version: string): void;
    setNotes(notes: string): void;
    setPullRequest(value: boolean): void;
    setMessage?(message: string): void;
    setIdentityName?(value: string): void;
    setIdentityEmail?(value: string): void;
    submit(): Promise<void>;
    retryAsPullRequest(): Promise<void>;
    configureIdentityAndRetry?(): Promise<void>;
    outcomeText(outcome: unknown): CatalogPublishOutcomeDisplay;
}


/** The view's model stays neutral; each feature injects its labels, review and operation coordinator. */
export class CatalogPublishModel {
    constructor(readonly policy: CatalogPublishPolicy) {}
    get state(): CatalogPublishState { return this.policy.getState(); }
    get kindLabel(): string { return this.policy.kindLabel; }
    get sourceSelectName(): string { return this.policy.sourceSelectName; }
    get title(): string { return this.policy.title; }
    get dataNamePrefix(): string { return this.policy.dataNamePrefix; }
    get versionPrompt(): string { return this.policy.versionPrompt; }
    get defaultPath(): string | undefined { return this.policy.defaultPath; }
    subscribe(listener: () => void): () => void { return this.policy.subscribe(listener); }
    open(): Promise<void> { return this.policy.open(); }
    selectSource(key: string): Promise<void> { return this.policy.selectSource(key); }
    setSelected(path: string, checked: boolean): void { this.policy.setSelected(path, checked); }
    setVersion(value: string): void { this.policy.setVersion(value); }
    setNotes(value: string): void { this.policy.setNotes(value); }
    setMessage(value: string): void { this.policy.setMessage?.(value); }
    setPullRequest(value: boolean): void { this.policy.setPullRequest(value); }
    setIdentityName(value: string): void { this.policy.setIdentityName?.(value); }
    setIdentityEmail(value: string): void { this.policy.setIdentityEmail?.(value); }
    submit(): Promise<void> { return this.policy.submit(); }
    retryAsPullRequest(): Promise<void> { return this.policy.retryAsPullRequest(); }
    configureIdentityAndRetry(): Promise<void> { return this.policy.configureIdentityAndRetry?.() ?? Promise.resolve(); }
    outcomeText(outcome: unknown): CatalogPublishOutcomeDisplay { return this.policy.outcomeText(outcome); }
}
