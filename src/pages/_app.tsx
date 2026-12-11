import type { AppProps } from 'next/app';
import Head from 'next/head';
import SiteChrome from '@/components/SiteChrome';
import { SITE_AUTHOR, SITE_KEYWORDS } from '@/lib/site-metadata';
import '@/app/globals.css';

export default function App({ Component, pageProps }: AppProps<{ lastUpdated?: string | null }>) {
  return (
    <>
      <Head>
        <meta name="author" content={SITE_AUTHOR} />
        <meta name="keywords" content={SITE_KEYWORDS.join(',')} />
        <link rel="icon" href="/favicon.svg" />
      </Head>
      <div className="min-h-screen flex flex-col">
        <SiteChrome lastUpdated={pageProps.lastUpdated}>
          <Component {...pageProps} />
        </SiteChrome>
      </div>
    </>
  );
}
