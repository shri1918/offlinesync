import Link from 'next/link';
import { Footer } from '@/components/footer';
import { ArrowRightIcon, LogoMark } from '@/components/icons';
import { Navbar } from '@/components/navbar';

export default function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col bg-[#07111F] text-[#F4F8FC]">
      <Navbar />

      <main className="mx-auto flex max-w-3xl flex-1 flex-col items-center justify-center px-4 py-20 text-center sm:px-6">
        <LogoMark className="h-14 w-14" />
        <span className="mt-5 rounded border border-[#203750] bg-[#0B1728] px-3 py-1 font-mono text-xs font-bold text-[#35BFFF]">
          404 · Route Not Found
        </span>
        <h1 className="font-display mt-4 text-3xl font-bold tracking-tight text-[#F4F8FC] sm:text-4xl">
          This page could not be found.
        </h1>
        <p className="mt-3 max-w-md text-sm leading-relaxed text-[#9BAFC2] sm:text-base">
          The route you requested does not exist. Jump back to the OfflineSync platform overview, developer
          documentation, or system architecture.
        </p>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-2 rounded-md bg-[#36E0C0] px-5 py-2.5 text-sm font-bold text-[#07111F] transition hover:bg-[#A2F5D8]"
          >
            <span>Back to Home</span>
            <ArrowRightIcon className="h-4 w-4" />
          </Link>
          <Link
            href="/docs/"
            className="rounded-md border border-[#203750] bg-[#0B1728] px-4 py-2.5 text-sm font-semibold text-[#F4F8FC] transition hover:border-[#35BFFF]"
          >
            Documentation
          </Link>
          <Link
            href="/architecture/"
            className="rounded-md border border-[#203750] bg-[#0B1728] px-4 py-2.5 text-sm font-semibold text-[#F4F8FC] transition hover:border-[#35BFFF]"
          >
            Architecture
          </Link>
        </div>
      </main>

      <Footer />
    </div>
  );
}
