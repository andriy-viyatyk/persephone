// Generated from src/shared/http-command/. Do not edit: npm run build-rest-client-lib

// src/shared/http-command/curl-options.ts
var CURL_SHORT = {
  // with a value
  A: "user-agent",
  b: "cookie",
  c: "cookie-jar",
  C: "continue-at",
  d: "data",
  D: "dump-header",
  e: "referer",
  E: "cert",
  F: "form",
  h: "help",
  H: "header",
  K: "config",
  m: "max-time",
  o: "output",
  P: "ftp-port",
  Q: "quote",
  r: "range",
  t: "telnet-option",
  T: "upload-file",
  u: "user",
  U: "proxy-user",
  w: "write-out",
  x: "proxy",
  X: "request",
  y: "speed-time",
  Y: "speed-limit",
  z: "time-cond",
  // without
  a: "append",
  B: "use-ascii",
  f: "fail",
  g: "globoff",
  G: "get",
  i: "show-headers",
  I: "head",
  j: "junk-session-cookies",
  J: "remote-header-name",
  k: "insecure",
  l: "list-only",
  L: "location",
  M: "manual",
  n: "netrc",
  N: "no-buffer",
  O: "remote-name",
  p: "proxytunnel",
  q: "disable",
  R: "remote-time",
  s: "silent",
  S: "show-error",
  v: "verbose",
  V: "version",
  Z: "parallel",
  ":": "next",
  "#": "progress-bar",
  "0": "http1.0",
  "1": "tlsv1",
  "2": "sslv2",
  "3": "sslv3",
  "4": "ipv4",
  "6": "ipv6"
};
var words = (lines) => new Set(lines.join(" ").split(" "));
var CURL_VALUE_OPTIONS = words([
  "abstract-unix-socket alt-svc aws-sigv4 cacert capath cert cert-type ciphers config connect-timeout connect-to continue-at cookie cookie-jar",
  "create-file-mode crlfile curves data data-ascii data-binary data-raw data-urlencode delegation dns-interface dns-ipv4-addr dns-ipv6-addr",
  "dns-servers doh-url dump-header ech egd-file engine etag-compare etag-save expect100-timeout form form-string ftp-account",
  "ftp-alternative-to-user ftp-method ftp-port ftp-ssl-ccc-mode happy-eyeballs-timeout-ms haproxy-clientip header help hostpubmd5 hostpubsha256",
  "hsts interface ip-tos ipfs-gateway json keepalive-cnt keepalive-time key key-type knownhosts krb libcurl limit-rate local-port login-options",
  "mail-auth mail-from mail-rcpt max-filesize max-redirs max-time netrc-file noproxy oauth2-bearer output output-dir parallel-max",
  "parallel-max-host pass pinnedpubkey preproxy proto proto-default proto-redir proxy proxy-cacert proxy-capath proxy-cert proxy-cert-type",
  "proxy-ciphers proxy-crlfile proxy-header proxy-key proxy-key-type proxy-pass proxy-pinnedpubkey proxy-service-name proxy-tls13-ciphers",
  "proxy-tlsauthtype proxy-tlspassword proxy-tlsuser proxy-user proxy1.0 pubkey quote random-file range rate referer request request-target",
  "resolve retry retry-delay retry-max-time sasl-authzid service-name sigalgs socks4 socks4a socks5 socks5-gssapi-service socks5-hostname",
  "speed-limit speed-time ssl-sessions stderr telnet-option tftp-blksize time-cond tls-max tls13-ciphers tlsauthtype tlspassword tlsuser trace",
  "trace-ascii trace-config unix-socket upload-file upload-flags url url-query user user-agent variable vlan-priority write-out"
]);
var CURL_SILENT = words([
  "alt-svc basic ciphers compressed connect-timeout cookie-jar create-dirs create-file-mode curves disable dump-header etag-save",
  "expect100-timeout fail fail-early fail-with-body globoff happy-eyeballs-timeout-ms hsts http1.1 http2 http3 include ip-tos ipv4 ipv6",
  "keepalive-cnt keepalive-time libcurl limit-rate location max-filesize max-redirs max-time no-alpn no-buffer no-clobber no-keepalive",
  "no-progress-meter no-sessionid out-null output output-dir parallel parallel-max parallel-max-host progress-bar remote-header-name",
  "remote-name remote-name-all remote-time remove-on-error retry retry-all-errors retry-connrefused retry-delay retry-max-time show-error",
  "show-headers silent speed-limit speed-time stderr styled-output suppress-connect-headers tcp-fastopen tcp-nodelay tls-max tls13-ciphers",
  "tlsv1 tlsv1.0 tlsv1.1 tlsv1.2 tlsv1.3 trace trace-ascii trace-config verbose vlan-priority write-out xattr"
]);

// src/shared/http-command/headers.ts
function findHeader(headers, name) {
  const wanted = name.toLowerCase();
  return headers.find((header) => header.name.toLowerCase() === wanted);
}
function headerRecord(headers) {
  const byName = /* @__PURE__ */ new Map();
  for (const { name, value } of headers) {
    const key = name.toLowerCase();
    const first = byName.get(key);
    if (!first) byName.set(key, { name, value });
    else first.value += `${key === "cookie" ? "; " : ", "}${value}`;
  }
  return Object.fromEntries(Array.from(byName.values(), ({ name, value }) => [name, value]));
}

