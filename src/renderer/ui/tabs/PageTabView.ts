import { EditorId } from "../../../shared/editor-ids";
import { t } from "../../../shared/i18n/t";
import { guard } from "../../core/utils/guard";
import { api } from "../../../ipc/renderer/api";
import type { PageDragData } from "../../../shared/types";
import { parseObject } from "../../core/utils/parse-utils";
import { decodeCategoryLink } from "../../content/tree-providers/tree-provider-link";
import { ContextMenuEvent } from "../../api/events/events";
import { pages } from "../../api/pages";
import { canDrag, tabIsActive, tabIsGrouped, tabMenuAvailability, tabPopoverIsOpen, tabSoundInputs } from "../../api/pages/page-tab-state";
import { browserSessionsStore } from "../../api/browser-sessions/session-store";
import { appWindow } from "../../api/window";
import { settings } from "../../api/settings";
import type { EditorModelInstance as EditorModel } from "../../editors/base/EditorModel";
import { displayPageTitle } from "../../editors/tab-title-registry";
import { editorlessPageTitle } from "../../editors/explorer/page-explorer";
import { onBoardDisplayTextChanged } from "../../api/boards/board-display-text";
import { monacoLanguages } from "../../core/utils/monaco-languages";
import { TraitTypeId, getTraitDragData, hasTraitDragData, setTraitDragData } from "../../core/traits";
import { createEditorIconElement, createFileTypeIconElement, subscribeFileIconElements } from "../../components/icons/icon-elements";
import { createIconElement } from "../../uikit/shared/slots";
import { fillSlot } from "../../uikit/shared/fill-slot";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { IconButtonView } from "../../uikit/IconButton/IconButtonView";
import { attachTooltip, type TooltipAttachment } from "../../uikit/Tooltip/attach-tooltip";
import { openMenu, type MenuHandle } from "../../uikit/Menu/attach-menu";
import type { MenuItem } from "../../uikit/Menu/types";
import { PageTabSessionsButton } from "./PageTabSessionsButton";
import type { PageTabProps } from "./PageTab";
import "./PageTab.css";
import { IncognitoIcon } from "../../theme/language-icons";

interface EditorTabState {
    editor?: string;
    title?: string;
    modified?: boolean;
    language?: string;
    filePath?: string;
    deleted?: boolean;
    password?: unknown;
    encrypted?: boolean;
    temp?: boolean;
    favicon?: string;
    iconKey?: string;
    _anyTabAudible?: boolean;
    pageMuted?: boolean;
}

interface EditorProjection {
    title: string;
    modified: boolean;
    language: string;
    filePath: string;
    deleted: boolean;
    encrypted: boolean;
    temp: boolean;
    iconKey: string;
    anyTabAudible: boolean;
    pageMuted: boolean;
    soundButtonWhenSilent: boolean;
}

function emptyEditorProjection(): EditorProjection {
    return {
        title: t("shell.empty"),
        modified: false,
        language: "",
        filePath: "",
        deleted: false,
        encrypted: false,
        temp: false,
        iconKey: "",
        anyTabAudible: false,
        pageMuted: false,
        soundButtonWhenSilent: false,
    };
}

function selectEditorState(
    state: EditorTabState & { boardRoot?: string; props?: { name?: string } },
    model?: EditorModel | null,
    editor?: EditorModel,
    editorState?: EditorTabState,
    hostState?: EditorTabState,
): EditorProjection {
    const categoryLink = state.editor === EditorId.categoryView && state.filePath
        ? decodeCategoryLink(state.filePath)
        : null;
    return {
        title: !state.editor && (!state.title || state.title === "Empty")
            ? t("shell.empty")
            : categoryLink && !categoryLink.category && state.title === "Folder"
            ? t("shell.folder")
            : displayPageTitle(state, { context: "tab", model, editorStateTitle: editorState?.title }),
        modified: state.modified ?? false,
        language: state.language ?? "",
        filePath: state.filePath ?? "",
        deleted: state.deleted ?? false,
        encrypted: state.encrypted ?? false,
        temp: state.temp ?? false,
        iconKey: state.iconKey ?? "",
        ...tabSoundInputs(editor, editorState ?? state, hostState),
    };
}

