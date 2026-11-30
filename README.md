# Release Cut

Release Cut helps a release lead decide which Jira blockers to clear before cutover. Choose a target, rehearse one fix or a combination, and see exactly which work can start. A recorded rehearsal also tells you when a new dependency invalidates that decision or a new Confluence page version closes a runbook gap.

## A 30-second judging walkthrough

1. Open **Release Cut** in a Jira project's sidebar. Select a demo Confluence space and click **Seed Realistic Demo Scenario**. The progress counter advances across short Forge calls. **Pause** stops after the current call. Choosing **Jira only** opens the seeded target and lets you add the pages later. On an empty project, **Blueprint Preview** offers an immediate interactive example while you decide whether to create live data.
2. The seeder selects the real **[R] Cut over production traffic** issue. Use the role labels in the issue summaries to select **[A]** and then **[B]**. A alone leaves B blocking W. Together they make **[W] Expand the worker canary** ready. W is the strict bottleneck for R. The C/D cycle has its own link-ID witness, and Z can already start.
3. Open **Runbook & ADR Gates**. Architecture and verification have cited pages and version numbers. Rollback has a gap. Return to **Unblock & Bottlenecks** and click **Record Rehearsal Baseline** with A and B selected. A connected site receives a Teamwork Graph receipt in the rehearsal tab.

To test drift, add a real **Z blocks W** link in Jira. Edit **Cutover Runbook** in Confluence, add a **Rollback Plan** heading with a concrete restore step, and publish. Click **Refresh** on R. Look for the new Z → W link ID, W in **Blocked again with recorded assumptions**, and rollback in **Resolved evidence gaps**. The 30-second walkthrough describes the interactions. Initial data creation, Atlassian indexing, and consent screens depend on the site.

## One release decision across four Codegeist bonus categories

| Category | What a judge can verify |
| --- | --- |
| Best Agents | **Release Analyst** uses the packaged **release-rehearsal** skill to analyze the target, try a combined fix and request confirmation before recording. |
| Best App with Atlassian MCP | Enable the same three actions for an external client. Its result includes the same live link IDs, assumptions, page versions and drift as Jira. The open-source skill is packaged with the app. |
| Best Apps with Teamwork Graph Integration | The workspace identifies assigned issues with a curated graph read. Evidence expands direct page links by one graph hop. Recording writes one rehearsal document and three child gate documents. A verified unrestricted target also receives a root-to-Jira relationship. |
| Best Marketplace Published App | The Market build enables paid licensing under its own registered app ID. A separately registered Judge build supports an unlisted installation link. The publisher supplies the live listing or review evidence when available. |

```mermaid
flowchart LR
  Jira["Jira workspace / issue card"] --> S["Caller-scoped release service"]
  Rovo["Release Analyst + rehearsal skill"] --> A["Three Forge actions"]
  MCP["Cursor / Claude Code / Codex"] --> M["Atlassian-hosted MCP"]
  M --> A
  A --> S
  S --> J["Jira issues, dependency links, page links"]
  S --> C["Confluence storage XHTML and versions"]
  S --> T["Curated graph reads as the user"]
  S --> E["Graph engine + gate checker"]
  E --> K["Forge KVS baseline and drift"]
  K --> P["Publish on explicit record"]
  P --> Q["Save publication intent and schedule recovery"]
  Q -->|synchronous delivery| G["Teamwork Graph documents and eligible relationship"]
  Q -->|retry pending work as the recorder| G
```

## Reading a result

A dependency points from prerequisite to dependent. Done issues leave the unmet graph. The visible remainder partitions into **READY_NOW**, **BLOCKED**, and **IN_CYCLE**. An unreadable incoming prerequisite keeps the affected issue blocked. The report lists coverage limits. Jira itself can omit items the caller cannot browse. Release Cut understands Blocks, Depends and “must be completed before” in either direction. For a custom dependency, choose its type and direction under **Project dependency link direction**. The choice applies to every release analysis for that project. Unmapped types produce partial coverage and flag the affected issues.

