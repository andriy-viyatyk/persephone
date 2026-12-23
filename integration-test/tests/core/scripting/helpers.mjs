export const closePages = async (ctx, pageIds) => {
    for (const pageId of new Set(pageIds.filter(Boolean))) {
        try {
            await /* ctx.call remains because the app stand-in cannot pass call options. */ ctx.call("pages.closePage", [pageId], { dialog: true });
            const buttons = await ctx.call("dialogs[0].buttons", undefined, { dialog: true }).catch(() => undefined);
            const discard = buttons?.find((button) => /don't save|discard/i.test(button));
            if (discard) await ctx.call("dialogs[0].click", [discard], { dialog: true });
        } catch {
            // Cleanup must not hide the original test failure.
        }
    }
};

export const pagePath = (pageId, member) => `pages[${JSON.stringify(pageId)}].${member}`;
