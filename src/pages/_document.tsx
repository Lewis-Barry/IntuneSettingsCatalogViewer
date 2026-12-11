import { Html, Head, Main, NextScript } from 'next/document';
import SiteHeadScripts from '@/components/SiteHeadScripts';

export default function Document() {
  return (
    <Html lang="en" className="dark" suppressHydrationWarning>
      <Head><SiteHeadScripts /></Head>
      <body className="min-h-screen flex flex-col">
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