function setPresence(element: HTMLElement, name: string, value: boolean): void {
    if (value) element.setAttribute(name, "");
    else element.removeAttribute(name);
}

export class PageTabView extends VanillaView<PageTabProps> {
    private readonly emptyLanguage = document.createElement("span");
    private readonly emptyIconHost = document.createElement("span");
    private readonly titleLabel = document.createElement("span");
    private readonly titleText = document.createTextNode("");
    private readonly encryptionIcon = document.createElement("span");
    private sessionOnlyIcon: HTMLSpanElement | undefined;
    private readonly pinnedTooltipTrigger = document.createElement("span");
    private readonly languageButton: IconButtonView;
    private readonly closeButton: IconButtonView;
    private languageIconHost: HTMLElement | undefined;
    private closeIconHost: HTMLElement | undefined;
    private soundButton: IconButtonView | undefined;
    private readonly sessionsButton: PageTabSessionsButton;
    private languageMenu: MenuHandle | undefined;
    private focusedBeforeLanguageMenu: HTMLElement | null = null;
    private titleTooltip: TooltipAttachment | undefined;
    private pinnedTooltip: TooltipAttachment | undefined;
    private editorUnsubscribe: () => void = () => undefined;
    private workingUnsubscribe: () => void = () => undefined;
    private workingEditor: EditorModel | null = null;
    /** The page whose state the tab is bound to. A restored or recovered page replaces the
     *  PageModel under the same id, so update() must rebind when the model object changes. */
    private boundModel: PageTabProps["model"] | undefined;
    private modelStateUnsubscribe: () => void = () => undefined;
    private iconUnsubscribe: (() => void) | undefined;
    private languageSettingsSubscription: (() => void) | undefined;
    private languageIconCleanup: (() => void) | undefined;
    private closeIconCleanup: (() => void) | undefined;
    private emptyIconCleanup: (() => void) | undefined;
    private currentEditor: EditorModel | null = null;
    private projection: EditorProjection = emptyEditorProjection();
    private isActive = false;
    private isPopoverOpen = false;
    private isGrouped = false;
    private dragEnterCount = 0;

    public constructor(props: PageTabProps) {
        super(props);
        this.emptyLanguage.dataset.part = "empty-language";
        this.emptyLanguage.append(this.emptyIconHost);
        this.titleLabel.dataset.part = "title-label";
        this.encryptionIcon.dataset.part = "encryption-icon";
        this.titleLabel.append(this.encryptionIcon, this.titleText);
        this.pinnedTooltipTrigger.dataset.part = "pinned-tooltip-trigger";
        this.languageButton = new IconButtonView({
            name: "tab-language",
            size: "sm",
            title: "",
            icon: "close",
            onClick: (event) => this.onLanguageClick(event),
        });
        this.closeButton = new IconButtonView({
            name: "tab-close",
            size: "sm",
            title: t("shell.closePage"),
            icon: "close",
            ...{"data-part": "close-button"},
            onClick: () => this.closeClick(),
        });
        this.sessionsButton = new PageTabSessionsButton({ page: props.model });
    }

