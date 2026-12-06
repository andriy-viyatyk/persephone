# Cloud boards roadmap

**Date:** 2026-12-05 · **Status:** idea, recorded for later; not investigated and not split into epics.

## Goal

A third host for Persephone boards, next to Persephone and VS Code (`vscode-persephone-boards`): a Node service in
Azure, working name **azure-persephone-boards**, that

- **runs boards in a normal browser** for everyone with access, with no Persephone install;
- **lets AI agents build and change boards on the service** through MCP (the same single `call` tool as `persephone`
  and `persephone-vscode`): edit the board's files, reload it, test it in a browser, commit it to a repository;
- **gives boards Azure resources** (Service Bus, SQL Server, Cosmos DB, Storage, App Insights, …) that the service is
  configured with and hands out per board, within limits, without a board ever holding a credential;
- **promotes a board from dev to UAT and production** after review and approval, through the people who own those
  environments.

The same board folder keeps running in Persephone and VS Code where the capabilities it needs exist there.

## Who builds boards, and how a board reaches production

Everyone with access to the **dev** environment can build boards: developers, the data team, analysts, and invited
people from the business side who bring ideas. Because the agent writes the code, it makes no difference who builds
the first version: a business user who knows the problem can build v1, and developers improve it afterwards. Building
is collaborative:

1. Someone has an idea and builds a first version with an agent on dev.
2. They **present** it: a link to the running board on dev.
3. Others **improve** it, alone or together. For example, a developer reworks the UI of an analyst's board and keeps
   the analyst's calculation; the analyst checks that the numbers did not change.
4. The board is **reviewed and approved** on dev.
5. DevOps, or whoever owns the target environment, **publishes** it to UAT and then to production.

Nobody edits a board on UAT or production. Those environments only run approved versions.

## Principles

1. **One board format, three hosts.** A board is the same folder (manifest, `index.html`, scripts, `lib/`) in every
   host. Each host declares which bridge version and features it supports (`BOARD_BRIDGE_VERSION`); a board checks for a
   feature instead of assuming a host.
2. **Resources are capability contracts, not host APIs.** `azure.sql@1`, `azure.servicebus@1`, `azure.cosmos@1`, … use
   Persephone's capability system. The cloud service provides them with its managed identity and the broker's limits;
   in Persephone or VS Code a provider board can provide the same contracts with the user's own `az login`. A board that
   uses only contracts runs in all three hosts.
3. **Git is the source of truth.** The service's copy of a board is a working copy. Reviews are pull requests;
   promotion is a release pipeline.
4. **Environments are separate deployments.** Dev, UAT and production are separate instances of the service with
   their own resources, grants and sign-in. Agent tools and editing exist **only on dev**; UAT and production are
   run-only and receive boards only from the pipeline.
5. **A board never holds a credential.** It names a resource by a logical name; the service binds that name to a real
   resource per environment and carries out each call within the grant.
6. **Every board is isolated.** Its page has its own origin; its server code runs in a sandbox; it reaches only the
   resources it was granted.
7. **Dev holds no sensitive production data.** Agents read what they test against, and whatever they read goes to the
   model provider. Dev resources hold synthetic or de-identified data only.

## Architecture

```
┌──────────────── azure-persephone-boards (one instance per environment) ────────────────┐
│ web host ─ serves boards on per-board origins, injects the web bridge (window.persephone)│
│ board services ─ executeNode / service scripts, each board in its own sandbox           │
│ resource broker ─ logical name → real resource per environment; grants, quotas, audit   │
│ agent surface (dev only) ─ MCP `call`: boards · files · browser · git · resources       │
│ identity ─ Entra sign-in for people; MCP OAuth for agents; roles                        │
└──────────────────────────────────────────────────────────────────────────────────────────┘
        │ managed identity                         │ git (PRs, tags)
        ▼                                          ▼
  Service Bus · SQL · Cosmos · Storage · …    board repository → release pipeline → UAT / prod
```

### Web host and bridge

