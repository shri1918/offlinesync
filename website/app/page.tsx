import type { Metadata } from 'next';
import Link from 'next/link';
import { DeveloperExperience } from '@/components/developer-experience';
import { FeaturesEditorial } from '@/components/features-editorial';
import { FinalCtaSection } from '@/components/final-cta-section';
import { Footer } from '@/components/footer';
import { HeroSyncDiagram } from '@/components/hero-sync-diagram';
import { ArrowRightIcon, GitHubIcon } from '@/components/icons';
import { InteractiveArchitecture } from '@/components/interactive-architecture';
import { Navbar } from '@/components/navbar';
import { ProblemSection } from '@/components/problem-section';
import { SelfHostedSection } from '@/components/self-hosted-section';
import { UseCasesSection } from '@/components/use-cases-section';
import { GITHUB_URL, OG_IMAGE_PATH, SITE_DESCRIPTION, SITE_NAME, SITE_URL } from '@/lib/seo';

export const metadata: Metadata = {
  title: 'OfflineSync — Your App Works Offline. Your Data Stays Yours.',
  description: SITE_DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: {
    title: 'OfflineSync — Build Offline-First Applications. Own Your Sync Infrastructure.',
    description: SITE_DESCRIPTION,
    url: `${SITE_URL}/`,
    images: [{ url: OG_IMAGE_PATH, width: 1200, height: 900, alt: 'OfflineSync self-hosted architecture' }],
  },
};

const softwareSchema = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: SITE_NAME,
  applicationCategory: 'DeveloperApplication',
  operatingSystem: 'Web, iOS, Android, Node.js, Linux, macOS',
  license: 'https://opensource.org/licenses/MIT',
  url: SITE_URL,
  downloadUrl: GITHUB_URL,
  softwareVersion: '0.1.0',
  description: SITE_DESCRIPTION,
  offers: {
    '@type': 'Offer',
    price: '0',
    priceCurrency: 'USD',
  },
};

const trustPrinciples = [
  'MIT Licensed',
  'Self-hosted',
  'No mandatory cloud',
  'Developer controlled',
  'Open source',
];