    protected onMount(): void {
        this.root.dataset.type = "page-tab";
        this.root.dataset.name = "page-tab";
        this.root.draggable = true;
        // The trigger is NOT appended here. It is `position: absolute; inset: 0` and is only
        // rendered for a pinned tab with a file path, matching the original JSX. A pinned tab's
        // root is `position: sticky`, which makes it the trigger's containing block; an unpinned
        // root is unpositioned, so an unconditionally appended trigger resolves against the
        // nearest positioned ancestor — `.app-header` — and covers the whole title bar. Being
        // `-webkit-app-region: none` and on top, it then swallows every tab grab and the window
        // drags instead of the tab reordering. `syncPinnedTooltip` owns attach/detach.
        this.root.append(this.titleLabel, this.closeButton.root);

        this.child(this.languageButton).mount();
        this.child(this.closeButton).mount();
        this.child(this.sessionsButton).mount();
        this.languageIconHost = this.languageButton.root.querySelector<HTMLElement>('[data-part="icon"]') ?? undefined;
        this.closeIconHost = this.closeButton.root.querySelector<HTMLElement>('[data-part="icon"]') ?? undefined;

        this.listen(this.root, "click", (event) => this.handleClick(event));
        this.listen(this.root, "contextmenu", (event) => this.handleContextMenu(event));
        this.listen(this.root, "dragstart", (event) => this.handleDragStart(event));
        this.listen(this.root, "dragend", (event) => this.handleDragEnd(event));
        this.listen(this.root, "drop", (event) => this.handleDrop(event));
        this.listen(this.root, "dragenter", (event) => this.handleDragEnter(event));
        this.listen(this.root, "dragover", (event) => this.handleDragOver(event));
        this.listen(this.root, "dragleave", () => this.handleDragLeave());
        this.listen(this.encryptionIcon, "click", () => this.encryptionClick());

        this.titleTooltip = attachTooltip(this.titleLabel, {
            content: null,
            placement: "bottom",
            delayShow: 1500,
        });
        this.iconUnsubscribe = subscribeFileIconElements(() => this.updateIcons());
        this.own(() => this.iconUnsubscribe?.());
        this.own(onBoardDisplayTextChanged(() => {
            if (this.currentEditor) this.applyEditorProjection(this.projectEditorState(this.currentEditor));
        }));
        this.languageSettingsSubscription = this.ownSubscription(settings.watch("tab-recent-languages", () => this.updateLanguageMenu()));
        this.bindModelState();
        this.bind(
            pages.state,
            (state) => ({
                active: tabIsActive(state, this.props.model.id),
                grouped: tabIsGrouped(state, this.props.model.id),
                popoverOpen: tabPopoverIsOpen(state, this.props.model.id),
            }),
            ({ active, grouped, popoverOpen }) => {
                this.isActive = active;
                this.isGrouped = grouped;
                this.isPopoverOpen = popoverOpen;
                this.updateView();
            },
        );
        this.bind(browserSessionsStore.state, (state) => state.sessions, () => this.syncSessionsButton());
        this.syncEditorSubscription();
        this.syncWorkingSubscription();
        this.updateView();
    }

    protected onUpdate(props: PageTabProps): void {
        // VanillaView.update() assigns this.props before calling onUpdate, so compare against
        // the model the tab is actually bound to.
        if (props.model !== this.boundModel) {
            this.bindModelState();
            this.syncEditorSubscription();
            this.syncWorkingSubscription();
        }
        this.updateView();
    }

    protected onDispose(): void {
        this.languageMenu?.dispose();
        this.languageMenu = undefined;
        this.pinnedTooltip?.dispose();
        this.titleTooltip?.dispose();
        this.editorUnsubscribe();
        this.workingUnsubscribe();
        this.soundButton?.dispose();
        this.soundButton = undefined;
        this.languageIconCleanup?.();
        this.closeIconCleanup?.();
        this.emptyIconCleanup?.();
    }

    private bindModelState(): void {
        this.modelStateUnsubscribe();
        this.boundModel = this.props.model;
        this.modelStateUnsubscribe = this.bind(
            this.props.model.state,
            (state) => ({ pinSide: state.pinSide, mainEditorId: state.mainEditorId, version: state.version }),
            () => {
                this.syncEditorSubscription();
                this.syncWorkingSubscription();
                this.updateView();
            },
        );
    }

    private syncEditorSubscription(): void {
        const editor = this.props.model.mainEditor;
        if (editor === this.currentEditor) return;
        this.editorUnsubscribe();
        this.currentEditor = editor;
        this.projection = emptyEditorProjection();
        if (editor) {
            this.projection = this.projectEditorState(editor);
            const updateProjection = (): void => this.applyEditorProjection(this.projectEditorState(editor));
            const editorUnsubscribe = editor.state.subscribe(updateProjection);
            const hostUnsubscribe = editor.contentHost?.state.subscribe(updateProjection);
            this.editorUnsubscribe = this.ownSubscription(() => {
                editorUnsubscribe();
                hostUnsubscribe?.();
            });
        }
        this.updateView();
    }

