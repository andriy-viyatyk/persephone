import { startClearButtons, startTooltips } from "@persephone-ui/core";
import { setProgressPlace } from "./controls/progressModel";
import { ignoreFocusBehind } from "./view/frame-press";
import { DialogsView } from "./ui/dialogs/DialogsView";
import { installBoardDialogController } from "./ui/dialogs/board-dialog-controller";
import { PoppersView } from "./ui/dialogs/poppers/PoppersView";
import { MainPageView } from "./ui/app/MainPageView";
import { SessionWindowView } from "./ui/app/SessionWindowView";
import { pages } from "./api/pages";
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
    const stopClearButtons = startClearButtons();
    const stopTooltips = startTooltips();
    const stopIgnoring = ignoreFocusBehind();

    const disposeBoardWindowIdentity = installBoardWindowIdentity();
    // A browser-session window shows only its one browser page; dialogs, progress, alerts and poppers stay for it.
    const mainPage = appWindow.isSessionMode ? new SessionWindowView({}) : new MainPageView({});
    container.append(mainPage.root);
    mainPage.mount();

    const dialogs = new DialogsView(undefined);
    container.append(dialogs.root);
    dialogs.mount();
    const disposeBoardDialogs = installBoardDialogController();

    setProgressPlace(() => ({
        over: mainPage.root.querySelector<HTMLElement>(":scope > .app-content") ?? mainPage.root,
        beside: [...mainPage.root.querySelectorAll<HTMLElement>(".app-header > :not(.system-button)")],
        onFocusLost: pages.focusPageInFront, // the work has opened a page, for example
    }));

    const poppers = new PoppersView(undefined);
    container.append(poppers.root);
    poppers.mount();

    return () => {
        disposeBoardDialogs();
        disposePageActivationEvents();
        stopClearButtons();
        stopTooltips();
        stopIgnoring();
        poppers.dispose();
        poppers.root.remove();
        dialogs.dispose();
        dialogs.root.remove();
        mainPage.dispose();
        disposeBoardWindowIdentity();
        mainPage.root.remove();
        disposeGlobalStyles();
    };
}
