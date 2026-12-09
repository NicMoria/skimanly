import type { Metadata, Viewport } from 'next';
import { INTRO_HEAD_SCRIPT } from '@/lib/intro';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://skimanly.com'),
  title: 'Skimanly — Swiss ski tours & avalanche risk',
  description:
    'Swiss ski tours rated against today’s SLF avalanche bulletin and the terrain, with live weather and snow.',
  applicationName: 'Skimanly',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'Skimanly',
    statusBarStyle: 'default',
  },
  icons: {
    icon: [{ url: '/icon.svg', type: 'image/svg+xml' }],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180' }],
  },
  formatDetection: { telephone: false },
  openGraph: {
    title: 'Skimanly — Swiss ski tours & avalanche risk',
    description: 'Swiss ski tours rated against today’s SLF avalanche bulletin and the terrain.',
    url: 'https://skimanly.com',
    siteName: 'Skimanly',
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
    // The head script may add `intro-seen` before hydration (returning visitor / reduced motion).
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: INTRO_HEAD_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