    private syncWorkingSubscription(): void {
        const editor = this.props.model.mainEditor;
        if (editor === this.workingEditor) return;
        this.workingUnsubscribe();
        this.workingEditor = editor;
        setPresence(this.emptyLanguage, "data-working", false);
        if (this.languageIconHost) setPresence(this.languageIconHost, "data-working", false);
        if (!editor) return;
        this.applyWorkingIndicator(editor.workingState.get());
        this.workingUnsubscribe = editor.workingState.subscribe(
            () => this.applyWorkingIndicator(editor.workingState.get()),
        );
    }

    private applyWorkingIndicator(working: boolean): void {
        setPresence(this.emptyLanguage, "data-working", false);
        if (this.languageIconHost) setPresence(this.languageIconHost, "data-working", false);
        if (!working) return;
        const host = this.currentEditor?.noLanguage ? this.emptyLanguage : this.languageIconHost;
        if (host) setPresence(host, "data-working", true);
    }

    private projectEditorState(editor: EditorModel): EditorProjection {
        const model = this.props.model.mainEditor;
        const hostState = editor.contentHost?.state.get() as EditorTabState | undefined;
        const editorState = editor.state.get() as EditorTabState & { boardRoot?: string; props?: { name?: string } };
        const state = {
            ...editorState,
            ...hostState,
            title: editor.displayTitle,
        } as EditorTabState & { boardRoot?: string; props?: { name?: string } };
        return selectEditorState(state, model, editor, editorState, hostState);
    }

    private applyEditorProjection(next: EditorProjection): void {
        this.projection = next;
        this.updateView();
    }

    private updateView(): void {
        const page = this.props.model;
        const lockedBoard = page.isLockedBoardPage;
        this.root.dataset.pageId = page.id;
        this.root.dataset.mode = this.props.mode;
        const pinned = page.pinned;
        const textHost = pages.query.getTextFileHost(page.id);
        const encrypted = Boolean(textHost?.encrypted);
        const decrypted = Boolean(textHost?.decrypted);
        const hasEncryption = encrypted || decrypted;
        const editor = this.currentEditor ?? page.mainEditor;

        setPresence(this.root, "data-active", this.isActive);
        setPresence(this.root, "data-locked-board", lockedBoard);
        setPresence(this.root, "data-modified", this.projection.modified);
        setPresence(this.root, "data-temp", this.projection.temp);
        setPresence(this.root, "data-deleted", this.projection.deleted);
        setPresence(this.root, "data-pinned", pinned);
        setPresence(this.root, "data-grouped", this.isGrouped);
        setPresence(this.root, "data-has-encryption", hasEncryption);
        setPresence(this.root, "data-popover-open", this.props.mode === "right" && this.isPopoverOpen);
        this.root.draggable = canDrag(page);
        if (this.props.mode === "main" && page.pinSide === "left" && this.props.pinnedLeft !== undefined) this.root.style.left = `${this.props.pinnedLeft}px`;
        else this.root.style.removeProperty("left");

        this.syncEditorKind(editor);
        // A page with no main editor is "Empty" unless its Explorer names it (a board tree page, US-2353).
        const title = this.currentEditor ? this.projection.title : editorlessPageTitle(page) ?? this.projection.title;
        this.titleText.data = pinned || this.props.mode === "right" ? "" : title;
        this.encryptionIcon.textContent = encrypted ? "🔒" : "🔓";
        this.encryptionIcon.title = encrypted ? t("shell.decryptFile") : t("shell.encryptFile");
        this.encryptionIcon.hidden = !hasEncryption;
        this.syncSessionOnlyIcon(Boolean(page.sessionPrivacy));
        this.titleTooltip?.update({
            content: this.props.mode === "right"
                ? this.projection.filePath || title
                : !pinned && this.projection.filePath ? this.projection.filePath : null,
            placement: "bottom",
            delayShow: 1500,
        });
        this.syncPinnedTooltip(pinned || this.props.mode === "right", this.projection.filePath || title);
        this.syncSoundButton();
        this.syncSessionsButton();
        this.closeButton.update({
            name: "tab-close",
            size: "sm",
            title: this.isGrouped ? t("shell.ungroup") : t("shell.closePage"),
            icon: "close",
            ...{"data-part": "close-button"},
            onClick: () => this.closeClick(),
        });
        this.closeButton.root.hidden = !canDrag(page);
        this.updateIcons();
        this.updateCloseIcon();
    }

