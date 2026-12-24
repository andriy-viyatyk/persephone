// The options of curl.exe 8.23.0.

/** Short letter -> long name. */
export const CURL_SHORT: Record<string, string> = {
    // with a value
    A: "user-agent", b: "cookie", c: "cookie-jar", C: "continue-at", d: "data", D: "dump-header", e: "referer", E: "cert",
    F: "form", h: "help", H: "header", K: "config", m: "max-time", o: "output", P: "ftp-port", Q: "quote", r: "range",
    t: "telnet-option", T: "upload-file", u: "user", U: "proxy-user", w: "write-out", x: "proxy", X: "request",
    y: "speed-time", Y: "speed-limit", z: "time-cond",
    // without
    a: "append", B: "use-ascii", f: "fail", g: "globoff", G: "get", i: "show-headers", I: "head", j: "junk-session-cookies",
    J: "remote-header-name", k: "insecure", l: "list-only", L: "location", M: "manual", n: "netrc", N: "no-buffer",
    O: "remote-name", p: "proxytunnel", q: "disable", R: "remote-time", s: "silent", S: "show-error", v: "verbose",
    V: "version", Z: "parallel", ":": "next", "#": "progress-bar", "0": "http1.0", "1": "tlsv1", "2": "sslv2",
    "3": "sslv3", "4": "ipv4", "6": "ipv6",
};

const words = (lines: string[]) => new Set(lines.join(" ").split(" "));

/** All options that take a value (`curl --help all`). */
export const CURL_VALUE_OPTIONS = words([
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
    "trace-ascii trace-config unix-socket upload-file upload-flags url url-query user user-agent variable vlan-priority write-out",
]);

/** Options that do not change the request that is sent: output, progress, timing, retries, protocol version. */
export const CURL_SILENT = words([
    "alt-svc basic ciphers compressed connect-timeout cookie-jar create-dirs create-file-mode curves disable dump-header etag-save",
    "expect100-timeout fail fail-early fail-with-body globoff happy-eyeballs-timeout-ms hsts http1.1 http2 http3 include ip-tos ipv4 ipv6",
    "keepalive-cnt keepalive-time libcurl limit-rate location max-filesize max-redirs max-time no-alpn no-buffer no-clobber no-keepalive",
    "no-progress-meter no-sessionid out-null output output-dir parallel parallel-max parallel-max-host progress-bar remote-header-name",
    "remote-name remote-name-all remote-time remove-on-error retry retry-all-errors retry-connrefused retry-delay retry-max-time show-error",
    "show-headers silent speed-limit speed-time stderr styled-output suppress-connect-headers tcp-fastopen tcp-nodelay tls-max tls13-ciphers",
    "tlsv1 tlsv1.0 tlsv1.1 tlsv1.2 tlsv1.3 trace trace-ascii trace-config verbose vlan-priority write-out xattr",
]);