Tarjan's strongly connected components pass is linear in vertices and edges. A separate breadth-first search finds a shortest directed cycle within each cyclic component. Equal lengths resolve by issue-key sequence and then link-ID sequence. A virtual source enters every source component of the unmet graph, including every member of a source cycle. A strict dominator lies on every visible path from that source to the target.

The simulator returns newly ready work, surviving cycle members released, and cleared and remaining blockers with link IDs. A candidate's ranking compares, in order, strict dominance, newly ready count, reduction in transitive unmet-prerequisite pairs, and active outgoing link count. Issue key breaks the final tie. Simulations apply only to an in-memory copy of Jira's completion state.

The gate checker reads Jira's same-site Confluence page links and their one-hop linked pages. A heading must match a gate and have substantive body text before the next equal or higher heading. Code, template instructions and placeholder-only text are excluded. An unresolved same-site Confluence short link makes an otherwise missing gate indeterminate. **INDETERMINATE** means a page, traversal, or permission limit prevented a complete negative finding. The workspace selector lists up to 64 recently updated issues. Analysis reads the target and immediate linked issues directly and adds recently updated open work from the project. Linked searches follow pagination within four expansion rounds and a 96-issue graph limit. Drift distinguishes newly visible prerequisites from confirmed link additions. Evidence reads cover up to 12 direct pages and 36 pages total.

## Run and verify locally

Use Node.js 22.23.4+ on the 22.x line or 24.22.1+ on the 24.x line with npm. Run the following in `app/`. On Windows use `npm.cmd` if PowerShell restricts `npm.ps1`.

```sh
npm install
node scripts/validate-manifest.mjs .
node scripts/variant.mjs judge build
node scripts/variant.mjs market build
node scripts/validate-manifest.mjs .build/judge
node scripts/validate-manifest.mjs .build/market
npm exec --offline -- tsc --noEmit --strict -p tsconfig.json
npm test
```

The validators run offline after dependency installation. The variant commands stage source and skills, link the installed dependency tree and run the official full manifest processor. Tests cover graph oracles, real XHTML, drift replay, adapter contracts, interrupted seeding, actual resolver dispatch, connector failures and distribution. For a fresh check of the read queries against Atlassian's full SDL, download the public schema and point `RELEASE_CUT_TWG_SCHEMA` at that file before running the tests. The default suite includes a checked-in projection of the relevant fields. [Teamwork Graph schema](https://api.atlassian.com/graphql/twg/schema)

## Install on a development site

