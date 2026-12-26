window.__persephoneSiteRuntime.expose({
    info() {
        return { title: document.title, href: location.href, cookie: document.cookie };
    },
    setCookie() {
        document.cookie = "fixture_session=1; path=/";
        return document.cookie;
    },
    aiVision: {
        kind: "SessionFixtureSite",
        summary: "Loopback fixture page.",
        members: [
            { name: "info", kind: "method", signature: "info()", summary: "Title, address and cookies of the page." },
            { name: "setCookie", kind: "method", signature: "setCookie()", summary: "Set a made-up session cookie." },
        ],
    },
});
