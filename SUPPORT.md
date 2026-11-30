# Release Cut support

For account access or Forge consent, contact the administrator of the Jira site running Release Cut. Report a reproducible defect to the maintainer of the installed distribution. Include the app version, Judge or Market build, surface or client, expected and observed results, and steps using demo issues.

**Report privacy and security issues privately.** Use the support contact on the installed Marketplace listing, open a private security advisory on `https://github.com/kasugan0-haruka/release-cut/security/advisories/new` (or non-sensitive bug report on `https://github.com/kasugan0-haruka/release-cut/issues`), or ask the site administrator for the privately registered Forge app’s owner. Keep customer content, tokens, real issue keys and site identifiers out of public reports. Site administrators can also contact Atlassian privately. [Atlassian support](https://support.atlassian.com/contact/)

The default connector documentation link opens Atlassian’s module reference. Publishers should point `RELEASE_CUT_DOCS_URL` or `app/src/distribution.json` at their publicly accessible connector compliance document when staging a distribution. [Release Cut connector documentation](SECURITY_AND_COMPLIANCE.md)

## Diagnose a rehearsal

| Symptom | What to check |
| --- | --- |
| Empty workspace | Verify the caller can browse the Jira project. The preview is explicitly labeled and has no write controls for baselines. Run the seeder or create a visible Jira issue, then refresh. |
| Target missing from the selector | Large projects show the first 64 visible issues. Enter a known key using **Open another Jira issue by key**, or open Release Cut on the issue itself. |
| A dependency is missing or reversed | Inspect the site's issue link types. Blocks, Depends and the “must be completed before” pair have built-in directions. For a custom type, use **Project dependency link direction** with Browse Projects and Link Issues permission. Refresh after editing a target or its immediate dependencies. Unmapped types produce a coverage reason. |
| Seeder cannot create an issue | Check Browse Projects, Create Issues and Link Issues, an available standard issue type, issue-linking settings and required create-screen fields. Release Cut reads both create metadata lists and names any required fields it cannot satisfy. When labels are unavailable it uses a stable role tag in the summary. Resume after correcting the rejection. |
| Seeder stops after an interruption | Reopen the same project and run **Seed Realistic Demo Scenario** again. A short KVS lease coordinates double-clicks. The checkpoint resumes completed work. If creation was interrupted, check Jira for the issue’s role tag. Use **Retry / Reconcile Interrupted Step** once you have checked the result. The seeder checks project write permissions and searches again before attempting creation. **Pause** lets the current invocation finish. A contended lease pauses the loop automatically. |
| Confluence picker is empty or a page title conflicts | Connect Confluence on the same site, grant space access and refresh. Choose **Jira only** to load the created release target even after a space was previously selected. The workspace also opens the Jira target when a Confluence step fails. Choose a dedicated space with the two scenario titles available. Once page creation has started, resume in that same space. |
| Gate shows GAP | Open the directly linked page or its one-hop neighbor. Use a real Confluence heading such as **Rollback Plan**, followed by a concrete procedure. Publish the page and refresh. A code block or an empty heading leaves the gap open. |
| Gate or drift is indeterminate | Inspect the listed coverage reasons. Verify the caller can view each direct and linked page and that the graph read scopes are enabled. Use the canonical page URL for any unknown same-site Confluence short link. A capped graph traversal retains the references already read. Newly visible blocker endpoints make their baseline comparison indeterminate. |
| Baseline missing on another client | Use the same site, distribution, environment, account and target issue. A baseline belongs to one caller and target within the installation. |
| Root document absent from Search | Check the record receipt, then use **Check live index status**. A queued retry or an accepted write can precede indexing. A pending or failed receipt appears in the rehearsal tab. The queued consumer retries transient transport and service errors. Permanent rejection requires correcting the connection or schema and recording again. A protected or unverifiable target has a generic document and no issue relationship. |
| Marketplace license error | Check the actual installation entitlement and the Market ARI configured at build time. An inactive test license also blocks interactive work. An unlicensed Judge registration should deploy without a licensing section. |
| External tool requests user consent | Open **Release Cut** in Jira once with the same Atlassian account and site used by the MCP client. Grant the requested Forge user consent, return to the client and retry. Confirm the external OAuth grant belongs to that account. |
| External client cannot discover tools | Enable the desired tools for that app on that site, verify the UUID in the per-app MCP URL, then reconnect through OAuth. Test the read-only analysis with a target the user can browse. |

## Removing demo and connector data

A project administrator can remove the seven seeded Jira issues and associated links using Jira, and a space administrator can trash the two demo pages in Confluence. Rerunning a completed scenario preserves judge edits and deletions. Use a fresh project for a new independent scenario.

Disconnect **Release Cut Rehearsals** to purge workspace-visible connector history. Stop external client access by disabling the exposed tools and revoking the client's OAuth grant. Uninstall Release Cut to retire installation storage under Atlassian's hosted-storage lifecycle. [Privacy and retention](PRIVACY_POLICY.md) · [Connector controls](SECURITY_AND_COMPLIANCE.md)
