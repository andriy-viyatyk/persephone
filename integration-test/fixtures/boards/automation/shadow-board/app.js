window.log = [];
customElements.define("x-panel", class extends HTMLElement {
    connectedCallback() {
        const root = this.attachShadow({ mode: "open" });
        const title = document.createElement("h2");
        title.textContent = "Panel title";
        const button = document.createElement("button");
        button.type = "button";
        button.id = "panel-button";
        button.textContent = "Panel button";
        button.addEventListener("click", () => window.log.push("panel"));
        const input = document.createElement("input");
        input.id = "panel-name";
        input.setAttribute("aria-label", "Panel name");
        root.append(title, button, input);
    }
});
