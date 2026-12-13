'use client';

import { motion } from 'framer-motion';
import { ArrowRightIcon, CheckIcon, GitHubIcon } from './icons';

const guarantees = [
  {
    title: 'No mandatory managed cloud',
    detail:
      'Zero external SaaS dependencies or third-party sync brokers sitting between your users and database.',
  },
  {
    title: 'Self-host your synchronization server',
    detail:
      'Run offlinesync-server with FastAPI + PostgreSQL or via Docker (ghcr.io/shri1918/offlinesync-server).',
  },
  {
    title: 'Keep control over infrastructure',
    detail:
      'Your PostgreSQL roles, Row-Level Security policies, auth issuer (JWKS/OIDC/custom), and existing tables.',
  },
  {
    title: 'MIT license & community-driven',
    detail:
      'Free for personal and commercial software with transparent ADRs, conformance suites, and open source code.',
  },
];

export function SelfHostedSection() {
  return (
    <div className="grid items-center gap-10 lg:grid-cols-12">
      {/* Left: Conceptual Self-Hosted Architecture Artwork */}
      <motion.div
        initial={{ opacity: 0, y: 22 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 'some' }}
        transition={{ duration: 0.5 }}
        className="min-w-0 lg:col-span-6"
      >
        <div className="overflow-hidden rounded-xl border border-[#203750] bg-[#0B1728] p-4 shadow-2xl">
          <div className="mb-3 flex items-center justify-between border-b border-[#203750] pb-2.5 font-mono text-[11px]">
            <span className="font-semibold text-[#36E0C0]">YOUR VPC / SELF-HOSTED PERIMETER</span>
            <span className="text-[#9BAFC2]">0 External Dependencies</span>
          </div>
          <img
            src="/images/self-hosted-infra.jpg"
            alt="Conceptual self-hosted infrastructure perimeter containing PostgreSQL and sync server containers"
            className="h-auto w-full rounded-lg border border-[#203750] object-cover"
          />
          <div className="mt-3 grid grid-cols-1 gap-2 font-mono text-[10.5px] sm:grid-cols-3">
            <div className="rounded border border-[#203750] bg-[#07111F] px-2.5 py-2 text-center text-[#F4F8FC]">
              FastAPI Server
            </div>
            <div className="rounded border border-[#36E0C0]/40 bg-[#07111F] px-2.5 py-2 text-center text-[#36E0C0]">
              PostgreSQL + RLS
            </div>
            <div className="rounded border border-[#203750] bg-[#07111F] px-2.5 py-2 text-center text-[#35BFFF]">
              Admin Dashboard
            </div>
          </div>
        </div>
      </motion.div>

      {/* Right: Editorial Copy & Principles */}
      <motion.div
        initial={{ opacity: 0, y: 22 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 'some' }}
        transition={{ duration: 0.5, delay: 0.08 }}
        className="min-w-0 lg:col-span-6"
      >
        <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#36E0C0]">
          Open Source & Self-Hosting
        </span>
        <h2 className="font-display mt-3 text-3xl font-bold tracking-tight text-[#F4F8FC] sm:text-4xl">
          Your infrastructure. Your rules.
        </h2>
        <p className="mt-4 text-base leading-relaxed text-[#9BAFC2]">
          OfflineSync was engineered under strict product rules: no paid tiers, no proprietary storage engine,
          and no hosted cloud lock-in. Deploy the server next to your application database and inspect every
          line of the protocol.
        </p>

        <div className="mt-7 space-y-4">
          {guarantees.map((item) => (
            <div key={item.title} className="flex gap-3 rounded-lg border border-[#203750] bg-[#0B1728] p-4">
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[#36E0C0]/15 text-[#36E0C0]">
                <CheckIcon className="h-3.5 w-3.5" />
              </span>
              <div>
                <h3 className="font-display text-sm font-bold text-[#F4F8FC]">{item.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-[#9BAFC2]">{item.detail}</p>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-8">
          <a
            href="https://github.com/shri1918/offlinesync"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 rounded-md border border-[#36E0C0] bg-[#36E0C0]/10 px-5 py-2.5 text-sm font-semibold text-[#36E0C0] transition hover:bg-[#36E0C0] hover:text-[#07111F]"
          >
            <GitHubIcon className="h-4 w-4" />
            <span>Explore the source code</span>
            <ArrowRightIcon className="h-4 w-4" />
          </a>
        </div>
      </motion.div>
    </div>
  );
}
