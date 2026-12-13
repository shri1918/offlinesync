import Link from 'next/link';
import { BrandWordmark, GitHubIcon } from './icons';

export function Footer() {
  return (
    <footer className="border-t border-[#203750] bg-[#07111F]">
      <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="grid gap-10 md:grid-cols-4">
          <div className="md:col-span-2">
            <Link href="/" className="inline-flex items-center">
              <BrandWordmark />
            </Link>
            <p className="mt-4 max-w-md text-sm leading-relaxed text-[#9BAFC2]">
              An open-source, MIT-licensed synchronization engine for offline-first applications. Keep working
              without internet, sync when connectivity returns, and own every layer of your infrastructure.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-2 font-mono text-[11px] font-semibold">
              <span className="rounded border border-[#203750] bg-[#0B1728] px-2.5 py-1 text-[#36E0C0]">
                MIT Licensed
              </span>
              <span className="rounded border border-[#203750] bg-[#0B1728] px-2.5 py-1 text-[#35BFFF]">
                Self-Hosted
              </span>
              <span className="rounded border border-[#203750] bg-[#0B1728] px-2.5 py-1 text-[#A2F5D8]">
                No Mandatory Cloud
              </span>
            </div>
          </div>

          <div>
            <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-[#F4F8FC]">
              Documentation
            </h3>
            <ul className="mt-4 space-y-2.5 text-sm text-[#9BAFC2]">
              <li>
                <Link href="/docs/" className="transition hover:text-[#36E0C0]">
                  Quick Start & SDK Guides
                </Link>
              </li>
              <li>
                <Link href="/architecture/" className="transition hover:text-[#36E0C0]">
                  Architecture & Protocol v1
                </Link>
              </li>
              <li>
                <Link href="/#architecture" className="transition hover:text-[#36E0C0]">
                  Interactive Sync Diagram
                </Link>
              </li>
              <li>
                <Link href="/#use-cases" className="transition hover:text-[#36E0C0]">
                  Real-World Environments
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-[#F4F8FC]">
              Open Source
            </h3>
            <ul className="mt-4 space-y-2.5 text-sm text-[#9BAFC2]">
              <li>
                <a
                  href="https://github.com/shri1918/offlinesync"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 transition hover:text-[#36E0C0]"
                >
                  <GitHubIcon className="h-3.5 w-3.5" />
                  <span>GitHub Repository</span>
                </a>
              </li>
              <li>
                <a
                  href="https://github.com/shri1918/offlinesync/blob/main/LICENSE"
                  target="_blank"
                  rel="noreferrer"
                  className="transition hover:text-[#36E0C0]"
                >
                  MIT License
                </a>
              </li>
              <li>
                <a
                  href="https://github.com/shri1918/offlinesync/blob/main/CONTRIBUTING.md"
                  target="_blank"
                  rel="noreferrer"
                  className="transition hover:text-[#36E0C0]"
                >
                  Contributing Guide
                </a>
              </li>
              <li>
                <a
                  href="https://github.com/shri1918/offlinesync/issues"
                  target="_blank"
                  rel="noreferrer"
                  className="transition hover:text-[#36E0C0]"
                >
                  GitHub Issues
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-col items-center justify-between gap-3 border-t border-[#203750] pt-6 font-mono text-xs text-[#9BAFC2] sm:flex-row">
          <p>© {new Date().getFullYear()} OfflineSync Contributors. Released under the MIT License.</p>
          <p>Open-source offline-first synchronization platform.</p>
        </div>
      </div>
    </footer>
  );
}
