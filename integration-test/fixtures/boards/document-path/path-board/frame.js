// Each frame asks for the path once when the shared state says "go" and publishes the answer under its view name.
let asked = false;
window.persephone.state.onChange((state) => {
    if (!state.go || asked) return;
    asked = true;
    window.persephone.getFilePath().then(
        (path) => window.persephone.state.merge({ [window.VIEW]: path }),
        (error) => window.persephone.state.merge({ [window.VIEW]: String(error) }),
    );
});
window.ready = true;
