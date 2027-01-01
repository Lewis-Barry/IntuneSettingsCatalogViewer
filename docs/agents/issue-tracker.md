# GitHub Issues

Use `gh` in this clone for issues and specs. Before the first issue creation
each session, run `gh repo view --json nameWithOwner`. If the target differs
from `Lewis-Barry/IntuneSettingsCatalogViewer`, confirm it with the user.

- Publish with `gh issue create --title "..." --body-file -`.
- Fetch with `gh issue view <n> --json number,title,body,labels,comments`.
- List with `gh issue list --state open` and filter with `--label`.
- Apply or remove labels with `gh issue edit <n> --add-label` or `--remove-label`.
- Explain the resolution with `gh issue comment <n> --body "..."` before closing
  with `gh issue close <n>`.

Use `--parent` and `--blocked-by` on creation. For existing issues use
`gh issue edit <parent> --add-sub-issue <child>` and
`gh issue edit <child> --add-blocked-by <blocker>`. If unavailable, put
`Part of #<parent>` and `Blocked by: #<n>` at the top of the child body.
Work can start when all blockers are closed.

**PRs as a request surface: no.**

## Wayfinder

Use one `wayfinder:map` issue with notes, decisions and open questions.
Label children `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling`
or `wayfinder:task`. Use a task list if sub-issues are unavailable.
Claim the first open, unassigned child in map order with no open blockers
using `gh issue edit <n> --add-assignee @me`. After resolving it, add a
summary and link under `## Decisions so far` on the map.
