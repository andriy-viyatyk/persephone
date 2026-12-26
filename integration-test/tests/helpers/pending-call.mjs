/**
 * Start a member that asks the user something, and return a function that waits for the member's own end.
 *
 * While a dialog stays open past a short grace period, the app answers "pending" with a run id instead of the result.
 * On a busy computer that happens at any dialog, so awaiting the first reply says nothing about the end of the work.
 * The returned function resolves to the text of the result and rejects when the member failed.
 */
export function startCall(ctx, member, args = [], { timeout = 60000 } = {}) {
    const client = ctx._getClient();
    const started = client.rawCall(member, args, { timeout });
    started.catch(() => undefined);
    return async () => {
        let reply = await started;
        const runId = reply._meta?.["persephone/pending"]?.runId;
        if (runId) reply = await client.rawCall("script.result", [runId], { timeout });
        // Event notes can come before the result; the reply says which block is which.
        const body = reply._meta?.["persephone/blocks"]?.indexOf("body") ?? -1;
        const text = reply.content?.[Math.max(body, 0)]?.text ?? "";
        if (reply.isError) throw new Error(`${member}: ${text}`);
        return text;
    };
}
