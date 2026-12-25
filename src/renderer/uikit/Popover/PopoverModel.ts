import type { NativeHTMLAttributes } from "../shared/dom-props";
import {
    flip,
    offset as floatingOffset,
    size,
    type Middleware,
    type MiddlewareState,
    type Placement,
    type VirtualElement,
} from "@floating-ui/dom";
import { TComponentModel } from "../../core/state/model";

// =============================================================================
// Public types
// =============================================================================

/**
 * Positioning subset of `PopoverProps`. Shape-identical to legacy `PopperPosition`
 * (minus `anchorType`). Encapsulated `showSomething()` modules can carry a
 * `PopoverPosition` on their model and spread it directly into `<Popover>`.
 */
export interface PopoverPosition {
    elementRef?: Element | VirtualElement | null;
    x?: number;
    y?: number;
    placement?: Placement;
    /** [skidding, distance] — skidding shifts perpendicular to the main axis. */
    offset?: [number, number];
}

export interface PopoverOwnProps extends PopoverPosition {
    /** Optional debug label emitted as `data-name` on the popover's floating root.
     *  Use to disambiguate multiple instances in DOM inspector output. Never used for styling. */
    name?: string;
    /** Whether the popover is rendered. When false, no DOM is mounted. */
    open: boolean;
    /** Called on click-outside or Escape. Without it the popover never takes Escape. */
    onClose?: () => void;
    /**
     * The button that opened the popover, when `elementRef` is not that element. A press inside it is not an
     * outside click, and closing gives the focus back past that press.
     */
    anchor?: Element;
    /** The popover takes the keyboard as it opens. Default: it has it once the focus moves into it. */
    takesFocus?: boolean;
    onKeyDown?: (event: KeyboardEvent) => void;
    /** Caller-set max-height override. The component also auto-caps to viewport. */
    maxHeight?: number | string;
    /**
     * CSS selector. A click outside the popover that lands on an element matching
     * this selector (or whose ancestor matches) does NOT trigger `onClose`. Used by
     * sibling-rendered families (e.g. submenus sharing a `data-type`) and sticky
     * input dropdowns where clicks on the input itself should keep the popover open.
     */
    outsideClickIgnoreSelector?: string;
    /**
     * Match the floating element's width to the anchor's width. Useful for
     * combobox / autocomplete / suggestions dropdowns. The width updates
     * automatically on `autoUpdate` (resize, scroll). Default: false.
     */
    matchAnchorWidth?: boolean;
    /**
     * When true, a resize handle is rendered at the bottom-right corner. The user
     * can drag it to grow the popover above its initial / anchor-matched size.
     * Once the user has dragged, the popover keeps its new size for the rest of
     * the open session — `matchAnchorWidth` no longer re-applies. On close, the
     * manual size is discarded; opening again starts fresh.
     */
    resizable?: boolean;
    /** Fired during a drag with the live `(width, height)`. Optional. */
    onResize?: (width: number, height: number) => void;
    /**
     * Whether the popover root is the scroll container. Default: true. Set to false when the
     * caller wants to manage its own internal scroll area (e.g. `Menu` keeps a non-scrolling
     * search header above a scrollable list, so the scrollbar doesn't span the search row).
     * When false, the root is `overflow: hidden` and the global `scroll-container` class is
     * not applied — children must render their own scroll wrapper if content can exceed the
     * popover height.
     */
    scroll?: boolean;
}



export interface PopoverProps
    extends Pick<NativeHTMLAttributes<HTMLDivElement>, "onMouseDown" | "role" | `aria-${string}` | `data-${string}`>,
        PopoverPosition , PopoverOwnProps{
}

// =============================================================================
// State
// =============================================================================

interface ManualSize {
    width: number;
    height: number;
}

export interface PopoverState {
    manualSize: ManualSize | null;
}

export const defaultPopoverState: PopoverState = { manualSize: null };

// =============================================================================
// Model
// =============================================================================

export class PopoverModel extends TComponentModel<PopoverState, PopoverProps> {
    // --- refs (DOM) ---
    internalRef: HTMLDivElement | null = null;

    setInternalRef = (el: HTMLDivElement | null) => {
        this.internalRef = el;
    };

    // --- internal drag baseline (not state — flipping it must not re-render) ---
    private initialSize: ManualSize | null = null;

    actualPlacement: Placement = "bottom-start";

    // --- derived ---

    placeRef: Element | VirtualElement | null = null;
    private appliedElementRef: PopoverProps["elementRef"] = undefined;
    private appliedX: number | undefined = undefined;
    private appliedY: number | undefined = undefined;
    private hasAppliedPlaceRef = false;

