import { EditorFacadeBase } from "./EditorFacadeBase";
import type {
    IEnvVarSnapshot,
    IEnvVarsEditor,
    IEnvVarsStatus,
} from "../../api/types/env-vars-editor";
import type { EnvVarsEditor, EnvVarsEditorState } from "../../editors/env-vars/EnvVarsEditor";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";

const ENV_VARS_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "env-vars-grid", purpose: "Variable grid of the selected profile.", where: "center, below the profile tabs" },
    { name: "env-vars-profile-tabs", purpose: "Profile tabs.", where: "top of the namespace pane" },
    { name: "env-vars-add-profile", purpose: "Add a profile.", where: "right of the profile tabs" },
    { name: "env-vars-delete-profile", purpose: "Delete the selected profile.", where: "active profile row, right edge" },
    { name: "env-vars-namespace-row", purpose: "Namespace rows (one per namespace).", where: "left column" },
    { name: "env-vars-add-namespace", purpose: "Add a namespace.", where: "bottom of the left column" },
    { name: "env-vars-delete-namespace", purpose: "Delete a namespace.", where: "active namespace row, right edge" },
    { name: "env-vars-unlock", purpose: "Unlock an encrypted file.", where: "center, while locked" },
];

const ENV_VARS_MEMBERS: readonly IAiMember[] = [
    { name: "status", kind: "property", summary: "\"ok\", \"locked\" (encrypted, awaiting password) or \"error\" (see errorMessage)." },
    { name: "encrypted", kind: "property", summary: "Whether the file is encrypted." },
    {
        name: "unlocked", kind: "property", summary: "Whether an encrypted file is decrypted; false for an unencrypted file.",
        help: "Only meaningful when encrypted is true: an unencrypted file reports false because it was never locked.",
    },
    { name: "errorMessage", kind: "property", summary: "Parse error text, or undefined." },
    { name: "namespaces", kind: "property", summary: "Namespace names; undefined while locked or on error." },
    { name: "selectedNamespace", kind: "property", summary: "Selected namespace, or undefined." },
    { name: "profiles", kind: "property", summary: "Profiles of the selected namespace." },
    { name: "selectedProfile", kind: "property", summary: "Selected profile, or undefined." },
    { name: "variables", kind: "property", summary: "{ name, value }[] of the selected profile; values are not redacted." },
    { name: "selectNamespace", kind: "method", signature: "selectNamespace(namespace)", summary: "Select an existing namespace." },
    { name: "selectProfile", kind: "method", signature: "selectProfile(profile)", summary: "Select a profile of the selected namespace." },
    { name: "addNamespace", kind: "method", signature: "addNamespace(name): boolean", summary: "Add a namespace." },
    { name: "deleteNamespace", kind: "method", signature: "deleteNamespace(name)", summary: "Delete a namespace with its profiles after the user confirms.", caution: "deletes data; waits for the user's confirmation" },
    { name: "addProfile", kind: "method", signature: "addProfile(namespace, name): boolean", summary: "Add a profile to a namespace." },
    { name: "deleteProfile", kind: "method", signature: "deleteProfile(namespace, profile)", summary: "Delete a profile with its variables after the user confirms.", caution: "deletes data; waits for the user's confirmation" },
    { name: "showEncryptionDialog", kind: "method", signature: "showEncryptionDialog(message?)", summary: "Ask the user for the password of a locked file; no password passes through the call.", caution: "waits for the user" },
];

const ENV_VARS_HELP = `While locked or on a parse error the collections, selections and variables are undefined; on a valid file empty ones are [].`;

