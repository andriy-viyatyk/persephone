# Third-party notices

The browser runtime is built from these pinned packages. The exact direct and transitive versions are recorded in `lib/VERSION.txt` and `package-lock.json`. License texts are copied into `lib/` by `npm run build`.

| Package | Version | License file |
|---|---:|---|
| `@xterm/xterm` | 6.0.0 | `lib/LICENSE-xterm` |
| `@xterm/addon-fit` | 0.11.0 | `lib/LICENSE-addon-fit` |
| `@xterm/addon-webgl` | 0.19.0 | `lib/LICENSE-addon-webgl` |
| `@xterm/addon-search` | 0.16.0 | `lib/LICENSE-addon-search` |
| `@xterm/addon-web-links` | 0.12.0 | `lib/LICENSE-addon-web-links` |
| `@xterm/addon-unicode11` | 0.9.0 | `lib/LICENSE-addon-unicode11` |
| `@xterm/addon-serialize` | 0.14.0 | `lib/LICENSE-addon-serialize` |

The browser build uses esbuild 0.28.2 as a development tool; esbuild is not shipped in the board runtime. Rebuild with `node scripts/build-xterm.mjs` from `boards/terminal`.
