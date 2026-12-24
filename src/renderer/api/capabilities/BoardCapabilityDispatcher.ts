import { BoardRoot } from "../../../shared/board/board-root";
import {
    type CapabilityOutcome,
    type CapabilityRegistration,
    type IntentRequest,
} from "../../../ipc/capability-bus-channels";
import { CapabilityError, toCapabilityError } from "../capability-error";
import { pages } from "../pages";
import type { PageModel } from "../pages/PageModel";
import type { SourceSessionRequest } from "../pages/page-source-session";

export interface BoardCapabilityFrame {
    readonly boardRoot: string;
    readonly pageId: string;
    readonly generation: number;
    readonly iframe: HTMLIFrameElement;
    readonly contentWindow: Window;
    ready: boolean;
    dispatch(request: IntentRequest, initial?: boolean): Promise<unknown>;
    cancel(requestId: string): void;
}

type DispatchRoute = {
    readonly registration: CapabilityRegistration;
    readonly request: IntentRequest;
    readonly root: string;
    /** Marks the page when this route opens a new one; an already open page is never marked. */
    readonly sourceSession?: SourceSessionRequest;
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: CapabilityError) => void;
    queue?: PageQueue;
    active: boolean;
    /** This request created its page, so its `discardPage` may close it. */
    openedPage?: boolean;
    /** The frame whose init message carries this request. */
    handshake?: BoardCapabilityFrame;
};

/** The unsettled requests of one page that shows one board. */
interface PageQueue {
    readonly page: PageModel;
    readonly root: string;
    readonly routes: DispatchRoute[];
    release(): void;
}

function boardRootOf(registration: CapabilityRegistration): string | undefined {
    return registration.origin === "board" ? registration.boardRoot : undefined;
}

function capabilityTitle(registration: CapabilityRegistration, request: IntentRequest): string {
    const payload = request.payload;
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
        const title = (payload as { title?: unknown }).title;
        if (typeof title === "string" && title.trim()) return title;
    }
    return registration.boardName || "Untitled Board";
}

class BoardCapabilityDispatcher {
    private readonly frames = new Map<string, BoardCapabilityFrame>();
    private readonly routes = new Map<string, DispatchRoute>();
    /** Requests waiting for a board page that is still opening, by root key. */
    private readonly openings = new Map<string, DispatchRoute[]>();
    private readonly queues = new Map<string, PageQueue>();

    registerFrame(frame: BoardCapabilityFrame): void {
        this.frames.set(frame.pageId, frame);
    }

    unregisterFrame(pageId: string, frame?: BoardCapabilityFrame): void {
        if (!frame || this.frames.get(pageId) === frame) this.frames.delete(pageId);
    }

    takeInitialIntent(pageId: string): IntentRequest | undefined {
        const queue = this.queues.get(pageId);
        const route = queue?.routes[0];
        const frame = queue && this.frameFor(queue);
        if (!route || !frame || route.active) return undefined;
        route.handshake = frame;
        return route.request;
    }

    /** `selectedPageId` is main's link-handler page choice; it is used only while it is still a page of this board here. */
    dispatch(
        registration: CapabilityRegistration,
        request: IntentRequest,
        selectedPageId?: string,
        sourceSession?: SourceSessionRequest,
    ): Promise<unknown> {
        const root = boardRootOf(registration);
        if (!root) {
            return Promise.reject(new CapabilityError(
                "no-handler",
                "The capability handler board is unavailable.",
            ));
        }
        return new Promise((resolve, reject) => {
            const route: DispatchRoute = { registration, request, root, sourceSession, resolve, reject, active: false };
            this.routes.set(request.requestId, route);
            this.place(route, selectedPageId);
        });
    }

    cancel(registration: CapabilityRegistration, requestId: string): void {
        const route = this.routes.get(requestId);
        if (!route || route.registration !== registration) return;
        const queue = route.queue;
        if (route.active && queue) {
            try { this.frames.get(queue.page.id)?.cancel(requestId); } catch { /* best effort */ }
        }
        this.settle(route, new CapabilityError("cancelled", "Capability invocation was cancelled."));
        if (queue) this.drain(queue);
    }

    activeRequestForPage(pageId: string): string | undefined {
        const route = this.queues.get(pageId)?.routes[0];
        return route?.active ? route.request.requestId : undefined;
    }

    markFrameReady(pageId: string, generation: number): void {
        const queue = this.queues.get(pageId);
        if (queue && this.frames.get(pageId)?.generation === generation) this.drain(queue);
    }

    failFrame(pageId: string, generation: number, error: CapabilityError): void {
        const queue = this.queues.get(pageId);
        if (!queue || this.frameFor(queue)?.generation !== generation) return;
        this.settle(queue.routes[0], error);
    }

