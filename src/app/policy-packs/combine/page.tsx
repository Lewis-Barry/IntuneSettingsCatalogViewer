import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Metadata } from 'next';
import PolicyPackCombiner from '@/components/PolicyPackCombiner';
import { loadSettings } from '@/lib/data';
import { loadCommunityPacks } from '@/lib/community-data';
import { communityDirectory } from '@/lib/community-constants';
import type { SettingDisplayInfo } from '@/lib/policy-pack-combine';

export const metadata: Metadata = {
  title: 'Combine Policy Packs — Intune Settings Catalog Viewer',
  description: 'Combine Microsoft Intune policy packs and resolve repeated settings before deployment.',
};

export const dynamic = 'force-static';

type PackIndexEntry = {
  baseline: string;
  version: string;
  directory: string;
  included: number;
  exceptions: number;
};

type PackException = { id: string; reason: string; parentId?: string };
type PackEntry = Omit<PackIndexEntry, 'exceptions'> & { exceptions: PackException[] };
type PackReport = { exceptions: PackException[]; policies: string[] };
type PackSource = 'microsoft' | 'community';
type PackGroup = { source: PackSource; versions: PackEntry[] };

function collectSettingIds(value: unknown, ids: Set<string>) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const child of value) collectSettingIds(child, ids);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'settingDefinitionId' && typeof child === 'string') ids.add(child);
    else collectSettingIds(child, ids);
  }
}

export default function CombinePolicyPacksPage() {
  const root = path.join(process.cwd(), 'baseline-packs');
  const index = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8')) as {
    status: string;
    baselines: PackIndexEntry[];
  };
  if (index.status !== 'ready') throw new Error('Policy packs are not ready.');

  const groups = new Map<string, PackGroup>();
  const settingIds = new Set<string>();
  for (const entry of index.baselines) {
    const report = JSON.parse(fs.readFileSync(path.join(root, 'reports', `${entry.directory}.json`), 'utf8')) as PackReport;
    for (const file of report.policies) {
      const policy = JSON.parse(fs.readFileSync(path.join(root, entry.directory, file), 'utf8')) as {
        settings: Array<{ settingInstance: unknown }>;
      };
      for (const setting of policy.settings) collectSettingIds(setting.settingInstance, settingIds);
    }
    groups.set(entry.baseline, {
      source: 'microsoft',
      versions: [
        ...(groups.get(entry.baseline)?.versions ?? []),
        { ...entry, exceptions: report.exceptions },
      ],
    });
  }
  for (const pack of loadCommunityPacks()) {
    const baseline = `${pack.versions[0].manifest.title} (community)`;
    groups.set(baseline, {
      source: 'community',
      versions: pack.versions.map(({ manifest, policies }) => {
        for (const policy of policies) for (const setting of policy.settings) collectSettingIds(setting.settingInstance, settingIds);
        return {
          baseline,
          version: manifest.version,
          directory: communityDirectory(pack.id, manifest.version),
          included: manifest.policies.reduce((sum, policy) => sum + policy.settingCount, 0),
          exceptions: [],
        };
      }),
    });
  }
  const settingDefinitions: Record<string, SettingDisplayInfo> = Object.fromEntries(
    loadSettings()
      .filter((setting) => settingIds.has(setting.id))
      .map((setting) => [
        setting.id,
        {
          displayName: setting.displayName,
          options: Object.fromEntries((setting.options ?? []).map((option) => [option.itemId, option.displayName])),
        },
      ])
  );

  return (
    <PolicyPackCombiner
      packs={[...groups].map(([baseline, group]) => ({ baseline, ...group }))}
      settingDefinitions={settingDefinitions}
    />
  );
}
