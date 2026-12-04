# Peer network roadmap

**Date:** 2026-12-04 · **Status:** idea, accepted as a direction; not yet split into epics. Supersedes the transport
and pairing design of [EPIC-039](../epics/EPIC-039.md) (MQTT broker, contact files); its feature ideas (remote file
editing, remote control, chat, remote browser mirror) are carried forward below.

## Goal

Connect Persephones running on different machines — the user's own (a home laptop, a cloud VM) and teammates' — so
that features can work across them:

- **Joined ai-vision:** the agent attached to one Persephone drives another through the `call` tree it already uses
  (`peers["cloud-vm"].pages`, `peers["cloud-vm"].window.screen.snapshot()`, …).
- **Remote files:** open the other machine's folders as an Explorer tree on a Persephone page; view and edit files, as
  the SSH, FTP and Kudu boards do for their hosts.
- **Later, optional:** chat between Persephones and other features, each a channel on the same connection.

## What the environment taught us (2026-12-04)

The design follows from a failed direct-connection attempt in the user's real setup:

- The home router sits behind the ISP's **carrier-grade NAT** (its WAN address is a private `10.x` address): nothing
  at home can accept a connection from the internet, whatever the router's port forwarding says.
- The work laptop's **managed Windows Firewall ignores local inbound rules** on non-domain networks, so it cannot
  listen even on the home network.
- The user's cloud VM is **pooled** (new hardware from day to day; the profile roams) and the user has **no admin
  rights** there: no inbound ports, and DPAPI-protected secrets stop decrypting after a hardware move (seen with
  `az login`).
- An SSH tunnel failed too: OpenSSH for Windows logins break on Entra ID accounts.

So the two ends a user cares about can usually only **connect out**. Something both can reach must join them: a
server with a public address. The user is willing to run one (Azure, see "Hosting"). Because Persephone is a public
app and that server is personal, the server side must be **replaceable**: anyone can run their own.

## Principles

1. **Networking is a provider, not core.** Core Persephone defines a contract, `persephone.networking@1`; a **board**
   implements it with its own server (accounts, groups, device registration, presence, request delivery, relay).
   Network settings and sign-in live in that board. Replacing the board replaces the network; nothing else changes.
   Features that need a network (the "…" menu switches, the Network panel, `peers`) appear only while a trusted
   provider is installed.
2. **The provider is untrusted plumbing.** Core keeps everything that decides security:
   - the device **identity key** (the private key never leaves core, not even to the provider board);
   - **end-to-end encryption** between the two Persephones over the provider's byte stream, with the peer's key
     pinned after the first approval and a loud warning if it ever changes;
   - the **approve / reject** prompt for incoming connections and the channel grants (core UI, so a board cannot fake
     an approval);
   - the channel layer and every feature on it.

   A malicious or buggy provider can spam requests or drop connections; it cannot read traffic, drive a Persephone,
   or approve anything.
3. **One connection, many channels.** A connection carries independent channels, each of a registered channel type
   (`mcp`, later `fs`, `chat`, …): symmetric (either side opens), flow-controlled per channel, fairly scheduled so a
   large file transfer never starves an interactive channel, and exposed to features as ordinary streams. Each type
   declares metadata (owner, display name, what the peer can do with it, risk level) from which the grant and switch
   UI is built, so new features need no UI changes.
4. **Two levels of channel control**, both per peer device and per channel type, set on the side being accessed:
   **grants** (persisted: the most this device may ever use here; nothing by default) and **live switches** (per
   connection, in memory: switch a granted type on or off while connected; switching off closes its channels). A
   channel opens only when granted and switched on; refusals carry a reason (`unknown-type`, `not-granted`,
   `switched-off`, `unavailable`).
5. **Manual and off by default.** Going online and connecting are explicit user actions; both are off after every
   restart. No automatic reconnects. Registration with a network persists.
6. **Identity keys are files**, owner-readable only, not DPAPI/`safeStorage` (pooled VMs break DPAPI). A lost key is
   reported, never silently replaced.
7. **Features reuse existing protocols where one fits.** The `mcp` channel carries Persephone's MCP server; the `fs`
   channel follows the remote trees decisions (pages persist a peer key, not addresses; writes opt-in; links are
   untrusted input).

## Architecture

```
┌───────────── features (channel types, core) ─────────────┐
│ mcp (joined ai-vision) · fs (remote trees/files) · chat?  │
├───────────── channel layer (core) ───────────────────────┤
│ open/accept/refuse · per-channel flow control · fairness  │
│ grants + live switches · refusal reasons                  │
├───────────── secure link (core) ─────────────────────────┤
│ end-to-end encryption, mutual auth with pinned device keys│
├───────────── byte stream from a provider ────────────────┤
│ persephone.networking@1 → board service → its server/relay│
└───────────────────────────────────────────────────────────┘
```

### Contracts (sketch)

**`persephone.networking@1`**, implemented by a provider board's service (capability methods of kind `call` and
`channel`):

| Method | Kind | Purpose |
|---|---|---|
| `getStatus()` / `setOnline(on)` | call | the "…" menu **Online** switch; registration state |
| `listDevices()` | call | `{ deviceId, name, owner, online, keyFingerprint, network }` |
| `events` | channel | presence changes, incoming connection requests, answers |
| `requestConnection(deviceId)` / `answer(requestId, accepted)` | call | deliver requests and answers |
| `connect(sessionId)` | channel | a raw byte stream to the peer (through the relay); core runs the secure link inside it |

