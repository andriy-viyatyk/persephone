const bytesOf = (url) => new TextEncoder().encode(`own ${url}`);

persephone.providers.register("test/us2599-other", {
    readBinary({ url }) {
        return bytesOf(url);
    },
    stat({ url }) {
        // A provider is allowed to report no size.
        return url.endsWith("/nosize") ? { exists: true } : { exists: true, size: bytesOf(url).byteLength };
    },
});
