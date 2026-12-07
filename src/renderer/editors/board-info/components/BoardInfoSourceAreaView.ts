import type { PublishedBoardVersion } from "../../../../ipc/api-param-types";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import type { IOwnedView } from "../../../uikit/shared/vanilla-view";
import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { BoardSourceSectionView } from "./BoardSourceSectionView";
import { BoardZipVersionsSectionView } from "./BoardZipVersionsSectionView";
import type { BoardInfoEditorModel, BoardPropsInfo } from "../BoardInfoEditorModel";
import { showBoardPublishDialog } from "../BoardPublishDialog";
import { t } from "../../../../shared/i18n/t";
import { createTextElement } from "../../../uikit/Text/text-style";
import "../../../uikit/Button/Button.css";

interface Props {
    model: BoardInfoEditorModel;
    info: BoardPropsInfo;
    versions?: PublishedBoardVersion[];
    versionsState?: "idle" | "loading" | "error";
}

export class BoardInfoSourceAreaView extends VanillaView<Props> {
    constructor(props: Props) { super(props, createPanelElement({ direction: "column", gap: "md", align: "stretch" })); }

    protected onMount(): void {
        const { model, info } = this.props;
        if (info.isCatalogInstall && info.sourceDisplayName && info.sourceUrl && info.sourceBranch !== undefined) {
            this.root.append(createTextElement(t("board.trustBoardSource", {
                source: info.sourceDisplayName, url: info.sourceUrl, branch: info.sourceBranch,
            }), { size: "sm", color: "light" }));
        }
        const sourceModel = model.gitSourceModel;
        if (info.isGitInstall && sourceModel) {
            this.add(new BoardSourceSectionView({ model: sourceModel }));
        } else if (info.isCatalogInstall) {
            this.add(new BoardZipVersionsSectionView({ model, info, versions: this.props.versions, versionsState: this.props.versionsState }));
        } else if (!info.missing && model.boardPublishModel) {
            const publishModel = model.boardPublishModel;
            const button = new ButtonView({ name: "board-info-publish", variant: "primary", children: t("board.publish"),
                onClick: () => { void showBoardPublishDialog(publishModel, "publish"); } });
            this.add(button);
        }
    }

    private add<T extends IOwnedView & { mount(): unknown }>(view: T): T {
        const child = this.child(view);
        this.root.append(child.root);
        child.mount();
        return child;
    }
}