    private syncSessionOnlyIcon(sessionOnly: boolean): void {
        if (!sessionOnly) {
            this.sessionOnlyIcon?.remove();
            this.sessionOnlyIcon = undefined;
            return;
        }
        if (!this.sessionOnlyIcon) {
            this.sessionOnlyIcon = document.createElement("span");
            this.sessionOnlyIcon.dataset.part = "session-only-icon";
            this.sessionOnlyIcon.dataset.name = "tab-session-only";
            this.sessionOnlyIcon.append(IncognitoIcon.createElement({ width: 13, height: 13 }));
            this.titleLabel.insertBefore(this.sessionOnlyIcon, this.titleText);
        }
        this.sessionOnlyIcon.title = t("shell.sessionOnlyPage");
    }

    private syncEditorKind(editor: EditorModel | null): void {
        const noLanguage = Boolean(editor?.noLanguage);
        setPresence(this.emptyLanguage, "data-with-icon", Boolean(editor?.getIconElement));
        if (noLanguage) {
            if (this.languageButton.root.parentNode) this.languageButton.root.remove();
            if (!this.emptyLanguage.parentNode) this.root.insertBefore(this.emptyLanguage, this.titleLabel);
        } else {
            if (this.emptyLanguage.parentNode) this.emptyLanguage.remove();
            if (!this.languageButton.root.parentNode) this.root.insertBefore(this.languageButton.root, this.titleLabel);
            this.languageButton.update({
                name: "tab-language",
                size: "sm",
                title: this.projection.language,
                icon: "close",
                onClick: (event) => this.onLanguageClick(event),
            });
        }
    }

    private syncPinnedTooltip(pinned: boolean, filePath: string): void {
        const shouldShow = pinned && Boolean(filePath);
        // Keep the element's presence in step with the tooltip: first child when shown, detached
        // otherwise, so it can never escape its tab's containing block.
        if (shouldShow && this.pinnedTooltipTrigger.parentNode !== this.root) {
            this.root.prepend(this.pinnedTooltipTrigger);
        } else if (!shouldShow && this.pinnedTooltipTrigger.parentNode) {
            this.pinnedTooltipTrigger.remove();
        }
        if (shouldShow && !this.pinnedTooltip) {
            this.pinnedTooltip = attachTooltip(this.pinnedTooltipTrigger, {
                content: filePath,
                placement: "bottom",
                delayShow: 1500,
            });
        } else if (!shouldShow) {
            this.pinnedTooltip?.dispose();
            this.pinnedTooltip = undefined;
        } else {
            this.pinnedTooltip?.update({ content: filePath, placement: "bottom", delayShow: 1500 });
        }
    }

    private syncSoundButton(): void {
        const show = this.projection.anyTabAudible || this.projection.pageMuted || this.projection.soundButtonWhenSilent;
        if (show && !this.soundButton) {
            this.soundButton = this.child(new IconButtonView({
                name: "tab-sound",
                size: "sm",
                ...{"data-part": "sound-button"},
                active: this.projection.anyTabAudible || this.projection.pageMuted || undefined,
                title: this.projection.pageMuted ? t("shell.unmutePage") : t("shell.mutePage"),
                icon: this.projection.pageMuted
                    ? createIconElement("volume-muted")
                    : createIconElement("volume"),
                onClick: (event) => {
                    event.stopPropagation();
                    (this.currentEditor as { toggleMuteAll?: () => void } | null)?.toggleMuteAll?.();
                },
            }));
            this.soundButton.mount();
            this.root.insertBefore(this.soundButton.root, this.closeButton.root);
        } else if (!show && this.soundButton) {
            this.soundButton.dispose();
            this.soundButton.root.remove();
            this.soundButton = undefined;
        } else if (this.soundButton) {
            this.soundButton.update({
                name: "tab-sound",
                size: "sm",
                ...{"data-part": "sound-button"},
                active: this.projection.anyTabAudible || this.projection.pageMuted || undefined,
                title: this.projection.pageMuted ? t("shell.unmutePage") : t("shell.mutePage"),
                icon: this.projection.pageMuted
                    ? createIconElement("volume-muted")
                    : createIconElement("volume"),
                onClick: (event) => {
                    event.stopPropagation();
                    (this.currentEditor as { toggleMuteAll?: () => void } | null)?.toggleMuteAll?.();
                },
            });
        }
    }

