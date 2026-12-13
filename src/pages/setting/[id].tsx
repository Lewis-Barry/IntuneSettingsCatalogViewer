import type { GetStaticPaths, GetStaticProps } from 'next';
import Head from 'next/head';
import { loadSettings, getSettingBySlug, getChildSettings, getCategoryById, getLastUpdated } from '@/lib/data';
import SettingDetail from '@/components/SettingDetail';
import { getPlatformLabel } from '@/lib/types';
import type { SettingDefinition } from '@/lib/types';
import { getAsrRuleInfo, ASR_DOCS_URL } from '@/lib/asr-rules';
import { PLATFORM_ICONS } from '@/components/PlatformIcons';
import { settingSlug } from '@/lib/slug';
import { displayDefinition } from '@/lib/setting-display';
import Link from 'next/link';

interface SettingPageProps {
  setting: SettingDefinition;
  category: { displayName: string } | null;
  childSettings: Array<Pick<SettingDefinition, 'id' | 'displayName' | 'name'> & { description: string | null }>;
  breadcrumbs: Array<{ name: string; id: string }>;
  lastUpdated: string | null;
}

export const getStaticPaths: GetStaticPaths = () => ({
  paths: loadSettings().map((setting) => ({ params: { id: settingSlug(setting.id) } })),
  fallback: false,
});

export const getStaticProps = (({ params }) => {
  if (typeof params?.id !== 'string') return { notFound: true };
  const setting = getSettingBySlug(params.id);
  if (!setting) return { notFound: true };
  const category = setting.categoryId ? getCategoryById(setting.categoryId) : undefined;
  const childSettings = getChildSettings(setting.id).map(({ id, displayName, name, description }) => ({
    id, displayName, name, description: description ?? null,
  }));

  const breadcrumbs: Array<{ name: string; id: string }> = [];
  if (category) {
    let current: typeof category | undefined = category;
    const visited = new Set<string>();

    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      breadcrumbs.unshift({ name: current.displayName, id: current.id });
      if (current.parentCategoryId && current.parentCategoryId !== current.id) {
        const parent = getCategoryById(current.parentCategoryId);
        if (parent) {
          current = parent;
        } else break;
      } else break;
    }
  }

  return {
    props: {
      setting: displayDefinition(setting),
      category: category ? { displayName: category.displayName } : null,
      childSettings,
      breadcrumbs,
      lastUpdated: getLastUpdated(),
    },
  };
}) satisfies GetStaticProps<SettingPageProps>;

export default function SettingPage({ setting, category, childSettings, breadcrumbs }: SettingPageProps) {
  const platform = setting.applicability?.platform;
  const platformLabel = getPlatformLabel(platform);
  const PlatformIcon = platform ? PLATFORM_ICONS[platform] : undefined;
  const title = setting.displayName || setting.name;

  return (
    <>
    <Head>
      <title>{`${title} — Intune Settings Catalog`}</title>
      <meta name="description" content={setting.description || `Intune setting: ${title}`} />
    </Head>
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6">
      {/* Breadcrumbs */}
      <nav className="flex items-center gap-1 text-fluent-sm text-fluent-text-secondary mb-4 flex-wrap">
        <Link href="/" prefetch={false} className="hover:text-fluent-blue hover:underline">
          Home
        </Link>
        {breadcrumbs.map((bc) => (
          <span key={bc.id} className="flex items-center gap-1">
            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
            <span>{bc.name}</span>
          </span>
        ))}
        <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
        <span className="text-fluent-text font-medium">{setting.displayName || setting.name}</span>
      </nav>

      {/* Setting title */}
      <div className="mb-6">
        <div className="flex items-center gap-3 mb-1 flex-wrap">
          <h1 className="text-fluent-2xl font-semibold text-fluent-text">
            {setting.displayName || setting.name}
          </h1>
          {platform && platform !== 'none' && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-fluent-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-600">
              {PlatformIcon && <PlatformIcon className="w-3.5 h-3.5" />}
              {platformLabel}
            </span>
          )}
        </div>
        {category && (
          <p className="text-fluent-base text-fluent-text-secondary mt-1">
            Category: {category.displayName}
          </p>
        )}
        {/* ASR Rule info on full page */}
        {(() => {
          const asrInfo = getAsrRuleInfo(setting.id);
          return asrInfo ? (
            <div className="mt-2 space-y-1">
              <div className="flex items-center gap-2 text-fluent-sm text-fluent-text-secondary">
                <span className="font-medium">ASR Rule GUID:</span>
                <code className="font-mono select-all">{asrInfo.guid}</code>
              </div>
              {asrInfo.note && (
                <p className="text-fluent-xs text-fluent-text-tertiary italic">
                  {asrInfo.note}
                </p>
              )}
              <a
                href={ASR_DOCS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-fluent-sm text-fluent-blue hover:underline"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                </svg>
                ASR rules reference
              </a>
            </div>
          ) : null;
        })()}
      </div>

      {/* Setting detail card */}
      <div className="fluent-card">
        <SettingDetail setting={setting} />
      </div>

      {/* Child settings */}
      {childSettings.length > 0 && (
        <div className="mt-6">
          <h2 className="text-fluent-lg font-semibold text-fluent-text mb-3">
            Child Settings ({childSettings.length})
          </h2>
          <div className="space-y-3">
            {childSettings.map((child) => (
              <div key={child.id} className="fluent-card">
                <div className="px-4 py-3">
                  <Link
                    href={`/setting/${encodeURIComponent(settingSlug(child.id))}/`}
                    className="text-fluent-base font-medium text-fluent-blue hover:underline"
                    prefetch={false}
                  >
                    {child.displayName || child.name}
                  </Link>
                  {child.description && (
                    <p className="text-fluent-sm text-fluent-text-secondary mt-1 line-clamp-2">
                      {child.description}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}


    </div>
    </>
  );
}
