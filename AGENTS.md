<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Intune Settings Catalog Viewer

Next.js exports the site to GitHub Pages. Keep browsing static. Only explicit community sign-in and submission use the optional Worker.

## Find the right files

- For routes, shared components, types, loaders, generators and MCP tools, start with the relevant section of [appmap.md](appmap.md). Update that section in the same change when adding, moving, renaming or removing any of these. Keep navigation focused on dependencies and omit changing counts, sizes and timings.
- For domain language and decisions, follow [docs/agents/domain.md](docs/agents/domain.md) and use [GLOSSARY.md](GLOSSARY.md).

## Keep site and MCP features aligned

Every new page or kind of data needs read-only MCP coverage in the same branch. Add or extend a tool in `mcp/tools/`, register new modules in `mcp/server.ts` and map each page in `scripts/mcp-coverage-check.ts`. Only pages that write, submit or have no catalog data may use `{ none: '<reason>' }`.

Commit any data the MCP needs. It reads GitHub raw and cannot access build-only assets. Keep shared MCP helpers free of React and browser imports. Reserve server stdout for protocol messages. Keep installation instructions in `mcp/README.md` and `src/components/McpInstallGuide.tsx` aligned.

## Resolve GitHub issues

Follow [the issue workflow](docs/agents/issue-tracker.md). Before committing a fix, check the parent and each sub-issue against their own acceptance criteria. Record the verification evidence and leave unmet criteria open.

Use a separate `Closes #N` line in the commit or PR description for every verified issue, including each resolved child. A bare reference only links the issue. After the change lands on the default branch, verify each state on GitHub. Report any issue still open and why.

## Validate changes

- For presentation-only edits, use a focused component, lint or TypeScript check. Skip the full suite and build.
- For behavior or data changes, run the relevant `check-*` script or build from `package.json`. For PR check selection, see `scripts/check-selection.mjs` and run `npm run check-selection`.
- For page or MCP changes, install dependencies in both packages (`npm ci` and `npm ci --prefix mcp` on a fresh checkout). Run `npm run check-mcp-coverage` offline. The separate `npm run check --prefix mcp` uses live GitHub data.
- Before browser smoke tests, run `npm run build-search-index`, `npm run generate-changelog-settings` and `npm run build` in order. Install Chromium with `npx playwright install chromium` if needed, then run `npm run check-browser`.