    private place(route: DispatchRoute, selectedPageId?: string): void {
        if (!route.registration.alwaysOpensNewPage) {
            const waiting = this.openings.get(BoardRoot.from(route.root).key);
            if (waiting) { waiting.push(route); return; }
            const shown = pages.boardPageRouter.findPagesByBoardRoot(route.root);
            const page = shown.find((candidate) => candidate.id === selectedPageId) ?? shown[0];
            if (page) {
                pages.navigation.showPage(page.id);
                this.enqueue(page, route);
                return;
            }
        }
        this.openPage(route);
    }

    private openPage(opener: DispatchRoute): void {
        const key = BoardRoot.from(opener.root).key;
        const waiting = [opener];
        if (!opener.registration.alwaysOpensNewPage) this.openings.set(key, waiting);
        const closeOpening = (): void => {
            if (this.openings.get(key) === waiting) this.openings.delete(key);
        };
        let bound = false;
        const bind = (page: PageModel): void => {
            if (bound) return;
            bound = true;
            closeOpening();
            for (const route of waiting) {
                if (this.routes.get(route.request.requestId) === route) this.enqueue(page, route);
            }
        };
        void pages.boardPageRouter.openBoardHandlerPage(
            opener.root,
            capabilityTitle(opener.registration, opener.request),
            (page) => { opener.openedPage = true; bind(page); },
            opener.sourceSession,
        ).then(bind).catch((error: unknown) => {
            closeOpening();
            const normalized = toCapabilityError(error, "The board request failed.");
            for (const route of waiting) this.settle(route, normalized);
        });
    }

    private enqueue(page: PageModel, route: DispatchRoute): void {
        let queue = this.queues.get(page.id);
        if (!queue) {
            const created: PageQueue = { page, root: route.root, routes: [], release: () => { offClosed(); offState(); } };
            const offClosed = page.disposed.subscribe(() => this.endQueue(created, "The capability handler page was closed."));
            const offState = page.state.subscribe(() => this.checkShown(created));
            this.queues.set(page.id, created);
            queue = created;
        }
        route.queue = queue;
        queue.routes.push(route);
        this.drain(queue);
    }

    /** The tab may show something else now; an empty tab means the board was taken off on purpose. */
    private checkShown(queue: PageQueue): void {
        if (this.queues.get(queue.page.id) !== queue || pages.boardPageRouter.hostsBoard(queue.page, queue.root)) return;
        this.endQueue(queue, "The capability handler page no longer shows the board.", !!queue.page.mainEditor);
    }

    private endQueue(queue: PageQueue, message: string, replaceWaiting = false): void {
        for (const route of [...queue.routes]) {
            if (!replaceWaiting || route.active) {
                this.settle(route, new CapabilityError("handler-closed", message));
                continue;
            }
            this.unqueue(route);
            route.openedPage = false;
            // Not inside the page's own state dispatch: placing shows or opens a page.
            queueMicrotask(() => {
                if (this.routes.get(route.request.requestId) === route) this.place(route);
            });
        }
    }

    /** The page's frame, only while it runs the queue's board. */
    private frameFor(queue: PageQueue): BoardCapabilityFrame | undefined {
        const frame = this.frames.get(queue.page.id);
        return frame && BoardRoot.from(queue.root).equals(frame.boardRoot) ? frame : undefined;
    }

    private drain(queue: PageQueue): void {
        const route = queue.routes[0];
        const frame = this.frameFor(queue);
        if (!route || route.active || !frame?.ready) return;
        route.active = true;
        void frame.dispatch(route.request, route.handshake === frame).then(
            (value) => this.finishRoute(route, value),
            (error: unknown) => {
                const queue = route.queue;
                this.settle(route, toCapabilityError(error, "The board request failed."));
                if (queue) this.drain(queue);
            },
        );
    }

    private finishRoute(route: DispatchRoute, value: unknown): void {
        const queue = route.queue;
        if (!queue || this.routes.get(route.request.requestId) !== route) return;
        const outcome = value && typeof value === "object" ? value as CapabilityOutcome : { result: value };
        // A page that other requests wait for is kept.
        const closes = !!outcome.discardPage && !!route.openedPage && queue.routes.length === 1;
        this.settle(route, undefined, {
            ...(closes ? {} : { pageId: queue.page.id }),
            ...(Object.prototype.hasOwnProperty.call(outcome, "result") ? { result: outcome.result } : {}),
            ...(outcome.discardPage ? { discardPage: true } : {}),
        });
        if (closes) void queue.page.close();
        else this.drain(queue);
    }

    /** The one place a request ends. */
    private settle(route: DispatchRoute, error?: CapabilityError, outcome?: unknown): void {
        if (this.routes.get(route.request.requestId) !== route) return;
        this.routes.delete(route.request.requestId);
        this.unqueue(route);
        if (error) route.reject(error);
        else route.resolve(outcome);
    }

    private unqueue(route: DispatchRoute): void {
        const queue = route.queue;
        if (!queue) return;
        route.queue = undefined;
        queue.routes.splice(queue.routes.indexOf(route), 1);
        if (queue.routes.length) return;
        this.queues.delete(queue.page.id);
        queue.release();
    }
}

export const boardCapabilityDispatcher = new BoardCapabilityDispatcher();
