import type { PageDescriptor, WindowState } from "./persistence";

/*
 * One rule for reading a window-state file.
 *
 * A page that is moving to another window stays in the source's file, marked `movingTo`, until the source
 * learns the outcome. It is departed, and then neither restored, shown nor counted, when window `movingTo`
 * owns it: that window's file lists its id in an entry that is not itself marked. A marked entry never
 * proves ownership (a window index is reused, so it can be the source's own entry), and neither does an
 * unreadable file: the page is then kept twice rather than lost.
 */

export function windowStateLists(state: Partial<WindowState> | undefined, pageId: string): boolean {
    return !!state?.pages?.some((page) => page?.id === pageId);
}

export function windowStateOwns(state: Partial<WindowState> | undefined, pageId: string): boolean {
    return !!state?.pages?.some((page) => page?.id === pageId && page.movingTo === undefined);
}

export function isDepartedPage(descriptor: PageDescriptor, targetState: Partial<WindowState> | undefined): boolean {
    return descriptor?.movingTo !== undefined && windowStateOwns(targetState, descriptor.id);
}
