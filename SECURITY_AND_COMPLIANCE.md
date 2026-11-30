# Release Cut security and connector documentation

Last reviewed November 30, 2026. This document describes the **Release Cut Rehearsals** Teamwork Graph connector for customers, installation administrators and Marketplace reviewers.

**Publication grants workspace-wide visibility. Disconnecting the connection removes its published history.** A Jira source edit, deletion or later application of an issue security level does not retract an existing historical rehearsal. Customers requiring immediate propagation of source access changes should keep connector publication disabled. The Jira analysis, private rehearsal baseline and live drift comparison also work independently. [Atlassian connector requirements](https://developer.atlassian.com/platform/teamwork-graph/connector-requirements-and-best-practices/)

## Data scope and processing boundary

Jira Cloud supplies work-item metadata, dependency directions, status categories, company-managed security, team-managed issue restrictions and remote links. Confluence supplies page versions, titles and storage XHTML. Curated Teamwork Graph queries identify the caller's assigned Jira work and pages linked exactly one hop from a directly linked page. Reads use `api.asUser()`. Only same-origin Jira links to numeric Confluence page IDs lead to product requests. Page content is parsed as data. Gate results carry versioned citations.

Recording saves a private Forge KVS baseline with a UTF-8 serialized size strictly below 240 KiB. Its key includes a digest of the account and target issue identities within the installation. The app stores the visible dependency and gate facts needed for replay and up to 50 observed issue IDs for Jira search reconciliation. An installation-scoped storage entity gives each seed invocation a conditional, expiring project lease. Historical page bodies, account profiles, tokens, request headers and customer API secrets are outside the stored data model. Live analysis checks target access before reading or disclosing baseline-derived results.

Release Cut uses Forge-managed compute, KVS, the asynchronous events service and Atlassian's product and graph APIs. The manifest declares no external destinations. The icon is served by Atlassian. The public documentation URL is a reader-facing link. External client delivery runs through the Atlassian-hosted MCP endpoint and admin-enabled OAuth. Atlassian evaluates Runs on Atlassian eligibility and Marketplace publication for the registered distribution. [Runs on Atlassian](https://developer.atlassian.com/platform/forge/runs-on-atlassian/)

## Objects, relationships and audience

| Published item | Fields and purpose |
| --- | --- |
| Root `atlassian:document` | Content-derived external ID, timestamp/sequence number, display title, URL, assumed-complete issue labels and newly ready labels |
| Three child `atlassian:document` objects | Gate name and state, timestamp, shared destination URL and `parentKey` identifying the root. Each object has its own stable external ID. |
| `external-document-works-on-jira-work-item` | Relationship from the root document to the numeric Jira issue ID of a verified unrestricted target |
| Permission principal | `ATLASSIAN_WORKSPACE` on all four documents. The connector declares `replicatesPermissions: false`. |

The source Jira and Confluence records retain their native permissions. Workspace members can discover the publication through Atlassian experiences such as Search and Rovo. Every delivery rechecks the target, assumed issues, newly ready issues and Jira keys in the target summary with the recorder’s permissions. A company-managed security level, a nonempty team-managed restriction array or map, or missing verification triggers redaction. A protected target receives a generic title and site-root URL and publishes no Jira association. Protected references in text receive a generic label. Verified unrestricted targets retain human-readable keys and summaries. **Project-level browse restrictions alone do not trigger redaction.** Page titles, bodies, evidence excerpts, user names and account IDs are excluded from the publication. [Teamwork Graph permissions](https://developer.atlassian.com/platform/teamwork-graph/permissions/)

Use this connector for software-release rehearsal metadata. Do not publish emails, calendar entries, meeting recordings, HR system records, regulated financial or health data, or special-category personal data under GDPR or similar laws. A project owner should review issue summaries before authorizing workspace publication. Apply source-system policies and rights to any data placed in those summaries. [Atlassian connector terms and restrictions](https://developer.atlassian.com/platform/forge/manifest-reference/modules/teamwork-graph-connector/)

## Synchronization and failure handling

The connector declares append fidelity and manual, record-triggered synchronization. It has no scheduled crawler, incremental source mirror or bulk backfill. The app records the connection ID on a lifecycle callback. Each explicit record persists a private publication intent and schedules a delayed recovery event before sending the synchronous object batch and eligible relationship. The event carries only a storage key. Background verification uses the recorder’s identity with read-only Jira impersonation. The recovery worker checks the registration and delivery status before sending. Identical rehearsal data uses stable external IDs. A changed rehearsal gets a new root and child IDs.

- **ACCEPTED** requires acknowledgement of all four objects and any eligible relationship. Search indexing is asynchronous.
- **QUEUED** indicates a pending Forge retry for a transient connection, rate-limit or service failure. The worker reuses the same identifiers and verifies the original connection is still active.
- **FAILED** reports a validation, partial-write or queue failure. The worker records permanent rejections and stops retrying. Pending inputs and terminal receipts have a seven-day KVS expiry. The local baseline survives. After correcting the cause, record again to complete the same publication. A partial rejection can leave accepted objects awaiting the relationship.
- **DISCONNECTED** means recording completed locally. In the rehearsal tab, **Check live index status** queries the root document by external ID. The SDK can report `INDEXED`, `NOT_INDEXED`, `UNKNOWN` or `UNSUPPORTED_ENTITY`. [Index status reference](https://developer.atlassian.com/platform/teamwork-graph/connector-reference/object-operations/get-object-index-status-by-external-id/)

## Administrator controls and disposal

Enable the connector under **Atlassian Administration → Apps → Sites → your site → Connected apps → Release Cut → Connections**. Use a nickname and acknowledge the publication audience. After upgrading an older installation whose registration stored only an ID, edit the connection and explicitly acknowledge workspace publication again. Configure one connection for the installation. The app uses one active connection for a record. Granting curated read scopes and enabling external MCP tools are separate admin controls. A customer can use the read-only actions and leave the recording tool disabled for external clients.

To stop publication and purge stale published data, **disconnect the connection**. Atlassian removes the records ingested under that connection. Release Cut deletes its connection registration and ignores queued jobs for the disconnected ID. The deletion callback also runs with an inactive Marketplace license. Source deletions are not streamed to Teamwork Graph. A customer can delete the native scenario issues and pages separately, or uninstall the app to retire its Forge installation data. [Storage and retention](PRIVACY_POLICY.md)

## Manifest scopes

| Scope | Use |
| --- | --- |
| `read:jira-work` | Read visible issues, restrictions, create-screen metadata, remote links, site information and project permissions. A delayed delivery may use this scope to recheck issues as the original recorder. The account ID comes from trusted Forge invocation context. |
| `write:jira-work` | Create the requested demo issues, dependency links and page links. Jira enforces the invoking user's project permissions. |
| `read:space:confluence`, `read:page:confluence` | List spaces, reconcile scenario page titles and read linked storage XHTML. |
| `write:page:confluence` | Create the two requested demo pages in the selected writable space. |
| `read:graph:user:atlassian`, `read:graph:issue:jira`, `read:graph:page:confluence` | Read the assigned-work and one-hop page traversals under caller access. |
| `storage:app` | Store private baselines, project link mappings, checkpointed seed state, connection registrations and expiring publication records. |
| `write:object:jira`, `read:object:jira`, `delete:object:jira` | Connector platform scope set for ingestion, status inspection and lifecycle management. Atlassian performs connection-wide deletion. |

## Marketplace and security review

The Judge build omits paid licensing. The separately registered Market build enables licensing and enforces the active entitlement. Server-side guards use trusted Forge context. An app ID newly assigned to an unlicensed Judge registration can run without editing a runtime allowlist. Both distributions use the same release calculations and schema.

The repository pins the SDK and lockfile. A targeted override selects the patched ProseMirror view dependency used by Atlaskit. Review the current `npm audit` and `npm audit --omit=dev` results when preparing a release. Tests cover the three manifests, permission loss, redaction, partial receipts, retries, cleanup and caller isolation. Deployment status, tenant response times, the Marketplace listing, privacy questionnaire and platform badges are properties of the publisher's registered installation or listing. Report suspected security defects privately. [Support and security reporting](SUPPORT.md)
