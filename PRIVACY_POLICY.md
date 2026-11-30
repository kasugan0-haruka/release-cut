# Release Cut privacy policy

Effective November 30, 2026. This policy covers the Release Cut Forge application, its rehearsal connector and its three Rovo/MCP tools. The organization administering the installation decides which sites, products, tools and connector settings its users can access. The Release Cut maintainers provide the application. Atlassian hosts the runtime, storage, product APIs and Teamwork Graph.

## What Release Cut processes

| Purpose | Data read or created | Where it goes |
| --- | --- | --- |
| Determine release readiness | Visible Jira issue keys, numeric IDs, summaries, project, status category, company-managed security and team-managed issue restrictions, dependency directions and link IDs | Caller-scoped analysis in Jira, Rovo, or the authorized MCP client |
| Find assigned work | The caller's Atlassian account ID and a curated Teamwork Graph traversal of assigned Jira issues | Assignment indicators for issues already present in the caller's project selection |
| Check operational gates | Same-site Confluence page IDs from Jira remote links, one-hop page references, page titles, versions and storage-format bodies | The app parses text during the request. The result contains gate states and citations. |
| Remember a rehearsal | A digest derived from the caller's account ID and target issue ID identifies a baseline. The value includes up to 50 observed numeric Jira IDs for search reconciliation, visible keys, unmet links, affected issues, assumptions, gate states, source page IDs and versions, timestamp and content fingerprint. | Installation-scoped Forge key-value storage |
| Seed a demo | Synthetic issue summaries and either editable Jira labels or stable summary tags, native project issues, Blocks links, two optional Confluence pages and deterministic Jira page links | The chosen Jira project and Confluence space. A Forge checkpoint holds the step, role-to-issue keys, pending create intent, space and page IDs. |
| Publish a rehearsal | An active connection ID, the target display label, selected and newly ready issue labels, gate outcomes, a timestamp and an association to a verified unrestricted target | Four workspace-visible Teamwork Graph documents and the eligible relationship. A private Forge KVS delivery record holds the recorder account ID, referenced keys, site origin and gate states until the attempt finishes. The queue carries an opaque storage key. |

The app reads Jira and Confluence as the invoking user. App storage is scoped to the installation. Raw Confluence bodies and personal profiles are excluded from baseline values. The app has no advertising, third-party analytics, external database, credential form or publisher-operated runtime endpoint. Atlassian manages authentication, operational platform logging and access to its cloud infrastructure.

## Who can see the results

Interactive results follow the caller's current Jira and Confluence access. Each account has its own baseline for a target. When access shrinks, drift reports uncertainty and suppresses historical issue identifiers that the caller can no longer see.

**A recorded connector publication is visible to the Atlassian workspace.** Enabling the connector authorizes that audience. Each delivery reads the referenced issues again as the recorder. Company-managed security, a nonempty team-managed restriction or an unverifiable restriction status triggers redaction. A protected target receives a generic title, site-root URL and no Jira association. Named protected issues receive generic labels, including keys mentioned in a target summary. Verified unrestricted targets retain their Jira key and summary, including in projects with limited Browse Projects permissions. The publication contains gate outcomes, without page text or titles. Administrators should enable publication only where those fields are appropriate for the entire workspace. [Connector visibility and controls](SECURITY_AND_COMPLIANCE.md)

An administrator separately chooses which external MCP tools to expose. When a user authorizes Cursor, Claude Code, Codex or another client, Atlassian delivers the requested tool output to that client. The client's own privacy terms, retention settings and organization policies govern its subsequent use. [Atlassian tool exposure](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/)

## Retention, correction and deletion

- Recording again replaces the caller's current baseline for that target. Repeating identical content reuses its fingerprint and recording time. The app keeps the current baseline and scenario checkpoint in Forge storage for the installation's lifetime.
- Pending delivery records have a seven-day expiry. A completed delivery replaces its inputs with a receipt carrying the same expiry. Project dependency direction settings persist until a user with Link Issues permission resets them.
- Jira issues, links and Confluence pages are ordinary customer-owned product records. Authorized users can edit or delete them using native product controls. Re-running a completed seeder preserves their edits. Product retention and trash settings govern their disposal.
- Published rehearsals are historical snapshots. Edits, deletions and later security changes in Jira or Confluence can leave old publications visible. **Disconnect the connector to remove all its published records.** A new connection begins with subsequent record operations. Disconnecting preserves native demo records and the private Forge baseline.
- On app uninstallation, Atlassian applies its Forge-hosted storage retention and disposal process. A reinstall creates a new installation. Recovery requires the applicable Atlassian process and customer consent during the recovery window. [Forge-hosted storage lifecycle](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/)

## Requests and changes

Contact the site administrator for access, correction, restriction or deletion requests. The administrator can verify identity and installation ownership, correct native records, disable external tools, remove connected publications or uninstall the app. For a request concerning a specific stored rehearsal or a suspected disclosure, use the private route in the support document and identify the installation and target privately. The maintainer will coordinate with the authorized administrator and Atlassian where platform action is required. Legal rights and response obligations depend on the applicable jurisdiction. [Private support routes](SUPPORT.md)

Material changes to this policy are published in this repository with an updated effective date. A publisher can point the distribution’s connector link at its published compliance document. The source manifest uses Atlassian’s connector reference.
