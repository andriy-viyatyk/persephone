import type { TComponentState } from "../../core/state/state";
import type { PublishedBoardVersion } from "../../../ipc/api-param-types";
import { publishedBoards } from "../../api/boards/published-boards";
import { boardInstallRegistry } from "../../api/boards/board-install-registry";
import { boardLifecycle } from "../../api/boards/board-lifecycle";
import type { BoardInfoEditorState, BoardPropsInfo } from "./BoardInfoEditorModel";

export class BoardZipVersionsModel {
    constructor(
        private readonly state: TComponentState<BoardInfoEditorState>,
        private readonly reloadProperties: () => Promise<void>,
    ) {}

    async loadVersions(id: string): Promise<void> {
        this.state.update((state) => { state.versionsState = "loading"; });
        const result = await publishedBoards.getVersions(id);
        this.state.update((state) => {
            if (result) { state.versions = result.versions; state.versionsState = "idle"; }
            else { state.versions = undefined; state.versionsState = "error"; }
        });
    }

    async installBoardVersion(version: PublishedBoardVersion): Promise<void> {
        const props: BoardPropsInfo | undefined = this.state.get().props;
        if (!props?.isCatalogInstall || !props.catalogId) return;
        await boardInstallRegistry.load();
        const installed = boardInstallRegistry.getById(props.catalogId);
        if (installed?.source) return;
        const ok = await boardLifecycle.installVersion({
            root: props.root, id: props.catalogId, name: props.name, archive: version.archive,
            version: version.version, minAppVersion: version.minAppVersion,
        });
        if (ok) await this.reloadProperties();
    }
}
