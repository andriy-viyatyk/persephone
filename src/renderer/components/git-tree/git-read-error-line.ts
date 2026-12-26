/** The one line a Git surface shows when a repository read failed. */
import { t } from "../../../shared/i18n/t";
import "./GitTree.css";

export interface GitReadErrorLine {
    readonly element: HTMLDivElement;
    /** Show Git's message, or hide the line. */
    set(error: string | undefined): void;
}

export function createGitReadErrorLine(name: string): GitReadErrorLine {
    const element = document.createElement("div");
    element.className = "git-read-error";
    element.dataset.name = name;
    element.hidden = true;
    return {
        element,
        set: (error) => {
            const text = error ? t("git.readFailed", { error }) : "";
            element.textContent = text;
            element.title = text;
            element.hidden = !error;
        },
    };
}
