import type { Metadata } from 'next';
import SiteChrome from '@/components/SiteChrome';
import SiteHeadScripts from '@/components/SiteHeadScripts';
import { getLastUpdated } from '@/lib/data';
import { SITE_AUTHOR, SITE_KEYWORDS } from '@/lib/site-metadata';
import './globals.css';

export const metadata: Metadata = {
  title: 'Intune Settings Catalog Viewer',
  description:
    'Browse, search, and explore all Microsoft Intune Settings Catalog definitions — fast, and without needing Intune access.',
  authors: [{ name: SITE_AUTHOR }],
  keywords: SITE_KEYWORDS,
  icons: { icon: '/favicon.svg' },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head><SiteHeadScripts /></head>
      <body className="min-h-screen flex flex-col">
        <SiteChrome lastUpdated={getLastUpdated()}>{children}</SiteChrome>
      </body>
    </html>
  );
}
