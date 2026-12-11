/** A "plain" board page runs a board folder only: no hosted file and no claimed folder. Callers check the board root themselves. */
export function isPlainBoardPage(source: { filePath?: string; folderPath?: string }): boolean {
    return !source.filePath && !source.folderPath;
}
