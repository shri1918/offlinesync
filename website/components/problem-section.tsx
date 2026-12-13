'use client';

import { motion } from 'framer-motion';
import { useState } from 'react';
import { CheckIcon, WifiOffIcon, WifiOnIcon } from './icons';

const failurePoints = [
  {
    code: '01 / NETWORK INTERRUPTION',
    title: 'Connectivity drops without warning',
    detail:
      'Basements, warehouses, rural roads, tunnels, and congested cellular towers break persistent connections right in the middle of user sessions.',
  },
  {
    code: '02 / INTERRUPTED WORKFLOWS',
    title: 'Spinning loaders halt real work',
    detail:
      'When every read and write waits on an HTTP roundtrip, a flaky network makes your entire interface freeze or reject form submissions.',
  },
  {
    code: '03 / LOST OR DELAYED UPDATES',
    title: 'Unpersisted edits vanish on reload',
    detail:
      'In-memory UI state disappears when the browser tab closes, the OS suspends a mobile app, or a request times out mid-flight.',
  },
  {
    code: '04 / EXTERNAL CLOUD DEPENDENCY',
    title: 'Third-party sync locks in your data',
    detail:
      'Relying on proprietary managed sync clouds means handing over infrastructure control, schema flexibility, and recurring cloud bills.',
  },
];

export function ProblemSection() {
  const [networkUp, setNetworkUp] = useState(false);
  const [offlineNotes, setOfflineNotes] = useState<string[]>(['Valve #14: 42 PSI verified']);
  const [noteInput, setNoteInput] = useState('');

  const handleSaveRecord = (e: React.FormEvent) => {
    e.preventDefault();
    const val = noteInput.trim() || `Field log #${offlineNotes.length + 1} saved locally`;
    setOfflineNotes((prev) => [val, ...prev].slice(0, 4));
    setNoteInput('');
  };

  return (
    <section className="relative border-y border-slate-300 bg-[#F4F8FC] py-14 text-[#07111F] sm:py-24">
      <div className="bg-light-grid pointer-events-none absolute inset-0 opacity-65" aria-hidden="true" />

      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid items-start gap-8 lg:grid-cols-12 lg:gap-12">
          {/* Left: Editorial Problem Breakdown */}
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 'some' }}
            transition={{ duration: 0.5 }}
            className="min-w-0 lg:col-span-6"
          >
            <span className="inline-flex rounded border border-[#07111F]/20 bg-[#07111F] px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-[#36E0C0]">
              The Problem
            </span>

            <h2 className="font-display mt-5 text-3xl font-bold tracking-tight text-[#07111F] sm:text-4xl lg:leading-[1.12]">
              The internet is not always available. Your application should still work.
            </h2>

            <p className="mt-4 text-base leading-relaxed text-slate-700">
              Most web and mobile apps treat the network as guaranteed. The moment connectivity degrades,
              critical workflows break.
            </p>

            <div className="mt-8 divide-y divide-slate-300 border-y border-slate-300">
              {failurePoints.map((item) => (
                <div key={item.code} className="py-4">
                  <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#0E7490]">
                    {item.code}
                  </p>
                  <h3 className="font-display mt-1 text-base font-bold text-[#07111F]">{item.title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-slate-600">{item.detail}</p>
                </div>
              ))}
            </div>
          </motion.div>

          {/* Right: Interactive Resilience Comparison Widget */}
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 'some' }}
            transition={{ duration: 0.55, delay: 0.1 }}
            className="min-w-0 lg:col-span-6"
          >
            <div className="overflow-hidden rounded-xl border border-[#203750] bg-[#07111F] p-4 text-[#F4F8FC] shadow-2xl sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#203750] pb-4">
                <div className="min-w-0">
                  <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#35BFFF]">
                    Interactive Resilience Comparison
                  </p>
                  <p className="mt-0.5 text-xs text-[#9BAFC2]">
                    Save a record below while connectivity is interrupted.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setNetworkUp((prev) => !prev)}
                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 font-mono text-xs font-semibold transition ${
                    networkUp
                      ? 'border-[#36E0C0]/50 bg-[#36E0C0]/15 text-[#36E0C0]'
                      : 'border-amber-400/50 bg-amber-500/15 text-amber-300'
                  }`}
                >
                  {networkUp ? (
                    <WifiOnIcon className="h-3.5 w-3.5" />
                  ) : (
                    <WifiOffIcon className="h-3.5 w-3.5" />
                  )}
                  <span>{networkUp ? 'Network: Online' : 'Network: Offline'}</span>
                </button>
              </div>

              {/* Write form */}
              <form onSubmit={handleSaveRecord} className="mt-4 flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={noteInput}
                  onChange={(e) => setNoteInput(e.target.value)}
                  placeholder="Add update (e.g. Gate 7: 48)"
                  className="w-full min-w-0 rounded-md border border-[#203750] bg-[#0B1728] px-3 py-2 text-xs text-[#F4F8FC] placeholder:text-[#9BAFC2]/60 focus:border-[#36E0C0] focus:outline-none"
                />
                <button
                  type="submit"
                  className="shrink-0 cursor-pointer rounded-md bg-[#36E0C0] px-4 py-2 text-xs font-bold text-[#07111F] transition hover:bg-[#A2F5D8]"
                >
                  Save Record
                </button>
              </form>

              {/* Side-by-side outcomes */}
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                {/* Online-only app */}
                <div className="min-w-0 rounded-lg border border-rose-500/30 bg-[#0B1728] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-rose-300">
                      Traditional Online-Only
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded bg-rose-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-300">
                      {networkUp ? '200 OK (320ms)' : 'ERR_NETWORK'}
                    </span>
                  </div>

                  <div className="mt-3 rounded border border-[#203750] bg-[#07111F] p-3 font-mono text-[11px]">
                    {networkUp ? (
                      <p className="text-[#9BAFC2]">Waiting on server roundtrip for every click...</p>
                    ) : (
                      <div className="space-y-1 text-rose-300">
                        <p>POST /api/notes failed</p>
                        <p className="text-[#9BAFC2]">Workflow blocked. Unsaved edit dropped on reload.</p>
                      </div>
                    )}
                  </div>
                </div>

                {/* OfflineSync app */}
                <div className="min-w-0 rounded-lg border border-[#36E0C0]/45 bg-[#112238] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-[#36E0C0]">
                      With OfflineSync
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded bg-[#36E0C0]/20 px-2 py-0.5 font-mono text-[10px] font-bold text-[#A2F5D8]">
                      <CheckIcon className="h-3 w-3 shrink-0" />
                      {networkUp ? 'Synced' : 'Saved Locally (0ms)'}
                    </span>
                  </div>

                  <ul className="mt-3 space-y-1.5 font-mono text-[11px]">
                    {offlineNotes.map((note, idx) => (
                      <li
                        key={`${note}-${idx}`}
                        className="flex items-start justify-between gap-2 rounded border border-[#203750] bg-[#07111F] px-2.5 py-1.5"
                      >
                        <span className="min-w-0 break-words text-[#F4F8FC]">{note}</span>
                        <span
                          className={`shrink-0 text-[10px] font-semibold ${
                            networkUp ? 'text-[#A2F5D8]' : 'text-[#35BFFF]'
                          }`}
                        >
                          {networkUp ? 'synced' : 'queued'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