    /** The button sits before the sound button and exists only while the page owns browser sessions. */
    private syncSessionsButton(): void {
        const owns = this.sessionsButton.sync(this.props.model, browserSessionsStore.state.get().sessions);
        const root = this.sessionsButton.root;
        if (owns && root.parentNode !== this.root) this.root.insertBefore(root, this.soundButton?.root ?? this.closeButton.root);
        else if (!owns && root.parentNode) root.remove();
    }

    private updateIcons(): void {
        const editor = this.currentEditor;
        if (editor?.noLanguage) {
            this.emptyIconCleanup = fillSlot(
                this.emptyIconHost,
                createEditorIconElement({
                    noLanguage: true,
                    getIconElement: editor.getIconElement,
                })?.element ?? null,
            );
            this.languageIconCleanup = fillSlot(this.languageIconHost ?? this.emptyIconHost, null);
        } else {
            this.emptyIconCleanup = fillSlot(this.emptyIconHost, null);
            this.languageIconCleanup = fillSlot(
                this.languageIconHost ?? this.emptyIconHost,
                createEditorIconElement({
                    language: this.projection.language,
                    title: this.projection.title,
                })?.element ?? null,
            );
        }
        this.applyWorkingIndicator(this.workingEditor?.workingState.get() ?? false);
    }

    private updateCloseIcon(): void {
        if (!this.closeIconHost) return;
        // Keep both SVGs as fragment siblings: the tab CSS and data-name contract target these
        // exact data-part values, so the attributes must live on the DOM elements themselves.
        const icon = document.createDocumentFragment();
        const closeIcon = createIconElement(this.isGrouped ? "group" : "close");
        closeIcon.dataset.part = "close-icon";
        const modifiedIcon = createIconElement("circle");
        modifiedIcon.dataset.part = "modified-icon";
        icon.append(closeIcon, modifiedIcon);
        this.closeIconCleanup = fillSlot(this.closeIconHost, icon);
    }

    private onLanguageClick(event: MouseEvent): void {
        if (this.props.mode === "right") return;
        // Capture BEFORE `showPage`. `pages.showPage` notifies synchronously, which runs this
        // view's own active-state binding and flips `this.isActive` to true mid-handler — so reading
        // it afterwards always says "active" and the menu opens on the very first click. A tab must
        // be activated first and only reveal its buttons on a second click, which is why pinned tabs
        // can afford to be icon-width. The previous renderer was immune because `isActive` was a value
        // captured in that render's closure, not a mutable field.
        const wasActive = this.isActive;
        if (!wasActive && event.ctrlKey) {
            this.handleClick(event);
            return;
        }
        const pageId = this.props.model.id;
        pages.navigation.showPage(pageId);
        if (!wasActive) return;
        this.focusedBeforeLanguageMenu = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        const anchor = event.currentTarget as Element;
        const options = {
            items: this.getLanguageMenuItems(),
            placement: "bottom-start" as const,
            offset: [-4, 4] as [number, number],
            onClose: () => {
                this.languageMenu = undefined;
                this.focusedBeforeLanguageMenu?.focus();
                this.focusedBeforeLanguageMenu = null;
            },
        };
        if (this.languageMenu) this.languageMenu.update(options);
        else this.languageMenu = openMenu(anchor, options);
    }

    private updateLanguageMenu(): void {
        if (!this.languageMenu || !this.languageIconHost) return;
        this.languageMenu.update({
            items: this.getLanguageMenuItems(),
            placement: "bottom-start",
            offset: [-4, 4],
            onClose: () => {
                this.languageMenu = undefined;
                this.focusedBeforeLanguageMenu?.focus();
                this.focusedBeforeLanguageMenu = null;
            },
        });
    }