    setProps = (): void => {
        if (!this.hasAppliedPlaceRef
            || this.appliedElementRef !== this.props.elementRef
            || this.appliedX !== this.props.x
            || this.appliedY !== this.props.y) {
            const { elementRef, x, y } = this.props;
            if (elementRef) this.placeRef = elementRef;
            else if (x !== undefined && y !== undefined) {
                this.placeRef = {
                    getBoundingClientRect: () => ({
                        top: y, left: x, bottom: y, right: x, width: 0, height: 0,
                    }),
                } as VirtualElement;
            } else this.placeRef = null;
            this.appliedElementRef = elementRef;
            this.appliedX = x;
            this.appliedY = y;
            this.hasAppliedPlaceRef = true;
        }
    };

    createMiddleware = (isCurrent: () => boolean): Middleware[] => {
        const m: Middleware[] = [
            flip(),
            size({
                apply: ({
                    availableHeight,
                    rects,
                    elements,
                }: MiddlewareState & {
                    availableHeight: number;
                    availableWidth: number;
                }) => {
                    if (!isCurrent()) return;
                    // The available-space cap and a caller-supplied `maxHeight` are now combined by
                    // taking the MINIMUM — the behaviour decision the previous comment deferred.
                    // Before this, the size middleware unconditionally overwrote the prop, which
                    // made `maxHeight` dead for every caller: `Menu`'s own `MAX_HEIGHT` never
                    // applied, so a 96-item language menu grew to the full window height.
                    // A non-pixel string (e.g. "50vh") cannot be compared numerically, so it yields
                    // to the available-space value rather than being guessed at.
                    const available = Math.max(100, availableHeight - 20);
                    const requested = this.props.maxHeight;
                    const requestedPx = typeof requested === "number"
                        ? requested
                        : typeof requested === "string" && requested.endsWith("px")
                            ? Number.parseFloat(requested)
                            : undefined;
                    const cap = requestedPx !== undefined && Number.isFinite(requestedPx)
                        ? Math.min(available, requestedPx)
                        : available;
                    const styles: Record<string, string> = {
                        maxHeight: `${cap}px`,
                    };
                    if (this.props.matchAnchorWidth && !this.state.get().manualSize) {
                        styles.width = `${rects.reference.width}px`;
                    }
                    Object.assign(elements.floating.style, styles);
                },
            }),
        ];
        const offsetProp = this.props.offset;
        if (offsetProp) {
            m.unshift(floatingOffset({ mainAxis: offsetProp[1], crossAxis: offsetProp[0] }));
        }
        return m;
    };

    get isTopPlacement(): boolean {
        return this.actualPlacement.startsWith("top");
    }

    // --- handlers ---

    onHandlePointerDown = (event: PointerEvent) => {
        if (event.pointerType === "mouse" && event.buttons !== 1) return;
        const root = this.internalRef;
        if (!root) return;
        event.preventDefault();
        event.stopPropagation();

        const startRect = root.getBoundingClientRect();
        if (!this.initialSize) {
            this.initialSize = { width: startRect.width, height: startRect.height };
        }
        const initial = this.initialSize;
        const startX = event.clientX;
        const startY = event.clientY;
        const isTop = this.isTopPlacement;

        const onPointerMove = (e: PointerEvent) => {
            if (!this.internalRef) return;
            e.preventDefault();
            const dx = e.clientX - startX;
            const dy = isTop ? -(e.clientY - startY) : e.clientY - startY;
            const w = Math.max(initial.width, startRect.width + dx);
            const h = Math.max(initial.height, startRect.height + dy);
            this.state.update((s) => {
                s.manualSize = { width: w, height: h };
            });
            this.props.onResize?.(w, h);
        };
        const onLost = () => {
            root.removeEventListener("pointermove", onPointerMove);
            root.removeEventListener("lostpointercapture", onLost);
            root.removeEventListener("pointerup", onLost);
            if (this.resizeCleanup === onLost) this.resizeCleanup = undefined;
        };

        // Deliberate exemption from uikit Rule 9 ("no model touches the DOM"): this is a
        // pointer-capture drag session, not rendering. The three
        // listeners exist only between pointerdown and lostpointercapture/pointerup, they remove
        // themselves in `onLost`, and `cancelResize()` tears down a session that never ended.
        // Moving them to the view would split one drag gesture across two owners for no gain.
        this.cancelResize();
        this.resizePointerId = event.pointerId;
        root.setPointerCapture(event.pointerId);
        root.addEventListener("pointermove", onPointerMove);
        root.addEventListener("lostpointercapture", onLost);
        root.addEventListener("pointerup", onLost);
        this.resizeCleanup = onLost;
    };

    private resizeCleanup: (() => void) | undefined;

    cancelResize = (): void => {
        const cleanup = this.resizeCleanup;
        this.resizeCleanup = undefined;
        cleanup?.();
        const root = this.internalRef;
        if (root && this.resizePointerId !== undefined && root.hasPointerCapture(this.resizePointerId)) {
            root.releasePointerCapture(this.resizePointerId);
        }
        this.resizePointerId = undefined;
    };

    private resizePointerId: number | undefined;

    resetManualSize = (): void => {
        this.state.update((state) => {
            state.manualSize = null;
        });
        this.initialSize = null;
    };

    // --- lifecycle ---

    init() {
        this.own(() => this.cancelResize());
    }
}