// src/shared/http-command/tokenize.ts
function endsCommand(char, next, word, separators) {
  if (char === "\n" || separators.includes(char)) return true;
  if (char === "&") return word === void 0 || /^(?:$|[\s&|])/.test(next);
  if (char === ">" || char === "<") return word === void 0 || /^\d+$/.test(word);
  return false;
}
var restWords = (text2) => text2.replace(/^[\s;&|]+/, "").trim().split(/\s+/, 2).join(" ").slice(0, 40);
function tokenizeBash(text2) {
  const words2 = [];
  let word;
  let rest = "";
  const add = (part) => {
    word = (word ?? "") + part;
  };
  const finish = () => {
    if (word !== void 0) words2.push(word);
    word = void 0;
  };
  for (let i = 0; i < text2.length; i++) {
    const c = text2[i];
    if (c === "\\") {
      if (text2[i + 1] !== "\n") add(text2[i + 1] ?? "");
      i++;
    } else if (c === "'") {
      const end = text2.indexOf("'", i + 1);
      if (end < 0) return null;
      add(text2.slice(i + 1, end));
      i = end;
    } else if (c === "$" && text2[i + 1] === "'") {
      const quoted = readAnsiC(text2, i + 2);
      if (!quoted) return null;
      add(quoted.value);
      i = quoted.end;
    } else if (c === '"') {
      add("");
      for (i++; text2[i] !== '"'; i++) {
        if (i >= text2.length) return null;
        if (text2[i] === "\\" && '\\"$`\n'.includes(text2[i + 1] ?? " ")) {
          i++;
          if (text2[i] === "\n") continue;
        }
        add(text2[i]);
      }
    } else if (c === " " || c === "	") {
      finish();
    } else if (endsCommand(c, text2.slice(i + 1, i + 2), word, "|;")) {
      if ((c === ">" || c === "<") && word !== void 0) word = void 0;
      rest = restWords(text2.slice(i));
      break;
    } else {
      add(c);
    }
  }
  finish();
  return { words: words2, rest };
}
function readAnsiC(text2, start) {
  const SIMPLE = { n: "\n", r: "\r", t: "	", a: "\x07", b: "\b", e: "\x1B", E: "\x1B", f: "\f", v: "\v" };
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let value = "";
  let bytes = [];
  const flush = () => {
    if (bytes.length) value += decoder.decode(new Uint8Array(bytes));
    bytes = [];
  };
  for (let i = start; i < text2.length; i++) {
    if (text2[i] === "'") {
      flush();
      return { value, end: i };
    }
    if (text2[i] !== "\\") {
      flush();
      value += text2[i];
      continue;
    }
    const m = /^\\(?:x([\da-fA-F]{1,2})|([0-7]{1,3})|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|c([\s\S])|([\s\S]))/.exec(text2.slice(i, i + 10));
    if (!m) return null;
    const [all, hex2, octal, u4, u8, control, other] = m;
    if (hex2 || octal) {
      bytes.push(parseInt(hex2 || octal, hex2 ? 16 : 8) & 255);
    } else {
      flush();
      const code = u4 || u8;
      if (code) value += String.fromCodePoint(Math.min(parseInt(code, 16), 1114111));
      else if (control) value += String.fromCharCode(control.charCodeAt(0) & 31);
      else value += SIMPLE[other] ?? (`\\'"?`.includes(other) ? other : `\\${other}`);
    }
    i += all.length - 1;
  }
  return null;
}
function tokenizeCmd(text2) {
  let line = "";
  let rest = "";
  let quoted = false;
  for (let i = 0; i < text2.length; i++) {
    const c = text2[i];
    if (c === "^" && !quoted) {
      if (text2[i + 1] !== "\n") {
        line += text2[++i] ?? "";
      } else {
        line += text2[i + 2] ?? "";
        i += 2;
      }
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
    } else if (!quoted && endsCommand(c, text2.slice(i + 1, i + 2), /[^ \t\n]+$/.exec(line)?.[0], "|")) {
      if (c === ">" || c === "<") line = line.replace(/(^|\s)\d+$/, "$1");
      rest = restWords(text2.slice(i));
      break;
    }
    line += c;
  }
  const words2 = splitArguments(line);
  return words2 && { words: words2, rest };
}
function splitArguments(line) {
  const words2 = [];
  let word;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\") {
      let count = 1;
      while (line[i + count] === "\\") count++;
      const beforeQuote = line[i + count] === '"';
      word = (word ?? "") + "\\".repeat(beforeQuote ? count >> 1 : count);
      i += count - 1;
      if (beforeQuote && count % 2) {
        word += '"';
        i++;
      }
    } else if (c === '"') {
      if (quoted && line[i + 1] === '"') {
        word += '"';
        i++;
      } else {
        quoted = !quoted;
        word = word ?? "";
      }
    } else if (!quoted && (c === " " || c === "	" || c === "\n")) {
      if (word !== void 0) words2.push(word);
      word = void 0;
    } else {
      word = (word ?? "") + c;
    }
  }
  if (quoted) return null;
  if (word !== void 0) words2.push(word);
  return words2;
}
var POWERSHELL_ESCAPES = { n: "\n", r: "\r", t: "	", 0: "\0" };
function unescapeForNative(word) {
  const quotes = word.match(/\\*"/g);
  if (!quotes || quotes.some((quote) => quote.length % 2 === 1)) return word;
  return word.replace(/(\\*)\\"/g, (_, slashes) => `${"\\".repeat(slashes.length / 2)}"`);
}
function tokenizePowerShell(text2) {
  const words2 = [];
  let word;
  let rest = "";
  const add = (part) => {
    word = (word ?? "") + part;
  };
  const finish = () => {
    if (word !== void 0 && word !== "--%") words2.push(unescapeForNative(word));
    word = void 0;
  };
  const escaped = (char) => POWERSHELL_ESCAPES[char] ?? char;
  for (let i = 0; i < text2.length; i++) {
    const c = text2[i];
    if (c === "`") {
      if (text2[i + 1] !== "\n") add(escaped(text2[i + 1] ?? ""));
      i++;
    } else if (c === "@" && (text2[i + 1] === "'" || text2[i + 1] === '"') && text2[i + 2] === "\n") {
      const end = text2.indexOf(`
${text2[i + 1]}@`, i + 2);
      if (end < 0) return null;
      add(text2.slice(i + 3, end));
      i = end + 2;
    } else if (c === "'" || c === '"') {
      add("");
      for (i++; ; i++) {
        if (i >= text2.length) return null;
        if (text2[i] === c) {
          if (text2[i + 1] !== c) break;
          i++;
        } else if (c === '"' && text2[i] === "`") {
          i++;
          add(escaped(text2[i] ?? ""));
          continue;
        }
        add(text2[i]);
      }
    } else if (c === " " || c === "	") {
      finish();
    } else if (endsCommand(c, text2.slice(i + 1, i + 2), word, "|;")) {
      if ((c === ">" || c === "<") && word !== void 0) word = void 0;
      rest = restWords(text2.slice(i));
      break;
    } else {
      add(c);
    }
  }
  finish();
  return { words: words2, rest };
}