    private setActiveLanguage(language: string): void {
        const currentActive = settings.get("tab-recent-languages");
        settings.set("tab-recent-languages", [language, ...currentActive.filter((item) => item !== language)]);
    }

    private getLanguageMenuItems(): MenuItem[] {
        const editor = this.currentEditor;
        if (!editor) return [];
        const currentLanguage = this.projection.language;
        const activeLanguages = settings.get("tab-recent-languages");
        const items = monacoLanguages.map((language) => ({
            id: language.id,
            label: language.aliases[0] || language.id,
            icon: createFileTypeIconElement({ language: language.id }),
            onClick: () => {
                editor.changeLanguage(language.id);
                this.setActiveLanguage(language.id);
            },
            selected: currentLanguage === language.id,
        })).sort((a, b) => a.label.localeCompare(b.label));
        const first = items.find((item) => item.id === "plaintext");
        const recent = items
            .filter((item) => item.id !== "plaintext" && activeLanguages.includes(item.id))
            .sort((a, b) => activeLanguages.indexOf(a.id) - activeLanguages.indexOf(b.id));
        const inactive = items.filter((item) => item.id !== "plaintext" && !activeLanguages.includes(item.id));
        return [...(first ? [first] : []), ...recent, ...inactive];
    }

    private handleContextMenu(event: MouseEvent): void {
        const page = this.props.model;
        const editorInstance = page.mainEditor;
        const ctxEvent = ContextMenuEvent.fromNativeEvent(event, "page-tab");
        const availability = tabMenuAvailability(page, this.props.mode);
        const menuItems: MenuItem[] = [];
        if (availability.lockedBoard) {
            const editorItems = editorInstance?.onGetMenuItems() ?? [];
            ctxEvent.items.push(...editorItems);
            return;
        }
        if (availability.unpin) {
            menuItems.push({
                label: t("shell.unpin"),
                id: "page-tab-unpin",
                onClick: () => pages.layout.unpinTab(page.id),
            });
        }
        if (availability.pinLeft) {
            menuItems.push({
                label: t("shell.pinTabToLeft"),
                id: "page-tab-pin-to-left",
                onClick: () => pages.layout.pinTab(page.id, "left"),
            });
        }
        if (availability.pinRight) {
            menuItems.push({
                label: t("shell.pinTabToRight"),
                id: "page-tab-pin-to-right",
                onClick: () => pages.layout.pinTab(page.id, "right"),
            });
        }
        if (availability.close) {
            menuItems.push({
                label: t("shell.closeTab"),
                id: "page-tab-close",
                onClick: () => page.close(),
            });
        }
        if (availability.closeOthers) {
            menuItems.push({
                label: t("shell.closeOtherTabs"),
                id: "page-tab-close-other",
                disabled: pages.state.get().pages.length <= 1,
                onClick: () => pages.lifecycle.closeOtherPages(page.id),
                startGroup: page.pinned,
            });
        }
        if (availability.closeRight) {
            menuItems.push({
                label: t("shell.closeTabsToTheRight"),
                id: "page-tab-close-to-right",
                disabled: pages.query.isLastPage(page.id),
                onClick: () => pages.lifecycle.closeToTheRight(page.id),
            });
        }
        if (availability.detach) {
            menuItems.push({
                label: t("shell.openInNewWindow"),
                id: "page-tab-open-in-new-window",
                disabled: availability.detachDisabled,
                onClick: () => api.addDragEvent(this.getDragData()),
            });
        }
        if (availability.duplicate) menuItems.push({
            label: t("shell.duplicateTab"),
            id: "page-tab-duplicate",
            icon: createIconElement("duplicate"),
            onClick: () => { void guard(t("api.failedToDuplicatePage"), () => pages.lifecycle.duplicatePage(page.id)); },
            startGroup: page.pinned,
        });
        const editorItems = editorInstance?.onGetMenuItems() ?? [];
        if (editorItems.length) {
            editorItems[0] = { ...editorItems[0], startGroup: true };
            menuItems.push(...editorItems);
        }
        ctxEvent.items.push(...menuItems);
    }

