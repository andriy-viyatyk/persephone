import { net } from "electron";
import { parseGitHubRepositoryUrl } from "../../shared/board/board-publish";
import { CATALOG_PUSH_DEADLINE_MS, runCatalogGit } from "./catalog-git-runner";

interface PullRequestInput {
    repositoryUrl: string;
    gitDirectory: string;
    branch: string;
    base: string;
    boardId: string;
    version: string;
}

/** Opens a GitHub PR using the credential Git Credential Manager already used for push. */
export async function createBoardPullRequest(input: PullRequestInput): Promise<{ url?: string; reason?: string }> {
    const repository = parseGitHubRepositoryUrl(input.repositoryUrl);
    if (!repository) return { reason: "PULL_REQUEST_UNSUPPORTED_HOST" };
    let token: string | undefined;
    try {
        const output = await runCatalogGit({ repo: input.gitDirectory, root: input.gitDirectory, index: `${input.gitDirectory}/credential-index` },
            ["credential", "fill"], { noLazyFetch: true, input: `protocol=https\nhost=github.com\npath=${repository.owner}/${repository.repo}.git\n\n`, deadlineMs: CATALOG_PUSH_DEADLINE_MS });
        token = output.split(/\r?\n/).find((line) => line.startsWith("password="))?.slice("password=".length);
        if (!token) return { reason: "PULL_REQUEST_CREDENTIAL_UNAVAILABLE" };
        const response = await net.fetch(`https://api.github.com/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}/pulls`, {
            method: "POST",
            headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
            body: JSON.stringify({ title: `${input.boardId} ${input.version}`, head: input.branch, base: input.base, body: "" }),
            signal: AbortSignal.timeout(CATALOG_PUSH_DEADLINE_MS),
        });
        if (!response.ok) return { reason: response.status === 422 ? "PULL_REQUEST_ALREADY_EXISTS_OR_REJECTED" : `PULL_REQUEST_HTTP_${response.status}` };
        const data: unknown = await response.json();
        if (!data || typeof data !== "object" || !("html_url" in data) || typeof data.html_url !== "string") return { reason: "PULL_REQUEST_INVALID_RESPONSE" };
        const url = new URL(data.html_url);
        if (url.protocol !== "https:" || url.hostname !== "github.com") return { reason: "PULL_REQUEST_INVALID_URL" };
        return { url: url.toString() };
    } catch {
        return { reason: "PULL_REQUEST_REQUEST_FAILED" };
    }
}
