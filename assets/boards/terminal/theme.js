import { P, state } from "./board-context.js";

function cssColor(name, fallback) {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return value || fallback;
}

let probe = null;

/** Two colors in six hex digits, `part` of the first one in it. */
function mix(color, ground, part) {
  const parts = (value) => [1, 3, 5].map((at) => Number.parseInt(value.slice(at, at + 2), 16));
  const [over, below] = [parts(color), parts(ground)];
  return `#${over.map((value, index) => Math.round(value * part + below[index] * (1 - part)).toString(16).padStart(2, "0")).join("")}`;
}

/** How found places are marked, in the colors of the kit's find bar. The search addon takes only six hex digits. */
export function findColors() {
  const warning = withAlpha(cssColor("--pk-warning", "#e5e510"), "", "#e5e510");
  const ground = withAlpha(cssColor("--terminal-ground", "#191919"), "", "#191919");
  return {
    matchBackground: mix(warning, ground, 0.3),
    matchOverviewRuler: warning,
    activeMatchBackground: mix(warning, ground, 0.55),
    activeMatchBorder: warning,
    activeMatchColorOverviewRuler: warning,
  };
}

/** `color` with the two-digit hex `alpha`, for any CSS color form; `fallback` when the canvas cannot read it. */
function withAlpha(color, alpha, fallback) {
  probe ||= document.createElement("canvas").getContext("2d");
  probe.fillStyle = fallback;
  probe.fillStyle = color; // an invalid value leaves the fallback
  const value = String(probe.fillStyle);
  if (/^#[0-9a-f]{6}$/i.test(value)) return `${value}${alpha}`;
  const rgb = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!rgb) return `${fallback}${alpha}`;
  return `#${rgb.slice(1).map((part) => Number(part).toString(16).padStart(2, "0")).join("")}${alpha}`;
}

export function terminalPalette(theme = P.getTheme?.()) {
  // That of the panel around it (style.css).
  const background = cssColor("--terminal-ground", "#191919");
  const foreground = cssColor("--pk-text", "#d4d4d4");
  const accent = cssColor("--pk-accent", "#4daafc");
  const dark = theme?.isDark ?? (Number.parseInt(background.slice(1, 3), 16) < 128);
  const normal = dark
    ? ["#1f1f1f", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5"]
    : ["#000000", "#cd3131", "#00a000", "#795e00", "#0451a5", "#af00db", "#0598bc", "#555555"];
  const bright = dark
    ? ["#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#ffffff"]
    : ["#666666", "#f14c4c", "#14a86f", "#a07800", "#2675bf", "#bc3fbc", "#11a8cd", "#222222"];

  return {
    background,
    foreground,
    // The text color, as in Windows Terminal and VS Code: light on dark themes, dark on light ones.
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: withAlpha(accent, "66", "#4daafc"),
    black: normal[0],
    red: normal[1],
    green: normal[2],
    yellow: normal[3],
    blue: normal[4],
    magenta: normal[5],
    cyan: normal[6],
    white: normal[7],
    brightBlack: bright[0],
    brightRed: bright[1],
    brightGreen: bright[2],
    brightYellow: bright[3],
    brightBlue: bright[4],
    brightMagenta: bright[5],
    brightCyan: bright[6],
    brightWhite: bright[7],
    scrollbarSliderBackground: withAlpha(foreground, "33", "#d4d4d4"),
    scrollbarSliderHoverBackground: withAlpha(foreground, "55", "#d4d4d4"),
    scrollbarSliderActiveBackground: withAlpha(accent, "88", "#4daafc"),
  };
}

export function applyTheme(theme) {
  const palette = terminalPalette(theme);
  for (const tab of state.tabs) {
    if (!tab.term) continue;
    tab.term.options.theme = palette;
    tab.fitNow?.();
  }
}