- Serves a board folder and injects a web implementation of `window.persephone`. First set, from an existing
  monitoring board that would be the pilot: `storage` (server-side, per user and board), `notify` (a toast),
  `executeNode` and `service` (the script runs on the server; its stdin/stdout or message port is carried over a
  WebSocket), opening external links (`window.open`), `i18n`, theme variables with web defaults.
- Persephone-only APIs (`aiVision`, `page`, local files, clipboard, the Persephone window) are absent; the manifest's
  permissions decide what a board may ask for, and the host refuses the rest.
- Each board gets its own origin (for example a subdomain per board) and a Content Security Policy, so one board cannot
  read another's storage or act with the viewer's session. Persephone gives each board its own `board://` origin for
  the same reason.
- The service starts only the scripts a board declares. Board services run in a sandbox: Azure Container Apps dynamic
  sessions (Hyper-V isolated, made for untrusted code) or a container per board; outbound network limited to the
  broker.

### Agent surface (dev only)

An MCP server with one `call` tool, discoverable like the other two hosts:

| Node | Purpose |
|---|---|
| `boards` | create from a template, list, open, reload, logs, console messages, errors |
| `files` | read, write, edit, glob, grep, scoped to one board's working copy (Mneme already has this tool set and shape) |
| `browser` | a headless Chromium on the service: open a board, snapshot, screenshot, click, type |
| `git` | status, diff, commit to the author's branch, open a pull request |
| `resources` | the resources a board asked for and was granted on dev; a dry-run call |

An agent can also test the dev URL from the user's own Persephone browser tab through Persephone's MCP. Each author
works on their own branch, and each branch has its own preview URL, so two people can change the same board at once.

**Authors who are not developers** will not set up Claude Code or an MCP client. The service offers them two ways in:

- a **built-in agent chat** on dev: a page next to the board's preview, with the agent using the same `call` tools
  through the Claude API (Persephone's Agent Chat board is the model);
- connecting the dev MCP server to **Claude Desktop or claude.ai** as a custom connector.

Git stays out of their way: **Save version** commits to their branch, **Ask for review** opens the pull request,
**Share** copies the preview URL. Templates and example boards give a starting point.

### Resource broker

A board asks for resources in its manifest by logical name and access:

```json
"resources": [
  { "type": "sql", "name": "reporting", "access": "read" },
  { "type": "servicebus", "name": "orders", "access": "send", "entities": ["order-events"] }
]
```

- **Bindings:** each environment's configuration maps `reporting` to its own database, `orders` to its own namespace.
  The board's code is identical in every environment.
- **Grants:** an owner of the environment approves each request. Grants live in the environment's configuration
  repository, so every grant is a reviewed change with history. A request that was not granted is refused with a reason.
- **Scoping per type:**

  | Type | Limit per board |
  |---|---|
  | SQL Server | a contained database user or schema with only the granted rights |
  | Cosmos DB | a container, or a partition-key prefix |
  | Service Bus | the named queues, topics and subscriptions; send and/or receive |
  | Storage | a container or prefix |
  | App Insights / Monitor | read queries on the named resources |

- **Quotas and audit:** call rates, result sizes and run time per board; every call logged with board, user and
  resource.

### Identity and roles

- People sign in with Entra ID. Roles: **viewer**, **author** (dev only), **environment owner** (approves grants and
  promotions). Authors are members of a dev group: IT teams by default, business users by invitation.
- In production, who may open a board is set per board, for example by an Entra group named in the environment's
  configuration.
- Agents connect to the dev MCP server with the person's own sign-in (MCP's OAuth authorization), so commits and
  actions are attributed to a person.
- Runtime resource access uses the service's managed identity, limited by the broker. Acting with each viewer's own
  permissions (on-behalf-of) is possible later but much harder, and not every resource supports it.

## Environments

