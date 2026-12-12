'use client';

import { useState } from 'react';

const REPO = 'Lewis-Barry/IntuneSettingsCatalogViewer';

export default function CommunityPackDiscussion({ id, title, version }: { id: string; title: string; version: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function discuss() {
    setLoading(true);
    setError('');
    const issueTitle = `Community pack: ${id}`;
    const query = new URLSearchParams({
      q: `repo:${REPO} is:issue in:title "${issueTitle}"`,
      per_page: '100',
    });

    try {
      const response = await fetch(`https://api.github.com/search/issues?${query}`);
      if (!response.ok) throw new Error('GitHub issue search failed');
      const result: { incomplete_results: boolean; total_count: number; items: { title: string; number: number; state: string }[] } = await response.json();
      if (result.incomplete_results !== false || !Number.isSafeInteger(result.total_count) || !Array.isArray(result.items) || result.total_count > result.items.length) {
        throw new Error('GitHub issue search was incomplete');
      }
      const matches = result.items.filter((issue) => issue.title === issueTitle && Number.isSafeInteger(issue.number) && issue.number > 0);
      const issue = matches.find((item) => item.state === 'open') ?? matches[0];
      if (issue) {
        window.location.assign(`https://github.com/${REPO}/issues/${issue.number}`);
      } else {
        const body = [
          `Discussion for **${title}** (\`${id}\`).`,
          '',
          `Pack version: ${version}`,
          `Pack page: https://intunesettings.app/policy-packs/community/${id}/${version}/`,
          '',
          '## What would you like to discuss?',
          '',
          '<!-- Share a question, suggestion, or problem. Include affected policies or settings and steps to reproduce where relevant. -->',
          '',
          '## Additional context',
          '',
          '<!-- Do not include tenant IDs, credentials, personal information, or other sensitive data. -->',
        ].join('\n');
        const params = new URLSearchParams({ title: issueTitle, body });
        window.location.assign(`https://github.com/${REPO}/issues/new?${params}`);
      }
    } catch {
      setError('Could not check GitHub for an existing discussion. Please try again.');
      setLoading(false);
    }
  }

  return (
    <span>
      <button type="button" onClick={discuss} disabled={loading} className="inline-flex min-h-10 items-center rounded-md border border-fluent-border px-4 py-2 text-sm font-semibold text-fluent-text hover:bg-fluent-bg-alt disabled:opacity-50">
        {loading ? 'Checking GitHub…' : 'Discuss this'}
      </button>
      {error && <span role="alert" className="ml-2 text-sm text-red-600 dark:text-red-400">{error}</span>}
    </span>
  );
}