**`persephone.identity@1`**, a platform capability core offers to provider boards: `getPublicKey()` and
`signChallenge(bytes)`, so a board can register this device with its server and prove possession of the key without
ever holding it.

### User flows (with the reference hub)

- **Join a network:** in the hub's web portal, the network admin creates an **access key**; in Persephone, the hub
  board's settings take the hub address and the key. The board registers the device (public key + a signed
  challenge). The admin sees the device in the portal and can revoke it.
- **Connect:** Persephone's Network panel lists devices in the user's networks with online status. **Connect** sends
  a request; the other Persephone shows *"<device> wants to connect"* with **Approve / Reject** and the channels to
  allow (once, or remembered for that device). On approval the provider joins the two streams and core establishes the
  encrypted link.
- **Teammates:** the admin sends a teammate an access key for a shared network; the teammate's devices appear in the
  list; every connection still needs approval on the accessed side.

## Phases

Each phase becomes one or more epics when picked up.

1. **Core foundation.** Identity key and `persephone.identity@1`; the secure link over an abstract byte stream; the
   channel layer with grants, live switches and refusal reasons; the approval prompt and grant settings; the
   `persephone.networking@1` contract and its consumer UI (Network panel, "…" switches, shown only with a provider); a
   **test provider** for development (in-process loopback, or a minimal relay on `persephone-vm`) with a test-only
   channel type for flow-control checks. Bumps `BOARD_BRIDGE_VERSION`.
2. **Joined ai-vision.** The `mcp` channel (the accepting side serves `createMcpServer()` over the channel; the
   opening side runs an MCP client) and the `peers[name]` node in the main call-tree root, image results included.
3. **Reference hub: server and board.** A small server (TypeScript/Node, SQLite) with: a web portal; sign-in with
   Microsoft or Google (OpenID Connect, no stored passwords); networks with admins and members; access keys;
   device registration and revocation; presence; request delivery; the relay (`wss://` on port 443); a status page
   usable from a phone. Plus the hub board implementing `persephone.networking@1`. Deployed on the user's Azure VM.
4. **Remote trees and files.** An `fs` channel type with grants `fs.read` / `fs.write` and an allowlist of shared
   roots on the accessed side; a core tree provider and content provider for the peer's files, following the remote
   trees roadmap (Explorer tree on a new page, open/edit/save, cross-tree copy/move).
5. **Optional: chat.** Live chat is a simple channel type. Messages for offline devices and group chat need the
   server to store messages, which is a different trust and storage model; it is recorded here and left out of this
   roadmap's committed scope.

### Later ideas

- A **direct provider board** for the home network or reachable hosts: listener/connector with a one-time pairing
  file (the first design of 2026-12-04), no server.
- **Board-registered channel types** (`board:<board-id>/<name>`), behind a manifest permission, off by default.
- A narrower `mcp` grant ("no scripts": ai-vision and pages without `script.execute`).
- Several networking providers at once.
- Remote browser mirror (EPIC-039's screencast idea) as a channel type.

## Hosting (the user's reference hub)

- **Azure**, the user's personal Pay-As-You-Go subscription (not the company's), **East US** (next to the user's
  cloud VM, so the relay adds little delay).
- **Ubuntu Server 24.04 LTS**, size **B2pts_v2** (2 ARM vCPU, 1 GB) plus a 2 GB swap file; **Standard SSD E4
  (32 GB)** — the OS needs about 4 GB, the hub under 1 GB, SQLite and rotated logs little.
- Static IPv4 with the free Azure DNS label (`<name>.eastus.cloudapp.azure.com`) for a Let's Encrypt certificate;
  port 443 open, SSH (22) only from the user's current IP, key login only.
- About **$12.20/month** at list prices of 2026-12-04 ($6.13 VM + $3.65 IP + $2.40 disk); first 100 GB/month of
  outbound traffic free.
- Connecting a company-managed machine (the cloud VM) to a personal hub needs the company's approval; the user
  checks with IT.

## Open decisions

1. **Where the hub lives:** a separate repo (private while the server is personal) or `persephone-boards` (board) plus
   a separate server repo. Recommendation: hub board in `persephone-boards` as a public reference implementation with
   a configurable server URL; server in its own repo.
2. **One provider at a time in v1** (recommended) or several.
3. **Hub stack:** TypeScript/Node (recommended: shares message types with Persephone, easy portal) or Rust.
4. **Portal sign-in:** OpenID Connect with Microsoft/Google accounts (recommended) or own passwords with TOTP.

## Concerns

- **Capability channels as bulk byte streams.** The relay stream runs through the capability `channel` kind and the
  shared service channel (windowed acks). Phase 1 must measure whether it carries large transfers with backpressure, or
  whether the contract needs a dedicated stream path.
- **Security review** at the end of phases 1 and 3: the secure link, key pinning, the approval path, the hub's
  authentication, and resource limits (half-open connections, channel counts, frame sizes).
- **Version skew** between Persephones and between a Persephone and its hub: protocol versions and channel-type
  negotiation in the link hello.
- **Bridge version.** New capabilities offered to boards and the networking contract change the board-facing API:
  bump `BOARD_BRIDGE_VERSION` with a history line.
- **PII on the hub.** The hub stores account emails and device names; keep it to that, and never log traffic content
  (it cannot read it anyway).
