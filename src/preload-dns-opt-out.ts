// Opts every document of a browser session out of DNS prefetch before the page can use it. "off" is final for a
// document: a later `x-dns-prefetch-control: on` of the page is ignored.
function optOut(): void {
    const meta = document.createElement("meta");
    meta.httpEquiv = "x-dns-prefetch-control";
    meta.content = "off";
    (document.head ?? document.documentElement).appendChild(meta);
    meta.remove();
}

if (document.documentElement) optOut();
else new MutationObserver((_records, observer) => {
    if (!document.documentElement) return;
    observer.disconnect();
    optOut();
}).observe(document, { childList: true });

export {};