| | Dev | UAT | Production |
|---|---|---|---|
| Who | developers, data and analytics users, invited business users | testers, board owners | the board's audience |
| Editing and agent tools | yes | no | no |
| Data | synthetic or de-identified | as the environment's policy says | production |
| Where boards come from | authors' branches | the pipeline, approved versions | the pipeline, after UAT |
| Grants approved by | dev owners | DevOps | DevOps |

## User flows

- **Build:** an author starts a board from a template through the agent; it runs at once on a preview URL.
- **Present:** the author shares the preview URL; viewers on dev open it in a browser or in Persephone.
- **Improve together:** a second author takes over a branch or opens their own; the pull request shows what changed
  (UI only, or the calculation too), with screenshots the agent took.
- **Approve:** pull request review on dev, under the repository's branch policies.
- **Publish:** a tagged board version goes through the release pipeline to UAT and then production, each step
  approved by the environment owner. New resource grants are approved in the same step.

## Phases

Each phase becomes one or more epics when picked up.

1. **Web host on one machine.** Run the pilot board in a plain browser from a local web host. Switch its Azure access
   from the `az` CLI to `DefaultAzureCredential` (local `az login` on a desktop, managed identity in Azure). Proves
   the bridge without any cloud work.
2. **Hosted runtime.** One environment in Azure with Entra sign-in, the web host and a deploy script; one board.
3. **Agent surface on dev.** MCP `call` with boards, files, logs and reload; the headless browser; branches, preview
   URLs and pull requests; the built-in agent chat with Save version / Ask for review / Share for non-developers.
4. **Resource broker.** One type first (read-only SQL): manifest request, per-environment binding, grant in the
   configuration repository, audit. Then Service Bus, Cosmos DB, Storage.
5. **Environments and promotion.** UAT and production as run-only instances; the release pipeline with approvals;
   per-board viewer groups.
6. **Hardening and portability.** Per-board origins and sandboxed services everywhere, quotas, a security review; the
   same `azure.*` contracts provided in Persephone and VS Code by a provider board.

## Open decisions

1. **Where it lives:** the platform as its own repository (could be public, like the other hosts) with each company's
   deployment configuration private; or a fully internal project.
2. **Sandbox:** Container Apps dynamic sessions, a container app per board, or worker processes with OS limits.
3. **Which resource type first:** read-only SQL is the recommendation.
4. **Commit identity:** the author's own identity through their sign-in (recommended) or a service account with the
   author recorded in the commit.
5. **Runtime identity:** the service's managed identity (recommended) or each viewer's own permissions.
6. **Agent for non-developers:** the built-in chat (one place to set budgets and limits, recommended) or Claude
   Desktop / claude.ai connectors (no chat to build, but each user needs a suitable plan).
7. **Relation to the peer network hub** ([peer-network-roadmap.md](peer-network-roadmap.md)): both are Node services in
   Azure with OpenID Connect sign-in. They could later share a host or appear as a peer (`peers["cloud"]`); kept
   separate for now.

## Concerns

- **Agent-written code with access to company resources is remote code execution by design.** Isolation, the broker,
  outbound limits and the dev-only agent surface are the defense; a security review is due before any environment
  holds real data.
- **Data reaching the model.** An agent testing a board reads its results. Dev must hold no sensitive production data,
  and the agent surface must never exist on UAT or production.
- **Three hosts drifting apart.** The bridge contract needs one list of features per host and a check in CI.
- **Dependencies.** Boards ship npm packages (`node_modules`, lockfiles). The pipeline should install from the
  lockfile and scan, not copy a working folder.
- **Ownership after publishing.** Someone must own a production board: fixes, resource changes, retirement. The
  approval step should name an owner.
- **Boards from non-developers.** A v1 built by a business user works but may be hard to maintain. Review before UAT
  is where a developer takes it over; the pull request should say who will own it.
- **Cost:** the service, sandboxes, the headless browser, per-environment resources, and model usage, which grows
  with the number of authors. The built-in chat should have a budget per user.
- **Company approvals:** subscriptions, app registrations, managed identity grants on UAT and production resources
  belong to the people who own those environments.
