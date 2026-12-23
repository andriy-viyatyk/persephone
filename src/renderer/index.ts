import { AlertsBarView } from "./uikit/Notification/AlertsBar";
import { ProgressOverlayView } from "./uikit/Progress/ProgressOverlayView";
import { dialogsState, isModalOpen } from "./api/dialogs/dialogs-state";
import { DialogsView } from "./ui/dialogs/DialogsView";
import { installBoardDialogController } from "./ui/dialogs/board-dialog-controller";
import { PoppersView } from "./ui/dialogs/poppers/PoppersView";
import { MainPageView } from "./ui/app/MainPageView";
import { SessionWindowView } from "./ui/app/SessionWindowView";
import { appWindow } from "./api/window/window";
import { installGlobalStyles } from "./theme/global-styles";
import { installPageActivationEvents } from "./scripting/ai-vision/page-activation";
import { installBoardWindowIdentity } from "./editors/board/board-window-identity";
import "./editors/register-editors";
import { registerEditorSwitchStrategies } from "./editors/register-switch-strategies";
import { registerTextChromeContributions } from "./editors/register-text-chrome-contributions";
import { registerDialogViews } from "./ui/dialogs/register-dialog-views";
import { registerTreeContextMenuHandlers } from "./ui/link-menus/tree-context-menus";

registerEditorSwitchStrategies();
registerTextChromeContributions();
registerDialogViews();
registerTreeContextMenuHandlers();

export function mount(container: HTMLElement): () => void {
    const disposeGlobalStyles = installGlobalStyles();
    const disposePageActivationEvents = installPageActivationEvents();

    const disposeBoardWindowIdentity = installBoardWindowIdentity();
    // A browser-session window shows only its one browser page; dialogs, progress, alerts and poppers stay for it.
    const mainPage = appWindow.isSessionMode ? new SessionWindowView({}) : new MainPageView({});
    container.append(mainPage.root);
    mainPage.mount();

    const dialogs = new DialogsView(undefined);
    container.append(dialogs.root);
    dialogs.mount();
    const disposeBoardDialogs = installBoardDialogController();

    const progress = new ProgressOverlayView({ dialogOpen: isModalOpen() });
    container.append(progress.root);
    progress.mount();
    const releaseDialogWatch = dialogsState.subscribe(() => progress.update({ dialogOpen: isModalOpen() }));

    // `AlertsBar` is already a native face over `AlertsBarView`.
    // mounting a wrapper would create an unnecessary framework root purely to wrap a vanilla view — the one thing D9 exists to remove.
    // The startup path creates no extra framework root.
    const alerts = new AlertsBarView({});
    container.append(alerts.root);
    alerts.mount();

    const poppers = new PoppersView(undefined);
    container.append(poppers.root);
    poppers.mount();

    return () => {
        disposeBoardDialogs();
        disposePageActivationEvents();
        poppers.dispose();
        poppers.root.remove();
        alerts.dispose();
        alerts.root.remove();
        releaseDialogWatch();
        progress.dispose();
        progress.root.remove();
        dialogs.dispose();
        dialogs.root.remove();
        mainPage.dispose();
        disposeBoardWindowIdentity();
        mainPage.root.remove();
        disposeGlobalStyles();
    };
}