    private getDragData(drop = false): PageDragData {
        return {
            sourceWindowIndex: drop ? undefined : appWindow.windowIndex,
            targetWindowIndex: drop ? appWindow.windowIndex : undefined,
            page: this.props.model.getDescriptor(),
        };
    }

    private handleDragStart(event: DragEvent): void {
        const page = this.props.model;
        if (!canDrag(page)) {
            event.preventDefault();
            return;
        }
        setTraitDragData(event.dataTransfer!, TraitTypeId.PageTab, { key: page.id });
        // A session-only page reorders in this window (trait data above) but cannot go to another one.
        if (page.pinSide !== "right" && !page.isInert && !page.sessionPrivacy) event.dataTransfer!.setData("application/persephone-tab", JSON.stringify(this.getDragData()));
    }

    private handleDragEnd(event: DragEvent): void {
        if (this.props.model.isLockedBoardPage || this.props.model.isInert || this.props.model.pinSide === "right" || this.props.model.pinned || this.props.model.sessionPrivacy) return;
        const droppedOutside = event.clientX < 0
            || event.clientX > window.innerWidth
            || event.clientY < 0
            || event.clientY > window.innerHeight;
        if (droppedOutside) {
            const dropData = this.getDragData();
            dropData.dropPosition = { x: event.screenX, y: event.screenY };
            api.addDragEvent(dropData);
        }
    }

    private handleDrop(event: DragEvent): void {
        this.dragEnterCount = 0;
        this.root.removeAttribute("data-drag-over");
        const targetId = this.props.model.id;
        const dataStr = event.dataTransfer?.getData("application/persephone-tab");
        const tabData = parseObject(dataStr) as { sourceWindowIndex?: number } | undefined;
        if (this.props.mode === "right" && tabData?.sourceWindowIndex !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (tabData?.sourceWindowIndex !== undefined && tabData.sourceWindowIndex !== appWindow.windowIndex) {
            api.addDragEvent(this.getDragData(true));
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        const payload = getTraitDragData(event.dataTransfer!);
        if (payload?.typeId !== TraitTypeId.PageTab) return;
        const sourceId = (payload.data as { key: string }).key;
        if (!canDrag(pages.query.findPage(sourceId))) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (sourceId !== targetId && (this.props.mode !== "right" || pages.query.isRightPinned(sourceId))) {
            pages.layout.moveTab(sourceId, targetId);
        }
        event.preventDefault();
        event.stopPropagation();
    }

    private handleDragEnter(event: DragEvent): void {
        this.dragEnterCount++;
        if (!hasTraitDragData(event.dataTransfer!)) return;
        event.preventDefault();
        event.dataTransfer!.dropEffect = "move";
        this.root.setAttribute("data-drag-over", "");
    }

    private handleDragOver(event: DragEvent): void {
        if (!hasTraitDragData(event.dataTransfer!)) return;
        event.preventDefault();
        event.dataTransfer!.dropEffect = "move";
    }

    private handleDragLeave(): void {
        this.dragEnterCount--;
        if (this.dragEnterCount <= 0) {
            this.dragEnterCount = 0;
            this.root.removeAttribute("data-drag-over");
        }
    }

    private closeClick(): void {
        const page = this.props.model;
        if (!canDrag(page)) return;
        if (this.isGrouped) {
            pages.layout.ungroup(page.id);
            pages.navigation.showPage(page.id);
        } else {
            page.close();
        }
    }

    private handleClick(event: MouseEvent): void {
        const pageId = this.props.model.id;
        if (this.props.mode === "right") {
            if (event.ctrlKey) return;
            pages.togglePopover(pageId);
            return;
        }
        if (event.ctrlKey) {
            const activeId = pages.query.activePage?.id;
            if (activeId !== pageId) pages.layout.groupTabs(activeId, pageId, true);
        }
        pages.navigation.showPage(pageId);
    }

    private encryptionClick(): void {
        const textHost = pages.query.getTextFileHost(this.props.model.id);
        if (textHost?.encrypted) textHost.showEncryptionDialog();
        else if (textHost?.decrypted) textHost.encryptWithCurrentPassword();
    }
}
