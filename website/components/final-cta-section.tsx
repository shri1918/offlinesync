'use client';

import { motion } from 'framer-motion';
import Link from 'next/link';
import { ArrowRightIcon, GitHubIcon } from './icons';

export function FinalCtaSection() {
  return (
    <section className="relative overflow-hidden border-t border-[#203750] bg-[#0B1728] py-20 sm:py-28">
      {/* Custom SVG animated network topology background */}
      <svg
        viewBox="0 0 1200 420"
        fill="none"
        className="pointer-events-none absolute inset-0 h-full w-full opacity-45"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <path
          d="M -40 310 C 220 220, 420 340, 620 200 C 820 60, 980 210, 1240 120"
          stroke="#203750"
          strokeWidth="1.5"
        />
        <path
          d="M -40 120 C 240 190, 440 80, 640 210 C 840 340, 1020 220, 1240 290"
          stroke="#203750"
          strokeWidth="1.5"
        />
        <path
          d="M 120 380 L 420 120 L 760 280 L 1080 90"
          stroke="#35BFFF"
          strokeOpacity="0.35"
          strokeWidth="1.4"
          className="animate-dash-flow"
        />
        <path
          d="M 140 90 L 480 290 L 820 110 L 1090 310"
          stroke="#36E0C0"
          strokeOpacity="0.35"
          strokeWidth="1.4"
          className="animate-dash-flow-reverse"
        />

        {[
          { cx: 140, cy: 90, color: '#36E0C0' },
          { cx: 420, cy: 120, color: '#35BFFF' },
          { cx: 480, cy: 290, color: '#36E0C0' },
          { cx: 760, cy: 280, color: '#35BFFF' },
          { cx: 820, cy: 110, color: '#A2F5D8' },
          { cx: 1080, cy: 90, color: '#36E0C0' },
        ].map((node, i) => (
          <g key={`${node.cx}-${i}`}>
            <circle cx={node.cx} cy={node.cy} r="4.5" fill={node.color} />
            <circle cx={node.cx} cy={node.cy} r="12" stroke={node.color} strokeOpacity="0.25" />
          </g>
        ))}

        <circle r="4" fill="#35BFFF">
          <animateMotion dur="5s" repeatCount="indefinite" path="M 120 380 L 420 120 L 760 280 L 1080 90" />
        </circle>
        <circle r="4" fill="#36E0C0">
          <animateMotion dur="6s" repeatCount="indefinite" path="M 1090 310 L 820 110 L 480 290 L 140 90" />
        </circle>
      </svg>

      <motion.div
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 'some' }}
        transition={{ duration: 0.5 }}
        className="relative z-10 mx-auto max-w-4xl px-4 text-center sm:px-6 lg:px-8"
      >
        <span className="inline-flex rounded border border-[#36E0C0]/40 bg-[#07111F] px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-[#36E0C0]">
          Open Source · MIT Licensed
        </span>

        <h2 className="font-display mt-5 text-3xl font-bold tracking-tight text-[#F4F8FC] sm:text-5xl">
          Build applications that keep moving.
        </h2>

        <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-[#9BAFC2] sm:text-lg">
          Start building offline-first experiences with infrastructure you control.
        </p>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
          <Link
            href="/docs/"
            className="inline-flex items-center gap-2 rounded-md bg-[#36E0C0] px-6 py-3 text-sm font-bold text-[#07111F] transition hover:bg-[#A2F5D8]"
          >
            <span>Get Started</span>
            <ArrowRightIcon className="h-4 w-4" />
          </Link>

          <a
            href="https://github.com/shri1918/offlinesync"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 rounded-md border border-[#203750] bg-[#07111F] px-6 py-3 text-sm font-semibold text-[#F4F8FC] transition hover:border-[#35BFFF] hover:bg-[#112238]"
          >
            <GitHubIcon className="h-4 w-4 text-[#35BFFF]" />
            <span>Star on GitHub</span>
          </a>
        </div>
      </motion.div>
    </section>
  );
}
