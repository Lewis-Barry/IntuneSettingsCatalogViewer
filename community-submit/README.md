# Community pack submission Worker

The Worker signs contributors in with GitHub and opens a pull request for each community policy pack. It reads the contributor's public profile, then discards their access token. All repository writes use a GitHub App installation token scoped to this repository.

Sign-in uses signed, short-lived OAuth state and PKCE, with the verifier in a temporary HttpOnly, SameSite cookie. Sessions are HMAC-signed tokens that last four hours. `/me` and `/submit` accept requests from the configured site origin only.

## GitHub App

Create a GitHub App with these settings:

- **Repository permissions:** Contents: Read and write; Pull requests: Read and write; Metadata: Read-only.
- **Account permissions:** none.
- **Callback URL:** `https://<worker-host>/auth/callback`.
- **Setup URL:** none.
- **Visibility:** public ("Any account"). With a private App, everyone except the owner gets a 404 on `github.com/login/oauth/authorize` after login. A public App gives contributors no repository access, because pull requests go through your own installation.

Install it on `Lewis-Barry/IntuneSettingsCatalogViewer`, the repository where packs are reviewed. Record the App ID, Client ID, client secret, installation ID and private key.

## Configure and deploy

Run `npm ci` in the repository root first: the Worker imports the shared schema from `src/lib/`. Set the variables in `wrangler.toml` before deploying. The first deploy creates the Worker, and the secrets go in after it. Keep secrets in Wrangler and out of the repository.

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

### Variables in `wrangler.toml`

- `SITE_ORIGIN`: the site's origin.
- `PUBLIC_WORKER_URL`: replace the `<account-subdomain>` placeholder with the Worker's real address. It must match the App's callback URL.
- The repository and its default branch.
- `BLOCKED_USER_IDS`: optional, comma-separated GitHub user ids that may not submit.

### Secrets

- `SESSION_SECRET`: a random value of at least 32 characters.
- `GITHUB_PRIVATE_KEY`: the PEM key downloaded from the App.

### Site

Set the repository Actions variable `NEXT_PUBLIC_COMMUNITY_API` to the Worker's origin. All Pages build workflows pass it into Next.js.

## Repository settings

- `CODEOWNERS` requests maintainer review for `community-packs/`. To require approval before merge, turn on **Require review from Code Owners** in the branch protection rule or ruleset.
- Turn on **Automatically delete head branches** so merged submission branches are removed.

## Reviewing submissions

The Worker checks the submission schema only. The editor checks settings against the catalog before submitting. Pull requests that touch only `community-packs/` run no workflows, so check each one by hand: check out its branch and run `npm run check-community-packs`. The Worker skips the catalog check because loading the catalog took up to 64 requests and 25 MB of JSON per submission, over the Workers free plan limits.

Contributors accept the repository's `GPL-3.0-only` license in the editor, and the Worker writes that license into each manifest. Merging stays the maintainer's decision.

### Pull request description

The description lists the pack's settings by name, read from the editor catalog the site publishes (`/community-editor/defs-<n>.json`). The Worker reads at most 8 of its 64 buckets per submission, so very large packs show some setting ids.

Edits and new versions show only the changes, as a coloured `diff` block against the site's copy of the source version (`/community-packs/<id>/<version>.json`). If that copy is older than GitHub's, every setting is listed. Long lists end with a note where they were cut to fit GitHub's 65,536-character limit.

If the site can't be read, the description falls back to setting ids or the full list, and the submission still goes through. Formatting code lives in `src/lib/community-review.ts`.

## Branches and edits

Each submission gets a branch named `community-<user id>-<pack id>--<version>`. Submitting the same pack and version again (ignoring letter case) force-updates that branch and its open pull request, which is how contributors answer review feedback. Each user can have at most three open community-pack pull requests, counted from branch names; a per-user `SubmitLock` Durable Object serialises concurrent `/submit` calls so the limit cannot be raced.

A submission is one commit based on the configured default branch. It changes only the target pack version and deletes policy JSON files the edit dropped. An edit is refused if the published version changed after the contributor started editing.
