import { RootProvider } from 'fumadocs-ui/provider/next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import type { Metadata } from 'next';
import Script from 'next/script';
import DefaultSearchDialog from '@/components/search';
import './global.css';

const inter = Inter({
  subsets: ['latin'],
});

const code = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-code',
});

export const metadata: Metadata = {
  metadataBase: new URL('https://bitspacerlabs.github.io/rabbit-relay'),
  title: {
    default: 'Rabbit Relay',
    template: '%s | Rabbit Relay',
  },
  description:
    'Type-safe RabbitMQ framework for Node.js with typed events, publisher confirms, retries, DLQs, RPC, reconnect, and OpenTelemetry.',
  icons: {
    icon: '/rabbit-relay/favicon.svg',
  },
  openGraph: {
    type: 'website',
    siteName: 'Rabbit Relay',
    locale: 'en_US',
  },
};

export default function Layout({ children }: LayoutProps<'/'>) {
  const umamiScriptUrl = process.env.NEXT_PUBLIC_UMAMI_SCRIPT_URL;
  const umamiWebsiteId = process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID;

  return (
    <html
      lang="en"
      className={`${inter.className} ${code.variable}`}
      suppressHydrationWarning
    >
      <body className="flex flex-col min-h-screen">
        <RootProvider
          search={{
            SearchDialog: DefaultSearchDialog,
          }}
        >
          {children}
        </RootProvider>
        <footer className="border-t border-fd-foreground/10 px-4 py-6 text-center text-xs text-fd-muted-foreground">
          This site uses privacy-friendly analytics to understand page views.
        </footer>
        {umamiScriptUrl && umamiWebsiteId ? (
          <Script
            defer
            src={umamiScriptUrl}
            data-website-id={umamiWebsiteId}
          />
        ) : null}
      </body>
    </html>
  );
}