// src/shared/http-command/read-curl.ts
function encodeData(value) {
  const at = value.search(/[=@]/);
  if (at < 0) return { text: encodeURIComponent(value) };
  if (value[at] === "@") return { file: value.slice(at + 1), encoded: true };
  const name = value.slice(0, at);
  return { text: `${name ? `${name}=` : ""}${encodeURIComponent(value.slice(at + 1))}` };
}
function readFormPart(value, ignored) {
  const eq = value.indexOf("=");
  if (eq < 1) return null;
  const name = value.slice(0, eq);
  let content = value.slice(eq + 1);
  const marker = content[0] === "@" || content[0] === "<" ? content[0] : "";
  content = content.slice(marker.length);
  let main;
  let tail;
  const quoted = /^"((?:\\[\\"]|[^"])*)"/.exec(content);
  if (quoted) {
    main = quoted[1].replace(/\\([\\"])/g, "$1");
    tail = content.slice(quoted[0].length);
  } else {
    const at = content.search(marker ? /[;,]/ : /;\s*(type|filename|headers)=/);
    main = at < 0 ? content : content.slice(0, at);
    tail = at < 0 ? "" : content.slice(at);
  }
  if (marker === "<") return { file: main };
  if (marker && tail.startsWith(",")) ignored(tail);
  if (/;\s*headers=/.test(tail)) ignored(";headers=");
  const param = (key) => new RegExp(`;\\s*${key}=("[^"]*"|[^;]*)`).exec(tail)?.[1].replace(/^"|"$/g, "");
  return { name, value: main, isFile: marker === "@", contentType: param("type"), fileName: param("filename") };
}
function addHeader(options, value) {
  if (value.startsWith("@")) {
    options.unreadFiles.push(value.slice(1));
    return;
  }
  const colon = value.indexOf(":");
  if (colon > 0) {
    const name = value.slice(0, colon).trim();
    const content = value.slice(colon + 1).trim();
    if (content) options.headers.push({ name, value: content });
    else options.removed.add(name.toLowerCase());
  } else if (value.endsWith(";")) {
    options.headers.push({ name: value.slice(0, -1).trim(), value: "" });
  }
}
function addData(options, value, written, kind = {}) {
  options.hasData = true;
  if (value === "@-") options.ignored.push(`${written} @-`);
  else options.data.push(value.startsWith("@") ? { file: value.slice(1), ...kind } : { text: value, json: kind.json });
}
function apply(options, name, value, written) {
  switch (name) {
    case "header":
      addHeader(options, value);
      break;
    case "request":
      options.method = value.toUpperCase();
      break;
    case "url":
      if (value.startsWith("@")) options.unreadFiles.push(value.slice(1));
      else options.explicitUrl = value;
      break;
    case "data":
    case "data-ascii":
      addData(options, value, written, { strips: true });
      break;
    case "data-binary":
      addData(options, value, written);
      break;
    case "json":
      options.hasJson = true;
      addData(options, value, written, { json: true });
      break;
    case "data-raw":
      options.hasData = true;
      options.data.push({ text: value });
      break;
    case "data-urlencode":
      options.hasData = true;
      options.data.push(encodeData(value));
      break;
    case "url-query": {
      const piece = value.startsWith("+") ? { text: value.slice(1) } : encodeData(value);
      if ("file" in piece) options.unreadFiles.push(piece.file);
      else options.urlQuery.push(piece.text);
      break;
    }
    case "form": {
      const part = readFormPart(value, (text2) => options.ignored.push(text2));
      if (!part) options.ignored.push(written);
      else if ("file" in part) options.unreadFiles.push(part.file);
      else options.parts.push(part);
      break;
    }
    case "form-string": {
      const eq = value.indexOf("=");
      if (eq < 1) options.ignored.push(written);
      else options.parts.push({ name: value.slice(0, eq), value: value.slice(eq + 1), isFile: false });
      break;
    }
    case "upload-file":
      if (value === "-" || value === ".") options.ignored.push(`${written} ${value}`);
      else options.upload = value;
      break;
    case "get":
      options.asQuery = true;
      break;
    case "head":
      options.head = true;
      break;
    case "cookie":
      if (!value) break;
      if (value.includes("=")) options.cookies.push(value);
      else options.unreadFiles.push(value);
      break;
    case "user":
      options.user = value.includes(":") ? value : `${value}:`;
      break;
    case "oauth2-bearer":
      options.bearer = value;
      break;
    case "user-agent":
      options.userAgent = value;
      break;
    case "referer":
      options.referer = value.replace(/;auto$/, "");
      break;
    case "range":
      options.range = value;
      break;
    case "config":
      options.unreadFiles.push(value);
      break;
    default:
      if (!CURL_SILENT.has(name) && !options.ignored.includes(written)) options.ignored.push(written);
  }
}
function readOptions(words2, options) {
  const candidates = [];
  let optionsEnded = false;
  const use = (name, value, written) => {
    if (value !== void 0 || !CURL_VALUE_OPTIONS.has(name)) apply(options, name, value ?? "", written);
  };
  for (let i = 1; i < words2.length; i++) {
    const word = words2[i];
    if (!optionsEnded && word === "--") {
      optionsEnded = true;
      continue;
    }
    if (optionsEnded || word.length < 2 || word[0] !== "-") {
      candidates.push(word);
      continue;
    }
    if (word === "-:" || word === "--next") {
      options.ignored.push(word);
      break;
    }
    if (word.startsWith("--")) {
      const eq = word.indexOf("=");
      const name = word.slice(2, eq < 0 ? void 0 : eq);
      const value = !CURL_VALUE_OPTIONS.has(name) ? void 0 : eq < 0 ? words2[++i] : word.slice(eq + 1);
      use(name, value, `--${name}`);
      continue;
    }
    for (let j = 1; j < word.length; j++) {
      const name = CURL_SHORT[word[j]] ?? word[j];
      if (!CURL_VALUE_OPTIONS.has(name)) {
        use(name, void 0, `-${word[j]}`);
        continue;
      }
      use(name, word.slice(j + 1) || words2[++i], `-${word[j]}`);
      break;
    }
  }
  return candidates;
}
function withQuery(url, query) {
  const hash = url.indexOf("#");
  const [address, fragment] = hash < 0 ? [url, ""] : [url.slice(0, hash), url.slice(hash)];
  return `${address}${address.includes("?") ? "&" : "?"}${query}${fragment}`;
}
function chooseUrl(candidates, options) {
  const url = options.explicitUrl || candidates.find((word) => /^[a-z][a-z0-9+.-]*:\/\//i.test(word)) || candidates.find((word) => /^(localhost|\[[\da-f:]+\]|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#]|$)/i.test(word)) || candidates[0] || "";
  let used = !!options.explicitUrl;
  for (const word of candidates) {
    if (!used && word === url) used = true;
    else options.ignored.push(word);
  }
  return url;
}
function dataBody(options) {
  const pieces = options.data;
  const [first] = pieces;
  if (pieces.length === 1 && "file" in first && !first.encoded) {
    if (first.strips) options.ignored.push("-d @file");
    return { kind: "file", path: first.file };
  }
  let text2 = "";
  for (const piece of pieces) {
    if ("file" in piece) options.unreadFiles.push(piece.file);
    else text2 += `${text2 && !piece.json ? "&" : ""}${piece.text}`;
  }
  return text2 ? { kind: "text", text: text2 } : { kind: "none" };
}
var base64 = (text2) => btoa(String.fromCharCode(...new TextEncoder().encode(text2)));
function addImpliedHeaders(options, body) {
  const add = (name, value) => {
    if (!value || options.removed.has(name.toLowerCase()) || findHeader(options.headers, name)) return;
    options.headers.push({ name, value });
  };
  const { user, bearer, range, cookies } = options;
  add("Authorization", user ? `Basic ${base64(user)}` : bearer ? `Bearer ${bearer}` : "");
  add("User-Agent", options.userAgent);
  add("Referer", options.referer);
  add("Range", range ? `bytes=${range}` : "");
  add("Cookie", cookies.join("; "));
  if (options.hasJson) {
    add("Content-Type", "application/json");
    add("Accept", "application/json");
  } else if (options.hasData && body.kind !== "multipart") {
    add("Content-Type", "application/x-www-form-urlencoded");
  }
}
function assemble(options, candidates) {
  let url = chooseUrl(candidates, options);
  if (!url) return null;
  let body;
  if (options.parts.length) {
    if (options.hasData) options.ignored.push("-d");
    if (options.upload) options.ignored.push("-T");
    body = { kind: "multipart", parts: options.parts };
  } else if (options.upload) {
    body = { kind: "file", path: options.upload };
    if (/^(?:[a-z][a-z0-9+.-]*:\/\/)?[^?#]*\/$/i.test(url)) {
      url += encodeURIComponent(options.upload.split(/[\\/]/).pop() ?? "");
    }
  } else {
    body = dataBody(options);
  }
  if (options.asQuery) {
    if (body.kind === "text") url = withQuery(url, body.text);
    else if (body.kind === "file") options.unreadFiles.push(body.path);
    if (body.kind !== "multipart") body = { kind: "none" };
  }
  for (const query of options.urlQuery) url = withQuery(url, query);
  if (options.asQuery) options.hasData = false;
  addImpliedHeaders(options, body);
  const headers = body.kind === "multipart" ? options.headers.filter((h) => h.name.toLowerCase() !== "content-type" || !/^multipart\//i.test(h.value)) : options.headers;
  const method = options.method || (options.head ? "HEAD" : options.asQuery ? "GET" : options.upload ? "PUT" : body.kind !== "none" || options.hasData ? "POST" : "GET");
  return { command: { method, url, headers, body }, ignored: options.ignored, unreadFiles: options.unreadFiles };
}
function readCurl(source, { shell, certain }) {
  const tokenize = shell === "bash" ? tokenizeBash : shell === "cmd" ? tokenizeCmd : tokenizePowerShell;
  const tokens = tokenize(source) ?? (certain ? null : tokenizeBash(source));
  if (!tokens || !/^curl(\.exe)?$/i.test(tokens.words[0] ?? "")) return null;
  const options = {
    headers: [],
    removed: /* @__PURE__ */ new Set(),
    method: "",
    explicitUrl: "",
    data: [],
    hasJson: false,
    hasData: false,
    urlQuery: [],
    parts: [],
    upload: "",
    asQuery: false,
    head: false,
    cookies: [],
    user: "",
    bearer: "",
    userAgent: "",
    referer: "",
    range: "",
    ignored: [],
    unreadFiles: []
  };
  const candidates = readOptions(tokens.words, options);
  if (tokens.rest) options.ignored.push(tokens.rest);
  return assemble(options, candidates);
}

// src/shared/http-command/read-fetch.ts
var Unreadable = class extends Error {
};
var IDENTIFIER = /[A-Za-z_$][\w$]*/y;
var ESCAPES = { n: "\n", r: "\r", t: "	", b: "\b", f: "\f", v: "\v", 0: "\0" };
var SILENT_KEYS = /* @__PURE__ */ new Set([
  "mode",
  "credentials",
  "referrerPolicy",
  "cache",
  "redirect",
  "keepalive",
  "signal",
  "priority",
  "integrity",
  "duplex",
  "window"
]);
var Reader = class {
  constructor(text2, forms) {
    this.text = text2;
    this.forms = forms;
  }
  text;
  forms;
  pos = 0;
  skipSpace() {
    this.match(/(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y, false);
  }
  /** The sticky pattern at the position, after spaces and comments. */
  match(pattern, skip = true) {
    if (skip) this.skipSpace();
    pattern.lastIndex = this.pos;
    const found = pattern.exec(this.text);
    if (found) this.pos = pattern.lastIndex;
    return found;
  }
  eat(token) {
    this.skipSpace();
    if (!this.text.startsWith(token, this.pos)) return false;
    this.pos += token.length;
    return true;
  }
  expect(token) {
    if (!this.eat(token)) throw new Unreadable();
  }
  atEnd() {
    this.skipSpace();
    return this.pos >= this.text.length;
  }
  remaining() {
    return this.text.slice(this.pos);
  }
  /** Next is `,`, `}`, `]` or `)`. */
  atSeparator() {
    this.skipSpace();
    return /^[,}\])]/.test(this.text.slice(this.pos, this.pos + 1));
  }
  string() {
    this.skipSpace();
    const quote = this.text[this.pos];
    if (quote !== "'" && quote !== '"' && quote !== "`") throw new Unreadable();
    let value = "";
    for (let i = this.pos + 1; i < this.text.length; i++) {
      const c = this.text[i];
      if (c === quote) {
        this.pos = i + 1;
        return value;
      }
      if (quote === "`" && c === "$" && this.text[i + 1] === "{") break;
      if (c !== "\\") {
        value += c;
        continue;
      }
      const m = /^\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{([\da-fA-F]{1,6})\}|([\s\S]))/.exec(this.text.slice(i, i + 10));
      if (!m) break;
      const [all, x, u4, u, other] = m;
      const code = x || u4 || u;
      if (code) value += String.fromCodePoint(Math.min(parseInt(code, 16), 1114111));
      else if (other !== "\n") value += ESCAPES[other] ?? other;
      i += all.length - 1;
    }
    throw new Unreadable();
  }
  value() {
    this.skipSpace();
    const next = this.text[this.pos];
    if (next === "'" || next === '"' || next === "`") return this.string();
    if (this.eat("{")) return this.object();
    if (this.eat("[")) return this.list("]", () => this.value());
    const number = this.match(/-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y);
    if (number) return Number(number[0]);
    const word = this.match(IDENTIFIER)?.[0];
    if (word === "true") return true;
    if (word === "false") return false;
    if (word === "null") return null;
    if (word === "undefined") return void 0;
    if (word === "JSON") return this.stringify();
    if (word === "selectedFile") return this.file();
    if (word === "await" && this.match(IDENTIFIER)?.[0] === "openAsBlob") return this.file();
    const form = word ? this.forms.get(word) : void 0;
    if (form) return { form };
    throw new Unreadable();
  }
  object() {
    return {
      object: this.list("}", () => {
        const key = this.key();
        this.expect(":");
        return [key, this.value()];
      })
    };
  }
  key() {
    return this.match(IDENTIFIER)?.[0] ?? this.match(/\d+/y)?.[0] ?? this.string();
  }
  /** Items up to the closing token, with an optional last comma. */
  list(close, item) {
    const items = [];
    while (!this.eat(close)) {
      items.push(item());
      if (!this.eat(",")) {
        this.expect(close);
        break;
      }
    }
    return items;
  }
  stringify() {
    this.expect(".");
    if (this.match(IDENTIFIER)?.[0] !== "stringify") throw new Unreadable();
    this.expect("(");
    const value = this.value();
    this.expect(")");
    return JSON.stringify(plain(value)) ?? "";
  }
  file() {
    this.expect("(");
    const path = this.string();
    this.expect(")");
    return { file: path };
  }
  /** Moves past one unreadable expression: up to a `,` or a closing bracket at depth 0, over strings and comments. */
  skipExpression() {
    let depth = 0;
    while (!this.atEnd()) {
      const c = this.text[this.pos];
      if (depth === 0 && /[,}\])]/.test(c)) return;
      if (c === "'" || c === '"' || c === "`") {
        this.match(/(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1?/y);
        continue;
      }
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) depth--;
      this.pos++;
    }
  }
};
function plain(value) {
  if (Array.isArray(value)) return value.map(plain);
  if (value === null || typeof value !== "object") return value;
  if ("object" in value) return Object.fromEntries(value.object.map(([key, item]) => [key, plain(item)]));
  throw new Unreadable();
}
function readHeaders(value) {
  if (value === void 0) return [];
  let pairs;
  if (Array.isArray(value)) pairs = value;
  else if (value !== null && typeof value === "object" && "object" in value) pairs = value.object;
  else throw new Unreadable();
  return pairs.map((pair) => {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string") throw new Unreadable();
    const content = pair[1];
    if (content !== null && typeof content === "object") throw new Unreadable();
    return { name: pair[0], value: String(content) };
  });
}
function readBody(value) {
  if (value === null || value === void 0 || value === "") return { kind: "none" };
  if (typeof value === "string") return { kind: "text", text: value };
  if (typeof value === "object" && "form" in value) return { kind: "multipart", parts: value.form };
  if (typeof value === "object" && "file" in value) return { kind: "file", path: value.file };
  throw new Unreadable();
}
function readStatements(reader, forms) {
  reader.match(/const\s*\{\s*openAsBlob\s*\}\s*=\s*await\s+import\s*\(\s*(["'])node:fs\1\s*\)\s*;?/y);
  let form;
  while (form = reader.match(/const\s+([\w$]+)\s*=\s*new\s+FormData\s*\(\s*\)\s*;?/y)) {
    const name = form[1];
    const parts = [];
    forms.set(name, parts);
    while (reader.match(new RegExp(`${name.replace(/\$/g, "\\$")}\\.append\\s*\\(`, "y"))) {
      const field = reader.string();
      reader.expect(",");
      const content = reader.value();
      const fileName = reader.eat(",") && !reader.atSeparator() ? reader.string() : void 0;
      reader.expect(")");
      reader.eat(";");
      if (typeof content === "string") parts.push({ name: field, value: content, isFile: false });
      else if (content !== null && typeof content === "object" && "file" in content) {
        parts.push({ name: field, value: content.file, isFile: true, contentType: "application/octet-stream", fileName });
      } else throw new Unreadable();
    }
  }
}
function readRequestOptions(reader, ignored) {
  let method = "GET";
  let headers = [];
  let body = { kind: "none" };
  let referrer = "";
  reader.expect("{");
  while (!reader.eat("}")) {
    const key = reader.key();
    let value;
    let readable = true;
    if (reader.eat(":")) {
      const start = reader.pos;
      try {
        value = reader.value();
        if (!reader.atSeparator()) throw new Unreadable();
      } catch (error) {
        if (!(error instanceof Unreadable)) throw error;
        reader.pos = start;
        reader.skipExpression();
        readable = false;
      }
    } else {
      readable = false;
    }
    if (key === "method" || key === "headers" || key === "body") {
      if (!readable) throw new Unreadable();
      if (key === "headers") headers = readHeaders(value);
      else if (key === "body") body = readBody(value);
      else if (typeof value === "string") method = value.toUpperCase();
      else throw new Unreadable();
    } else if (key === "referrer") {
      if (typeof value === "string") referrer = value;
    } else if (!SILENT_KEYS.has(key)) {
      ignored.push(key);
    }
    if (!reader.eat(",")) {
      reader.expect("}");
      break;
    }
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(referrer) && !findHeader(headers, "referer")) {
    headers.push({ name: "Referer", value: referrer });
  }
  return { method, headers, body };
}
function readFetch(source) {
  const forms = /* @__PURE__ */ new Map();
  const reader = new Reader(source, forms);
  const ignored = [];
  try {
    readStatements(reader, forms);
    if (!reader.match(/(?:(?:const|let|var)\s+[\w$]+\s*=\s*)?(?:await\s+)?fetch\s*\(/y)) return null;
    const url = reader.string();
    const request = reader.eat(",") && !reader.eat(")") ? readRequestOptions(reader, ignored) : { method: "GET", headers: [], body: { kind: "none" } };
    reader.eat(",");
    reader.eat(")");
    reader.eat(";");
    if (!reader.atEnd()) ignored.push(reader.remaining().trim().split(/\s+/, 2).join(" ").slice(0, 40));
    return { command: { url, ...request }, ignored, unreadFiles: [] };
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
}

// src/shared/http-command/recognize.ts
var isCurlCommand = (text2) => /^curl(\.exe)?\s/i.test(text2.trimStart());
function looksLikeHttpCommand(text2) {
  const source = text2.trimStart().replace(/^(?:\/\/[^\n]*\n\s*)+/, "");
  return isCurlCommand(source) || /^(?:(?:const|let|var)\s+[\w$]+\s*=\s*)?(?:await\s+)?fetch\s*\(/.test(source) || /^const\s+[\w$]+\s*=\s*new\s+FormData\s*\(/.test(source) || /^const\s*\{\s*openAsBlob\s*\}/.test(source);
}
function detectShell(text2) {
  const found = (shell) => ({ shell, certain: true });
  const firstLine = text2.split("\n", 1)[0].trimEnd();
  if (/\s\\$/.test(firstLine)) return found("bash");
  if (/\s\^$/.test(firstLine)) return found("cmd");
  if (/\s`$/.test(firstLine)) return found("powershell");
  const exe = /^curl\.exe\s/i.test(text2);
  const first = /(?:^|\s)(\^"|\$'|'|")/.exec(text2)?.[1];
  if (first === '^"') return found("cmd");
  if (first === "$'") return found("bash");
  if (first === "'") return found(exe ? "powershell" : "bash");
  if (/`["$`\n]/.test(text2)) return found("powershell");
  const outside = text2.replace(/"(?:\\[\s\S]|[^"\\])*"/g, '""');
  if (/(?:^|\s)\$'/.test(outside)) return found("bash");
  if (/(?:^|\s)'/.test(outside)) return found(exe ? "powershell" : "bash");
  if (!text2.includes("^") && /"[^"\n]*\n/.test(text2)) return found("bash");
  return { shell: "cmd", certain: false };
}

// src/shared/http-command/types.ts
var HttpCommandError = class extends Error {
  constructor(code) {
    super(`Cannot write the HTTP command: ${code}`);
    this.code = code;
  }
  code;
};

// src/shared/http-command/write-curl.ts
function curlArguments({ method, url, headers, body }) {
  const address = url.trim().replace(/ /g, "%20");
  if (/^[-@]/.test(address) || headers.some((h) => h.name.startsWith("@"))) throw new HttpCommandError("fileOrOption");
  if (headers.some((h) => !h.name || /[:;]/.test(h.name))) throw new HttpCommandError("headerName");
  const args = [{ value: address }];
  if (/[[\]{}]/.test(address)) args.push({ option: "-g" });
  if (method === "HEAD") {
    if (body.kind !== "none") throw new HttpCommandError("headBody");
    args.push({ option: "--head" });
  } else if (method !== "GET" || body.kind !== "none") {
    args.push({ option: "-X", value: method });
  }
  for (const { name, value } of headers) {
    if (body.kind === "multipart" && name.toLowerCase() === "content-type") continue;
    args.push({ option: "-H", value: value.trim() ? `${name}: ${value}` : `${name};` });
  }
  if ((body.kind === "text" || body.kind === "file") && !findHeader(headers, "content-type")) {
    args.push({ option: "-H", value: "Content-Type:" });
  }
  if (body.kind === "text") args.push({ option: "--data-raw", value: body.text, multiline: true });
  if (body.kind === "file") {
    if (body.path === "-") throw new HttpCommandError("filePath");
    args.push({ option: "--data-binary", value: `@${body.path}` });
  }
  if (body.kind === "multipart") {
    for (const part of body.parts) {
      if (!part.name || part.name.includes("=")) throw new HttpCommandError("formName");
      if (!part.isFile) {
        args.push({ option: "--form-string", value: `${part.name}=${part.value}`, multiline: true });
        continue;
      }
      if (part.value === "-") throw new HttpCommandError("filePath");
      const path = part.value.replace(/[\\"]/g, "\\$&");
      args.push({ option: "-F", value: `${part.name}=@"${path}";type=${part.contentType ?? "application/octet-stream"}` });
    }
  }
  return args;
}

// src/shared/http-command/quote-bash.ts
var hex = (c) => Array.from(new TextEncoder().encode(c), (b) => `\\x${b.toString(16).padStart(2, "0")}`).join("");
function quoteBash(value) {
  if (!/[\x00-\x1f\x7f-\x9f!]/.test(value)) return `'${value.replace(/'/g, "'\\''")}'`;
  const escaped = value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/[\x00-\x1f\x7f-\x9f!]/g, hex);
  return `$'${escaped}'`;
}
function writeBash(command, lineBreaks) {
  const parts = curlArguments(command).map(({ option, value }) => [option, value === void 0 ? void 0 : quoteBash(value)].filter(Boolean).join(" "));
  return ["curl", ...parts].join(lineBreaks ? " \\\n  " : " ");
}

// src/shared/http-command/quote-cmd.ts
var CMD_LINE_LIMIT = 8e3;
var CMD_LINE_MAX = 8190;
var CMD_ARGS_LIMIT = 32e3;
function quoteCmdArgument(value) {
  const argument = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&")}"`;
  let quoted = "";
  let afterPercent = false;
  for (const character of argument) {
    if (character === "\n") quoted += "^\n\n";
    else if (character === "%") quoted += "%";
    else if (afterPercent || '^&|<>()!"'.includes(character)) quoted += `^${character}`;
    else quoted += character;
    afterPercent = character === "%";
  }
  return quoted;
}
function wrapCmdLines(command) {
  let wrapped = "";
  let length = 0;
  for (const token of command.match(/\^\n\n|\^?\n|\^?[^\n]/gu) ?? []) {
    if (token.endsWith("\n")) {
      wrapped += token;
      length = 0;
      continue;
    }
    if (length + token.length > CMD_LINE_LIMIT && token !== "%") {
      const character = token.startsWith("^") && token.length > 1 ? token.slice(1) : token;
      wrapped += `^
${character}`;
      length = character.length;
      continue;
    }
    wrapped += token;
    length += token.length;
    if (length > CMD_LINE_MAX) throw new HttpCommandError("tooLong");
  }
  return wrapped;
}
function plainJsonWhitespace(body) {
  if (!/[\t\r]/.test(body)) return body;
  try {
    JSON.parse(body);
  } catch {
    return body;
  }
  return body.replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
}
function writeCmd(command) {
  const body = command.body.kind === "text" ? { ...command.body, text: plainJsonWhitespace(command.body.text) } : command.body;
  const args = curlArguments({ ...command, body });
  for (const { value, multiline } of args) {
    if (value === void 0) continue;
    if (/[\x00-\x09\x0b-\x1f\x7f]/.test(value) || !multiline && value.includes("\n")) {
      throw new HttpCommandError("controlChar");
    }
  }
  const size = args.reduce((sum, { value = "" }) => sum + value.length + (value.match(/["\\]/g)?.length ?? 0) + 16, 0);
  if (size > CMD_ARGS_LIMIT) throw new HttpCommandError("tooLong");
  const parts = args.map(({ option, value }) => [option, value === void 0 ? void 0 : quoteCmdArgument(value)].filter(Boolean).join(" "));
  return wrapCmdLines(["curl", ...parts].join(" ^\n  "));
}

// src/shared/http-command/write-fetch.ts
var text = (value) => JSON.stringify(value);
var fileExpression = (path, nodeJs) => nodeJs ? `await openAsBlob(${text(path)})` : `selectedFile(${text(path)})`;
function writeHeaders(headers) {
  const repeats = new Set(headers.map((h) => h.name.toLowerCase())).size < headers.length;
  const entries = headers.map(({ name, value }) => repeats ? `    [${text(name)}, ${text(value)}]` : `    ${text(name)}: ${text(value)}`);
  const [open, close] = repeats ? ["[", "]"] : ["{", "}"];
  return `  headers: ${open}
${entries.join(",\n")}
  ${close}`;
}
function appendLine(part, nodeJs) {
  const content = part.isFile ? `${fileExpression(part.value, nodeJs)}, ${text(part.value.split(/[\\/]/).pop() ?? "")}` : text(part.value);
  return `form.append(${text(part.name)}, ${content});`;
}
function writeFetch({ method, url, headers, body }, nodeJs) {
  const lines = [];
  const hasFile = body.kind === "file" || body.kind === "multipart" && body.parts.some((part) => part.isFile);
  if (hasFile) {
    lines.push(nodeJs ? 'const { openAsBlob } = await import("node:fs");' : "// Choose this file yourself: a page cannot read a local path.");
  }
  if (body.kind === "multipart") {
    lines.push("const form = new FormData();", ...body.parts.map((part) => appendLine(part, nodeJs)));
  }
  const options = [];
  if (method !== "GET") options.push(`  method: ${text(method)}`);
  const sent = body.kind === "multipart" && findHeader(headers, "content-type") ? headers.filter((h) => h.name.toLowerCase() !== "content-type") : headers;
  if (sent.length) options.push(writeHeaders(sent));
  if (body.kind === "text") options.push(`  body: ${text(body.text)}`);
  if (body.kind === "multipart") options.push("  body: form");
  if (body.kind === "file") options.push(`  body: ${fileExpression(body.path, nodeJs)}`);
  const call = `${nodeJs ? "const res = await fetch" : "fetch"}(${text(url)}`;
  lines.push(options.length ? `${call}, {
${options.join(",\n")}
});` : `${call});`);
  return lines.join("\n");
}

// src/shared/http-command/form-body.ts
var encodeFormFields = (fields) => fields.map((f) => `${encodeURIComponent(f.key)}=${encodeURIComponent(f.value)}`).join("&");
var ENCODED = /^(?:[A-Za-z0-9\-._~!'()*+]|%[\dA-Fa-f]{2})*$/;
function decodeFormFields(text2) {
  const fields = [];
  for (const pair of text2.split("&")) {
    const eq = pair.indexOf("=");
    const [key, value] = [pair.slice(0, eq), pair.slice(eq + 1)];
    if (eq < 1 || !ENCODED.test(key) || !ENCODED.test(value)) return null;
    try {
      const decode = (s) => decodeURIComponent(s.replace(/\+/g, "%20"));
      fields.push({ key: decode(key), value: decode(value) });
    } catch {
      return null;
    }
  }
  return fields.every((f) => f.key === f.key.trim() && f.key) ? fields : null;
}

// src/shared/http-command/http-command.ts
function parseHttpCommand(text2) {
  const source = text2.replace(/\r\n?/g, "\n").trim();
  if (!looksLikeHttpCommand(source)) return null;
  return isCurlCommand(source) ? readCurl(source, detectShell(source)) : readFetch(source);
}
function checkCommand({ method, url, headers, body }) {
  const parts = body.kind === "multipart" ? body.parts : [];
  const lines = [
    url,
    method,
    ...headers.flatMap(({ name, value }) => [name, value]),
    ...parts.flatMap((part) => part.isFile ? [part.name, part.value] : [part.name]),
    ...body.kind === "file" ? [body.path] : []
  ];
  const data = [
    ...body.kind === "text" ? [body.text] : [],
    ...parts.flatMap((part) => part.isFile ? [] : [part.value])
  ];
  if ([...lines, ...data].some((value) => value.includes("\0"))) throw new HttpCommandError("nul");
  if (lines.some((value) => /[\r\n]/.test(value))) throw new HttpCommandError("lineBreak");
}
function writeHttpCommand(command, format, options) {
  checkCommand(command);
  if (format === "fetch") return writeFetch(command, false);
  if (format === "fetch-node") return writeFetch(command, true);
  return format === "curl-bash" ? writeBash(command, options?.lineBreaks ?? true) : writeCmd(command);
}
export {
  HttpCommandError,
  decodeFormFields,
  encodeFormFields,
  findHeader,
  headerRecord,
  looksLikeHttpCommand,
  parseHttpCommand,
  writeHttpCommand
};
