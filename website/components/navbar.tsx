'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ArrowRightIcon, BrandWordmark, GitHubIcon } from './icons';

const navLinks = [
  { href: '/#features', label: 'Features' },
  { href: '/#architecture', label: 'Architecture' },
  { href: '/#use-cases', label: 'Use Cases' },
  { href: '/docs/', label: 'Documentation' },
];

export function Navbar() {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 16);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={`sticky top-0 z-50 transition-all duration-300 ${
        scrolled
          ? 'border-b border-[#203750] bg-[#07111F]/90 backdrop-blur-md'
          : 'border-b border-[#203750]/50 bg-[#07111F]/80 backdrop-blur-sm'
      }`}
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3.5 sm:px-6 lg:px-8">
        <Link href="/" className="group flex items-center gap-3">
          <BrandWordmark className="transition-transform duration-200 group-hover:scale-[1.02]" />
        </Link>

        <nav className="hidden items-center gap-1 lg:flex" aria-label="Primary">
          {navLinks.map((item) => {
            const isDocActive = item.href === '/docs/' && pathname.startsWith('/docs');
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors ${
                  isDocActive
                    ? 'bg-[#112238] text-[#36E0C0]'
                    : 'text-[#9BAFC2] hover:bg-[#0B1728] hover:text-[#F4F8FC]'
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="hidden items-center gap-3 lg:flex">
          <a
            href="https://github.com/shri1918/offlinesync"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 rounded-md border border-[#203750] bg-[#0B1728] px-3.5 py-1.5 text-sm font-medium text-[#F4F8FC] transition hover:border-[#35BFFF]/60 hover:bg-[#112238]"
          >
            <GitHubIcon className="h-4 w-4 text-[#9BAFC2]" />
            <span>GitHub</span>
          </a>
          <Link
            href="/docs/"
            className="inline-flex items-center gap-1.5 rounded-md bg-[#36E0C0] px-4 py-1.5 text-sm font-semibold text-[#07111F] transition hover:bg-[#A2F5D8]"
          >
            <span>Get Started</span>
            <ArrowRightIcon className="h-3.5 w-3.5" />
          </Link>
        </div>

        <button
          type="button"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-label="Toggle navigation menu"
          aria-expanded={mobileOpen}
          className="inline-flex items-center justify-center rounded-md border border-[#203750] bg-[#0B1728] p-2 text-[#F4F8FC] transition hover:border-[#35BFFF] lg:hidden"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5">
            {mobileOpen ? (
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            ) : (
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
            )}
          </svg>
        </button>
      </div>

      {mobileOpen && (
        <div className="border-t border-[#203750] bg-[#0B1728] px-4 py-4 lg:hidden">
          <div className="flex flex-col gap-1">
            {navLinks.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className="rounded-md px-3 py-2 text-sm font-medium text-[#F4F8FC] hover:bg-[#112238]"
              >
                {item.label}
              </Link>
            ))}
            <Link
              href="/architecture/"
              onClick={() => setMobileOpen(false)}
              className="rounded-md px-3 py-2 text-sm font-medium text-[#9BAFC2] hover:bg-[#112238] hover:text-[#F4F8FC]"
            >
              Protocol & Invariants
            </Link>
            <div className="mt-3 flex items-center gap-2 border-t border-[#203750] pt-3">
              <a
                href="https://github.com/shri1918/offlinesync"
                target="_blank"
                rel="noreferrer"
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-md border border-[#203750] bg-[#07111F] px-3 py-2 text-sm font-medium text-[#F4F8FC]"
              >
                <GitHubIcon className="h-4 w-4" />
                <span>GitHub</span>
              </a>
              <Link
                href="/docs/"
                onClick={() => setMobileOpen(false)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[#36E0C0] px-3 py-2 text-sm font-semibold text-[#07111F]"
              >
                <span>Get Started</span>
                <ArrowRightIcon className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
