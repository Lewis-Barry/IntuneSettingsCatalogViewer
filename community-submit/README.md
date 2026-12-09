# Community pack submission Worker

This Worker handles GitHub sign-in and opens pull requests for community policy packs. GitHub is used for identity only; the user access token is discarded after reading the public profile. Repository writes use a GitHub App installation token scoped to this repository.

The OAuth flow uses signed, short-lived state, PKCE with a temporary HttpOnly/SameSite cookie, and a four-hour HMAC-signed session token. `/me` and `/submit` accept requests only from the configured site origin.

## GitHub App

Create a GitHub App for this repository with:

- **Repository permissions:** Contents: Read and write; Pull requests: Read and write; Metadata: Read-only.
- **Account permissions:** none.
- **Callback URL:** `https://<worker-host>/auth/callback`.
- **Setup URL:** none.
- **Visibility:** public ("Any account"). GitHub won't let other people sign in to a private App: after login they get a 404 on `github.com/login/oauth/authorize`. Making it public grants no repository access, because pull requests are opened through your own installation.

Install it on `Lewis-Barry/IntuneSettingsCatalogViewer`. Record its App ID, Client ID, Client secret, installation ID and private key. The App must be installed on the repository where submitted packs will be reviewed.

## Configure and deploy

From the repository root, install the repository dependencies first so the shared schema in `src/lib/` is available. Then install the Worker tools and update its vars in `wrangler.toml` for the deployed site and Worker hostname. Set secrets with Wrangler; do not commit them. Deploy once to create the Worker, then configure its secrets:

```sh
npm ci
cd community-submit
npm install
npm run deploy
npx wrangler secret put GITHUB_APP_ID
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put GITHUB_INSTALLATION_ID
npx wrangler secret put GITHUB_PRIVATE_KEY
npx wrangler secret put SESSION_SECRET
npm run typecheck
npm run check
```

`SESSION_SECRET` must be a random value of at least 32 characters. `GITHUB_PRIVATE_KEY` accepts the PEM private key downloaded from the GitHub App. Set the GitHub repository Actions variable `NEXT_PUBLIC_COMMUNITY_API` to the deployed Worker origin; both Pages build workflows pass it into Next.js. The `SITE_ORIGIN`, `PUBLIC_WORKER_URL`, repository and default branch are non-secret variables in `wrangler.toml`. `PUBLIC_WORKER_URL` ships with an `<account-subdomain>` placeholder: replace it with the Worker's real address, which must match the GitHub App callback URL. `BLOCKED_USER_IDS` is an optional comma-separated list of GitHub user ids that may not submit.

`CODEOWNERS` requests maintainer review for `community-packs/`. To require approval before merge, enable **Require review from Code Owners** in the repository's branch protection rule or ruleset.

The editor requires contributors to affirm the repository's fixed `GPL-3.0-only` license; the Worker writes that license into each manifest. The Worker checks the submission schema only. Settings are checked against the catalog by the editor before submitting and not again automatically: pull requests that touch only `community-packs/` run no workflows, so the maintainer checks them by hand. To check a submission against the catalog, check out its branch and run `npm run check-community-packs`. (Loading the catalog in the Worker needed up to 64 extra requests and 25 MB of JSON per submission, more than the Workers free plan allows.)

The pull request description lists the pack's settings by name, read from the editor catalog the site publishes (`/community-editor/defs-<n>.json`, at most 8 of its 64 buckets per submission, so very large packs show some setting ids). An edit or new version shows only what changed, as a coloured `diff` block, against the site's copy of the source version (`/community-packs/<id>/<version>.json`); when that copy is older than GitHub's, every setting is listed instead. The list is cut short with a note to fit GitHub's 65,536-character limit on a description. None of this blocks a submission: if the site cannot be read, the pull request shows setting ids or the full list. Formatting lives in `src/lib/community-review.ts`.

Each submission lives on a branch named `community-<user id>-<pack id>--<version>`. Submitting the same pack and version again force-updates that branch and its open pull request, which is how a contributor responds to review feedback. Each user may have at most three open community-pack PRs, counted from those branch names. Enable **Automatically delete head branches** in the repository settings so merged branches do not pile up. The Worker creates one commit from the configured default branch, updates only the target pack version, and removes policy JSON files omitted from an edit. An edit is refused if the published version changed after the contributor started. Review and merge remain a maintainer decision.
