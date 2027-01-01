# Intune Settings Catalog Viewer — MCP server

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant (Claude Code,
Claude Desktop, VS Code, Codex, Cursor, …) answer questions about the data behind
[intunesettings.app](https://intunesettings.app) — without opening the site or Microsoft Learn:

- *"Which settings were released last week?"*
- *"How does the catalog default for 'Prevent enabling lock screen camera' compare with the Windows baseline default and the OIB configured value?"*
- *"What changed between Windows security baseline 24H2 and 25H2?"*
- *"Is this setting Enterprise-only? Does it work on AVD multi-session?"*
- *"Which settings overlap between the Windows 25H2 and Windows 365 baseline packs, and which conflicts need a choice?"*
- *"Create an Intune Management policy JSON to enable Config Refresh every 60 minutes."*

It reads the data files straight from this repo on GitHub (settings, changelog, baselines and baseline packs refresh daily at 06:00 UTC; OIB, compliance data and community packs when the site updates them; the community pack list comes from one GitHub API call) and
keeps them in memory for the session. No credentials, no tenant access, nothing written to disk.

## Install

Requires **Node.js 22+**. Step-by-step instructions with copy buttons are on
[intunesettings.app/mcp](https://intunesettings.app/mcp/).

**Claude Code**
```bash
claude mcp add intune-settings-catalog-viewer -- npx -y intune-settings-catalog-viewer-mcp
```

**Claude Desktop** — Settings → Developer → Edit Config, add to `claude_desktop_config.json`, then fully quit and reopen Claude Desktop:
```json
{
  "mcpServers": {
    "intune-settings-catalog-viewer": {
      "command": "npx",
      "args": ["-y", "intune-settings-catalog-viewer-mcp"]
    }
  }
}
```

**VS Code** — add to `.vscode/mcp.json` (or run *MCP: Add Server*):
```json
{
  "servers": {
    "intune-settings-catalog-viewer": {
      "command": "npx",
      "args": ["-y", "intune-settings-catalog-viewer-mcp"]
    }
  }
}
```

**Codex**
```bash
codex mcp add intune-settings-catalog-viewer -- npx -y intune-settings-catalog-viewer-mcp
```

**Cursor / other clients** — use the Claude Desktop JSON above (`mcpServers` block).

### Optional: Microsoft Learn MCP

This server covers catalog data (ids, options, defaults, baselines, packs). For what a setting does, its prerequisites
and known issues, add Microsoft's free [Learn MCP server](https://github.com/MicrosoftDocs/mcp) (remote HTTP, no sign-in)
at `https://learn.microsoft.com/api/mcp`. This server's instructions tell the assistant to use the Learn tools when they're
installed, and to follow the Learn links from `get_setting` when they aren't. Setting ids and values always come from this server.

- **Claude Code:** `claude mcp add --transport http microsoft-learn https://learn.microsoft.com/api/mcp`
- **Codex:** `codex mcp add microsoft-learn --url https://learn.microsoft.com/api/mcp`
- **VS Code:** add `"microsoft-learn": { "type": "http", "url": "https://learn.microsoft.com/api/mcp" }` under `servers`
- **Claude Desktop:** Settings → Connectors → Add custom connector, with the URL above

The first settings question in a session downloads ~5 MB (gzip) from GitHub and takes a few
seconds; after that answers are instant.

## Tools

| Tool | Answers |
|------|---------|
| `search_settings` | Find settings by keyword (name, keywords, CSP path, description) |
| `get_setting` | Everything about one setting: default, options, CSP path, SKUs, OS versions, parent/children, and Microsoft security baseline defaults and OIB configured values |
| `list_categories` | Browse the category tree |
| `list_changes` | What was added / removed / changed between two dates |
| `changelog_summary` | AI summary for a changelog day or month |
| `list_baselines` | Microsoft security baseline families and versions |
| `get_baseline` | Baseline defaults for one Microsoft security baseline version |
| `compare_baseline_versions` | Diff two versions of a baseline |
| `oib_lookup` | OpenIntuneBaseline policies, or diff two OIB releases |
| `compliance_settings` | Classic compliance settings and allowed values |
| `windows_sku_availability` | Windows editions per setting; Enterprise-only / AVD multi-session |
| `windows_update_settings` | Search WUfB, Autopatch, and Hotpatch reference schemas |
| `create_wufb_policy` | Generate a native Windows Update for Business configuration policy body |
| `list_policy_packs` | Baseline packs and community packs, with versions and pack ids |
| `get_policy_pack` | One pack: policies, exceptions, download link, settings and configured values |
| `combine_policy_packs` | Setting conflicts and overlaps with matching values across packs |
| `suggest_policy_groups` | Baseline topic and compatibility hints for planning related policies from many resolved settings |
| `create_settings_policy` | Generate an unassigned Settings Catalog or Endpoint Security policy JSON |

The assistant searches the catalog, checks related settings and descriptions, and can consult linked Microsoft documentation where its client supports it. Nearby settings are leads, not confirmed dependencies; the assistant should suggest what the requested outcome needs and ask about missing choices. When a child requires a parent choice, the MCP includes it if exactly one option supports the requested children, and reports the choice; if several options work, the assistant must ask which to use. Deprecated settings and options are hidden from search and rejected by policy generation. Endpoint Security templates are preferred on every platform when they safely support the value (pass `policyType: "settingsCatalog"` to opt out); different templates and incompatible policy types require separate JSON policies. If a matching template cannot be converted safely, the tool reports an error instead of silently falling back. Use `create_wufb_policy` for a native WUfB profile in the Intune Windows Update section; it generates an unassigned `windowsUpdateForBusinessConfiguration` body and does not assign or deploy it. The client can save returned JSON if it supports file creation; the MCP itself never writes files or creates a ZIP. Settings Catalog generation supports single-value choice, text and integer settings, including nested groups; collections, secrets and tenant references are not supported. Review and pilot policies before deployment.

## Configuration

| Env var | Default | Use |
|---------|---------|-----|
| `INTUNE_MCP_REPO` | `Lewis-Barry/IntuneSettingsCatalogViewer` | Read data from a fork |
| `INTUNE_MCP_REF` | `main` | Branch, tag or commit |
| `GITHUB_TOKEN` | — | Optional. Sent only to api.github.com, for the community pack listing (60 requests/h without it, cached 6 h) |

## Development

```bash
cd mcp
npm install
npm run check   # self-check against real data (needs network)
npm start       # run the server from source on stdio
npm run build   # bundle to dist/server.js (what the npm package ships)
```

To use your working copy in a client, point it at the source instead of the npm package, e.g.
`claude mcp add intune-settings-catalog-viewer -- npx tsx /path/to/IntuneSettingsCatalogViewer/mcp/server.ts`.

To test exactly what npm would ship, pack the bundle and run the tarball. The `-s local` scope
overrides your normal install for this project only; remove it to go back:

```bash
npm run build && npm pack --pack-destination ~/.cache/intune-mcp
claude mcp add -s local intune-settings-catalog-viewer -- \
  npx -y --package="$HOME/.cache/intune-mcp/intune-settings-catalog-viewer-mcp-<version>.tgz" intune-settings-catalog-viewer-mcp
# restart the client, test, then: claude mcp remove intune-settings-catalog-viewer -s local
```

`npx -y <file>.tgz` does not work: npx runs a file argument as a command. Use `--package=`.

From the repo root, install both packages with `npm ci && npm ci --prefix mcp`.
Run `npm run check-mcp-coverage` to compare the page mappings in `scripts/mcp-coverage-check.ts`
with the tools the local server exposes over stdio. This check works offline.

The package bundles `../src/lib` (types and diff logic shared with the site) into
`dist/server.js`, which is why it is built with esbuild before publishing.

## Releases

Automatic. `.github/workflows/publish-mcp.yml` runs when `mcp/` or `src/lib/` changes on
`main`: it rebuilds the currently published version, compares the bundles byte for byte, and
only on a real code change publishes the next patch version. npm is the source of truth for
the version number. Data updates never need a release. Publishing uses npm trusted
publishing (the npm package trusts this workflow), so no token or secret is involved.

Tool code lives in `tools/*.ts`; each module exports `register(server)` and `selfCheck()`.
Types and diff logic are imported read-only from `../src/lib`. Never write to stdout in
server code — it is the MCP channel.