From `app/`, sign in with `npx forge login` and register an app you own with `npx forge register`. Save the resulting ARI. Deploy with `npx forge deploy -e development` and install with `npx forge install -e development --site YOUR-SITE.atlassian.net --product jira`. Jira is the required product. A site admin can connect Confluence on the same site under **Connected apps**. The seeder requires Browse Projects, Create Issues and Link Issues, a creatable standard issue type and a recognized dependency direction. The seeder checks each type’s create-screen fields, reports missing required defaults, and uses a summary role tag when labels are unavailable. To seed pages, select a space where the caller can publish. [Forge app compatibility](https://developer.atlassian.com/platform/forge/app-compatibility/)

For distribution, register two independent app identities. Put their ARIs in `app/src/distribution.json` or set `JUDGE_APP_ARI` and `MARKET_APP_ARI` in the build environment. Both staged distributions link to the public connector compliance document (`https://github.com/kasugan0-haruka/release-cut/blob/main/SECURITY_AND_COMPLIANCE.md`) configured in `app/src/distribution.json` (overridable via `RELEASE_CUT_DOCS_URL`). `node scripts/variant.mjs judge deploy -e production` and `node scripts/variant.mjs market deploy -e production` invoke Forge in their respective staged directories. Fresh, unlicensed Judge registrations can use the direct development commands immediately. Market runtime invocations with licensing enabled require an active license. Use the Judge identity for sharing, and submit the Market identity and public compliance documents for review. [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/)

The pinned manifest schema accepts the checked-in modules. Atlassian has announced an `app.rovo` metadata requirement for deployments starting January 5, 2027. Adoption requires a compatible Forge manifest/CLI release because the pinned schema rejects that property. [Rovo MCP manifest reference](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/)

## Connect Teamwork Graph

In Atlassian Administration, open **Apps → Sites → your site → Connected apps → Release Cut → Connections**. Connect **Release Cut Rehearsals**, enter a nickname and acknowledge workspace-wide publication. Use one connection for the installation. In **Permissions**, allow the graph read scopes for Jira work items, Atlassian users and Confluence pages. A developer installation also needs the matching product scopes and consenting caller.

Record a baseline and observe the receipt. **ACCEPTED** means Teamwork Graph acknowledged the four documents and, for a verified unrestricted target, its Jira relationship. **QUEUED** means a transient failure deferred ingestion. **FAILED** shows the error while preserving the local baseline. **Check live index status** shows pending or failed delivery and queries Teamwork Graph for the accepted root’s index status. Each delivery rechecks company-managed issue security, team-managed restrictions and every named issue. A protected or unverified target receives a generic title, site-root link and no Jira association. Indexing follows acceptance. Disconnecting removes that connection's published data. [Connector data, permissions and deletion](SECURITY_AND_COMPLIANCE.md)

## Use Rovo and the open-source skill

Open Rovo Chat, select **Release Analyst**, and ask “What is blocking CUT-104?” Follow with “Rehearse CUT-101 and CUT-102 together.” Ask to record the result and confirm the write. After editing Jira or Confluence, ask what changed since your rehearsal. Rovo selects the skill from its description. Use the same site and Atlassian account across interfaces to see your baseline. External agents can read the public playbook directly. [Release rehearsal skill](skill.md)

| Tool | Verb | Inputs |
| --- | --- | --- |
| `analyze-release-cut` | GET | `targetKey` |
| `simulate-unblock` | GET | `targetKey` and comma-separated `assumedDone` |
| `record-rehearsal` | CREATE | `targetKey` and optional comma-separated `assumedDone` |

## Connect an external MCP client

A site or org admin enables individual tools in **Connected apps → Release Cut** under the external MCP tool settings. Replace `APP_UUID` below with the UUID portion of the installed app's ARI. Open **Release Cut** in Jira once and grant Forge user consent with the same Atlassian account you use in the MCP client. Complete the client’s OAuth flow for that site. If an action requests consent, return to the Jira app with that account, approve access and retry the tool. The external client receives the tool results you request. [Atlassian per-installation exposure and OAuth](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/)

**Cursor** reads project servers from `.cursor/mcp.json`. Add the entry below, enable the server in MCP settings and complete the OAuth prompt. [Cursor MCP configuration](https://cursor.com/docs/customization/mcp)

```json
{
  "mcpServers": {
    "release-cut": { "url": "https://mcp.atlassian.com/forge/APP_UUID" }
  }
}
```

**Claude Code** can register the HTTP endpoint from the project terminal. Open `/mcp`, choose **release-cut** and authenticate. [Claude Code MCP](https://code.claude.com/docs/en/mcp)

```sh
claude mcp add --transport http release-cut https://mcp.atlassian.com/forge/APP_UUID
```

**Codex CLI** supports a streamable HTTP server and OAuth login. Run these commands on the developer workstation. [Codex MCP configuration](https://developers.openai.com/codex/mcp/)

```sh
codex mcp add release-cut --url https://mcp.atlassian.com/forge/APP_UUID
codex mcp login release-cut
codex mcp list
```

In any client, ask for `analyze-release-cut` with the actual target key. Compare its cycle witness or drift with a refreshed Jira workspace. The release analysis has no model call, external runtime API key or separately hosted backend. Atlassian and third-party client plans, quotas and billing apply to their own services.

[Privacy policy](PRIVACY_POLICY.md) · [Security and compliance](SECURITY_AND_COMPLIANCE.md) · [Support](SUPPORT.md) · [MIT license](LICENSE)
