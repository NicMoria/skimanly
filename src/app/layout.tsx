import type { Metadata, Viewport } from 'next';
import { INTRO_HEAD_SCRIPT } from '@/lib/intro';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://skimanly.com'),
  title: 'Shredtopia — Swiss ski tours & avalanche risk',
  description:
    'Swiss ski tours rated against today’s SLF avalanche bulletin and the terrain, with live weather and snow.',
  applicationName: 'Shredtopia',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'Shredtopia',
    statusBarStyle: 'default',
  },
  icons: {
    icon: [{ url: '/icon.svg', type: 'image/svg+xml' }],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180' }],
  },
  formatDetection: { telephone: false },
  openGraph: {
    title: 'Shredtopia — Swiss ski tours & avalanche risk',
    description: 'Swiss ski tours rated against today’s SLF avalanche bulletin and the terrain.',
    url: 'https://skimanly.com',
    siteName: 'Shredtopia',
    type: 'website',
  },
};

// No maximum-scale lock: text stays pinch-zoomable, the map handles its own gestures.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#ffffff',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The head script may add `intro-off` before hydration (reduced motion: no intro).
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: INTRO_HEAD_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
