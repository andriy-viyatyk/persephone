import { boardRegistry } from "./board-registry";

/** A board the user installed can load from the network, so routed content is not given to it by itself. */
export function mayTakeRoutedContent(boardRoot: string): boolean {
    return boardRegistry.isBundled(boardRoot);
}
