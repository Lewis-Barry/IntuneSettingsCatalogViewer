import Link from 'next/link';

const tabs = [
  { id: 'microsoft', label: 'Baseline packs', href: '/policy-packs/' },
  { id: 'community', label: 'Community packs', href: '/policy-packs/community/' },
] as const;

export default function PolicyPackTabs({ active }: { active: (typeof tabs)[number]['id'] }) {
  return (
    <nav aria-label="Policy pack source" className="mt-6 flex flex-wrap gap-1 border-b border-fluent-border">
      {tabs.map((tab) => (
        <Link
          key={tab.id}
          href={tab.href}
          prefetch={false}
          aria-current={tab.id === active ? 'page' : undefined}
          className={`-mb-px inline-flex min-h-10 items-center border-b-2 px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fluent-blue ${tab.id === active ? 'border-fluent-blue text-fluent-text' : 'border-transparent text-fluent-text-secondary hover:text-fluent-text'}`}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
