import type { TComponentState } from "../../core/state/state";
import type { PublishedBoardVersion } from "../../../ipc/api-param-types";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";
import { boardInstallRegistry } from "../../api/boards/board-install-registry";
import { boardVersionInstaller } from "../../api/boards/board-version-install";
import type { BoardInfoEditorState, BoardPropsInfo } from "./BoardInfoEditorModel";

export class BoardZipVersionsModel {
    constructor(
        private readonly state: TComponentState<BoardInfoEditorState>,
        private readonly reloadProperties: () => Promise<void>,
    ) {}

    async loadVersions(id: string): Promise<void> {
        this.state.update((state) => { state.versionsState = "loading"; });
        const installed = boardInstallRegistry.getById(id);
        const list = await boardVersionInstaller.listVersions({ id, sourceKey: boardGitCatalog.owningSourceKey(installed) });
        this.state.update((state) => {
            if (list?.kind === "zip") { state.versions = list.versions; state.versionsState = "idle"; }
            else { state.versions = undefined; state.versionsState = "error"; }
        });
    }

    async installBoardVersion(version: PublishedBoardVersion): Promise<void> {
        const props: BoardPropsInfo | undefined = this.state.get().props;
        if (!props?.isCatalogInstall || !props.catalogId) return;
        await boardInstallRegistry.load();
        const installed = boardInstallRegistry.getById(props.catalogId);
        if (!installed) return;
        const ok = await boardVersionInstaller.installZipVersion(installed, version, props.name);
        if (ok) await this.reloadProperties();
    }
}