export default function HomePage() {
  return (
    <div className="relative min-h-screen overflow-x-clip bg-[#07111F] text-[#F4F8FC]">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareSchema) }}
      />

      {/* Section 1 — Navigation */}
      <Navbar />

      <main>
        {/* Section 2 — Hero: The internet is optional */}
        <section className="relative overflow-hidden bg-[#07111F] pt-14 pb-16 sm:pt-20 sm:pb-24">
          <div
            className="bg-tech-grid animate-grid-drift pointer-events-none absolute inset-0 opacity-60"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-[#07111F] to-transparent"
            aria-hidden="true"
          />

          <div className="relative z-10 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-4xl">
              <div className="inline-flex items-center gap-2 rounded-md border border-[#203750] bg-[#0B1728] px-3 py-1 font-mono text-[11px] font-semibold text-[#A2F5D8]">
                <span className="h-2 w-2 rounded-full bg-[#36E0C0]" />
                <span>MIT Open Source · Self-Hosted Sync Engine · v0.1.0</span>
              </div>

              <h1 className="font-display mt-6 text-[34px] leading-[1.1] font-bold tracking-tight text-[#F4F8FC] sm:text-5xl lg:text-[64px] lg:leading-[1.06]">
                Your app works offline.
                <br />
                <span className="text-[#36E0C0]">Your data stays yours.</span>
              </h1>

              <p className="mt-6 max-w-2xl text-base leading-relaxed text-[#9BAFC2] sm:text-lg">
                Build resilient applications with self-hosted synchronization. Keep working without internet.
                Sync when you&apos;re back online. Own every layer of your infrastructure.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <Link
                  href="/docs/"
                  className="inline-flex items-center gap-2 rounded-md bg-[#36E0C0] px-6 py-3 text-sm font-bold text-[#07111F] transition hover:bg-[#A2F5D8]"
                >
                  <span>Get Started</span>
                  <ArrowRightIcon className="h-4 w-4" />
                </Link>

                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 rounded-md border border-[#203750] bg-[#0B1728] px-6 py-3 text-sm font-semibold text-[#F4F8FC] transition hover:border-[#35BFFF] hover:bg-[#112238]"
                >
                  <GitHubIcon className="h-4 w-4 text-[#35BFFF]" />
                  <span>Explore on GitHub</span>
                </a>
              </div>
            </div>

            {/* Signature Interactive Hero Visualization */}
            <div className="mt-12">
              <HeroSyncDiagram />
            </div>
          </div>
        </section>

        {/* Section 3 — Trust and principles */}
        <section aria-label="Project principles" className="border-t border-[#203750] bg-[#0B1728]">
          <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6 lg:px-8">
            <ul className="grid grid-cols-2 gap-x-4 gap-y-3 sm:flex sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-6">
              {trustPrinciples.map((principle, idx) => (
                <li
                  key={principle}
                  className={`flex items-center gap-6 ${idx === trustPrinciples.length - 1 ? 'col-span-2 sm:col-span-1' : ''}`}
                >
                  <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#F4F8FC]">
                    {principle}
                  </span>
                  {idx < trustPrinciples.length - 1 && (
                    <span className="hidden h-4 w-px bg-[#203750] lg:inline-block" aria-hidden="true" />
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Section 4 — The problem (Light contrast editorial split) */}
        <ProblemSection />

        {/* Section 5 — How OfflineSync works */}
        <section
          id="architecture"
          className="scroll-mt-20 border-b border-[#203750] bg-[#07111F] py-20 sm:py-24"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-3xl">
              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#35BFFF]">
                How OfflineSync Works
              </span>
              <h2 className="font-display mt-3 text-3xl font-bold tracking-tight text-[#F4F8FC] sm:text-4xl">
                Local first. Synchronization when ready.
              </h2>
              <p className="mt-3 text-base leading-relaxed text-[#9BAFC2]">
                Toggle connectivity below to see how Application Clients, Local Storage, the Sync Core, your
                Self-Hosted Server, and Connected Devices coordinate without losing edits.
              </p>
            </div>

            <div className="mt-10">
              <InteractiveArchitecture />
            </div>
          </div>
        </section>

        {/* Section 6 — Features (Editorial varied layouts) */}
        <section id="features" className="scroll-mt-20 border-b border-[#203750] bg-[#07111F] py-20 sm:py-24">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-3xl">
              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#36E0C0]">
                Core Capabilities
              </span>
              <h2 className="font-display mt-3 text-3xl font-bold tracking-tight text-[#F4F8FC] sm:text-4xl">
                Deterministic sync engineering, ready to embed.
              </h2>
              <p className="mt-3 text-base leading-relaxed text-[#9BAFC2]">
                Built around transactional local storage, idempotent operations, field-level conflict
                detection, and strict PostgreSQL isolation.
              </p>
            </div>

            <div className="mt-12">
              <FeaturesEditorial />
            </div>
          </div>
        </section>

        {/* Section 7 — Built for real-world environments */}
        <section
          id="use-cases"
          className="scroll-mt-20 border-b border-[#203750] bg-[#0B1728] py-20 sm:py-24"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-3xl">
              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#35BFFF]">
                Real-World Environments
              </span>
              <h2 className="font-display mt-3 text-3xl font-bold tracking-tight text-[#F4F8FC] sm:text-4xl">
                Designed for applications that cannot afford to stop.
              </h2>
              <p className="mt-3 text-base leading-relaxed text-[#9BAFC2]">
                Select an operational environment to inspect how OfflineSync preserves continuity across poor
                or absent connectivity.
              </p>
            </div>

            <div className="mt-12">
              <UseCasesSection />
            </div>
          </div>
        </section>

        {/* Section 8 — Developer experience */}
        <section
          id="developer-experience"
          className="scroll-mt-20 border-b border-[#203750] bg-[#07111F] py-20 sm:py-24"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-3xl">
              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#36E0C0]">
                Developer Experience
              </span>
              <h2 className="font-display mt-3 text-3xl font-bold tracking-tight text-[#F4F8FC] sm:text-4xl">
                From zero to synchronized.
              </h2>
              <p className="mt-3 text-base leading-relaxed text-[#9BAFC2]">
                Add local-first persistence and sync to existing TypeScript, JavaScript, and Python/FastAPI
                stacks using the real packages and server CLI in this repository.
              </p>
            </div>

            <div className="mt-10">
              <DeveloperExperience />
            </div>
          </div>
        </section>

        {/* Section 9 — Open source and self-hosting */}
        <section id="self-hosting" className="scroll-mt-20 bg-[#07111F] py-20 sm:py-24">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <SelfHostedSection />
          </div>
        </section>

        {/* Section 10 — Final CTA */}
        <FinalCtaSection />
      </main>

      {/* Section 11 — Footer */}
      <Footer />
    </div>
  );
}
