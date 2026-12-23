import { ResourceScope } from "../core/resource-scope";

/**
 * Resource lifetimes in main for a board. Every resource registers its own disposal with the scope that owns it; no teardown list
 * lives anywhere else. A new resource MUST add a row here.
 *
 * | Scope                 | Ends when                                   | Resources                                                              |
 * |-----------------------|---------------------------------------------|------------------------------------------------------------------------|
 * | BoardConnectionScope  | the frame's port is disposed (reload, tab   | capability channels (detached), watches, service channels, browser     |
 * | (one board frame)     | close, page move, host loss, quit)          | sessions, TS projects, folder cursors, handshake watchdog              |
 * | BoardOwnerScope       | BoardOwnerLifetime.release(ownerId): page   | process jobs and sinks (BoardJobRetention), resumable channel owner    |
 * | (one board editor)    | close, move failure, host loss, quit, busy  | notifiers (PageChannelOwners)                                          |
 * |                       | cleared with no frame                       |                                                                        |
 */
export abstract class BoardScope extends ResourceScope {
    protected constructor(scopeName: string) { super(scopeName); }
}
