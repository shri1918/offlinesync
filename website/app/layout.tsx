import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { MotionProvider } from '@/components/motion-provider';
import { OG_IMAGE_PATH, SITE_DESCRIPTION, SITE_NAME, SITE_URL } from '@/lib/seo';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  title: {
    default: 'OfflineSync — Your App Works Offline. Your Data Stays Yours.',
    template: '%s | OfflineSync',
  },
  description: SITE_DESCRIPTION,
  keywords: [
    'offline-first',
    'local-first',
    'sync engine',
    'self-hosted sync',
    'indexeddb',
    'sqlite',
    'react',
    'nextjs',
    'react-native',
    'postgresql',
    'fastapi',
    'conflict detection',
    'mit open source',
  ],
  authors: [{ name: 'OfflineSync Contributors', url: 'https://github.com/shri1918/offlinesync' }],
  creator: 'OfflineSync Contributors',
  publisher: SITE_NAME,
  alternates: {
    canonical: '/',
  },
  icons: {
    icon: [{ url: '/icon.svg', type: 'image/svg+xml' }],
    shortcut: '/icon.svg',
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: SITE_URL,
    siteName: SITE_NAME,
    title: 'OfflineSync — Build Offline-First Applications. Own Your Sync Infrastructure.',
    description: SITE_DESCRIPTION,
    images: [
      {
        url: OG_IMAGE_PATH,
        width: 1200,
        height: 900,
        alt: 'OfflineSync self-hosted offline-first synchronization architecture',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'OfflineSync — Your App Works Offline. Your Data Stays Yours.',
    description: SITE_DESCRIPTION,
    images: [OG_IMAGE_PATH],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    },
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-screen bg-[#07111F] text-[#F4F8FC] antialiased selection:bg-[#36E0C0]/25 selection:text-[#F4F8FC]">
        <MotionProvider>{children}</MotionProvider>
      </body>
    </html>
  );
}
