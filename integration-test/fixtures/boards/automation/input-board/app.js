window.ev = [];
for (const type of ["click", "keydown", "input"]) {
    window.addEventListener(type, (event) => window.ev.push(`${type}:${event.key || event.target.id}`), true);
}
document.documentElement.style.background = "#ff00ff";