export class EnvVarsEditorFacade extends EditorFacadeBase<EnvVarsEditor> implements IAiVisible, IEnvVarsEditor {
    constructor(
        private readonly editor: EnvVarsEditor,
        readonly id: "env-vars-view",
        readonly name: string,
    ) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "EnvVarsEditor",
            summary: "Environment variables file: namespaces, profiles and variables.",
            members: ENV_VARS_MEMBERS,
            identitySummaries: { id: "Editor id: env-vars-view.", name: "Editor display name." },
            identityIndex: 0,
            help: ENV_VARS_HELP,
            elements: ENV_VARS_ELEMENTS,
            highlightOptions: { all: true },
            summarize: () => ({
                kind: "EnvVarsEditor",
                id: this.id,
                name: this.name,
                status: this.status,
                encrypted: this.encrypted,
                unlocked: this.unlocked,
                namespaceCount: this.namespaces?.length,
                profileCount: this.profiles?.length,
                variableCount: this.variables?.length,
                errorMessage: this.errorMessage,
            }),
        });
    }

    get status(): IEnvVarsStatus | undefined {
        return this.isAttached() ? this.editor.state.get().status : undefined;
    }

    get encrypted(): boolean | undefined {
        return this.isAttached() ? this.editor.host?.encrypted : undefined;
    }

    get unlocked(): boolean | undefined {
        return this.isAttached() ? this.editor.host?.decrypted : undefined;
    }

    get errorMessage(): string | undefined {
        return this.isAttached() ? this.editor.state.get().errorMessage : undefined;
    }

    get namespaces(): string[] | undefined {
        const state = this.parsedState();
        return state ? Object.keys(state.data).sort() : undefined;
    }

    get selectedNamespace(): string | undefined {
        const state = this.parsedState();
        return state?.selectedNamespace || undefined;
    }

    get profiles(): string[] | undefined {
        const state = this.parsedState();
        if (!state) return undefined;
        return Object.keys(state.data[state.selectedNamespace] ?? {});
    }

    get selectedProfile(): string | undefined {
        const state = this.parsedState();
        return state?.selectedProfile || undefined;
    }

    get variables(): IEnvVarSnapshot[] | undefined {
        const state = this.parsedState();
        if (!state) return undefined;
        const record = state.data[state.selectedNamespace]?.[state.selectedProfile] ?? {};
        return Object.entries(record).map(([name, value]) => ({ name, value }));
    }

    selectNamespace(namespace: string): void {
        this.requireNamespace(namespace);
        this.editor.setSelectedNamespace(namespace);
    }

    selectProfile(profile: string): void {
        this.requireAttached("action", () => "Environment variables action unavailable: no page host attached.");
        const state = this.editor.state.get();
        if (state.status !== "ok" || !state.data[state.selectedNamespace]
            || !Object.prototype.hasOwnProperty.call(state.data[state.selectedNamespace], profile)) {
            throw new Error(`Environment variables profile unavailable: no profile with name ${JSON.stringify(profile)}.`);
        }
        this.editor.setSelectedProfile(profile);
    }

    addNamespace(name: string): boolean {
        this.requireAttached("action", () => "Environment variables action unavailable: no page host attached.");
        return this.editor.addNamespace(name);
    }

    deleteNamespace(name: string): Promise<void> {
        this.requireAttached("action", () => "Environment variables action unavailable: no page host attached.");
        return this.editor.deleteNamespace(name);
    }

    addProfile(namespace: string, name: string): boolean {
        this.requireAttached("action", () => "Environment variables action unavailable: no page host attached.");
        return this.editor.addProfile(namespace, name);
    }

    deleteProfile(namespace: string, profile: string): Promise<void> {
        this.requireAttached("action", () => "Environment variables action unavailable: no page host attached.");
        return this.editor.deleteProfile(namespace, profile);
    }

    async showEncryptionDialog(message?: string): Promise<void> {
        this.requireAttached("action", () => "Environment variables action unavailable: no page host attached.");
        const host = this.editor.host;
        if (!host) throw new Error("Environment variables action unavailable: no page host attached.");
        if (!host.encrypted || host.decrypted) {
            throw new Error("Environment variables action unavailable: the file is not locked.");
        }
        await host.showEncryptionDialog(message);
    }

    private isAttached(): boolean {
        return this.editor.page !== null;
    }



    private requireNamespace(namespace: string): void {
        this.requireAttached("action", () => "Environment variables action unavailable: no page host attached.");
        const state = this.editor.state.get();
        if (state.status !== "ok" || !Object.prototype.hasOwnProperty.call(state.data, namespace)) {
            throw new Error(`Environment variables namespace unavailable: no namespace with name ${JSON.stringify(namespace)}.`);
        }
    }

    private parsedState(): EnvVarsEditorState | undefined {
        if (!this.isAttached()) return undefined;
        const state = this.editor.state.get();
        return state.status === "ok" ? state : undefined;
    }
}
