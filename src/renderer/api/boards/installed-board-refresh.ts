import { boardInstallRegistry } from "./board-install-registry";
import { boardRegistry } from "./board-registry";
import { customEditorRegistry } from "./custom-editor-registry";
import { invalidateBoardDisplayText } from "./board-display-text";

/** Drop cached display text for `root`, then reload the install registry, board registry and custom editors. */
export async function afterInstalledBoardChanged(root: string): Promise<void> {
    invalidateBoardDisplayText(root);
    await boardInstallRegistry.load();
    await boardRegistry.reload();
    await customEditorRegistry.refresh();
}
