/** Everything the agent gets for one call, as uncut text, and whether it is an error. */
export async function reply(ctx, path, args) {
    const result = await ctx._getClient().rawCall(path, args, { maxLength: 100000 });
    return { text: result.content.map((block) => block.text ?? "").join("\n"), isError: Boolean(result.isError) };
}
