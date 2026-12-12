// Stdio MCP server. stdout is the protocol channel — never console.log here or in tools.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as settings from './tools/settings.ts';
import * as changelog from './tools/changelog.ts';
import * as baselines from './tools/baselines.ts';
import * as oib from './tools/oib.ts';
import * as extras from './tools/extras.ts';
import * as packs from './tools/packs.ts';
import * as createPolicy from './tools/create-policy.ts';
import * as policyGroups from './tools/policy-groups.ts';
import * as windowsUpdates from './tools/windows-updates.ts';
import pkg from './package.json' with { type: 'json' };

const INSTRUCTIONS = [
  'This server is the source for Intune catalog data: setting ids, options, defaults, CSP paths, platforms, baselines, packs and policy JSON.',
  'For what a setting does, prerequisites, licensing or known issues, use Microsoft Learn MCP tools (microsoft_docs_search, microsoft_docs_fetch) if they are available; otherwise read the Learn links that get_setting returns.',
  'Never take setting ids or option values from documentation; confirm them with search_settings or get_setting.',
].join(' ');

const server = new McpServer(
  { name: 'intune-settings-catalog-viewer', title: 'Intune Settings Catalog Viewer', version: pkg.version },
  { instructions: INSTRUCTIONS },
);
for (const m of [settings, changelog, baselines, oib, extras, packs, createPolicy, policyGroups, windowsUpdates]) m.register(server);
await server.connect(new StdioServerTransport());
