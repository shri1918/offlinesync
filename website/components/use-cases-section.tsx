'use client';

import { motion } from 'framer-motion';
import { useState } from 'react';

interface UseCaseItem {
  id: string;
  tag: string;
  title: string;
  summary: string;
  technical: string;
  image: string;
  imageAlt: string;
}

const useCases: UseCaseItem[] = [
  {
    id: 'field-ops',
    tag: '01 / FIELD OPERATIONS',
    title: 'Field operations',
    summary:
      'Work in remote areas with limited connectivity. Inspection crews, utilities, and survey teams read cached job data and submit updates locally without cellular coverage.',
    technical: 'IndexedDB strict commits + automatic push/pull on reconnect',
    image: '/images/env-field-ops.jpg',
    imageAlt:
      'Isometric dark blueprint showing rugged field mobile devices syncing through a resilient relay',
  },
  {
    id: 'warehousing',
    tag: '02 / WAREHOUSING',
    title: 'Warehousing',
    summary:
      'Record inventory changes without relying on continuous internet. Dead Wi-Fi zones between aisles never stall stock counts, picks, or receiving workflows.',
    technical: 'Syncs directly into existing PostgreSQL inventory tables via table-setup',
    image: '/images/env-warehouse-maritime.jpg',
    imageAlt: 'Isometric warehouse and logistics network with local database buffers',
  },
  {
    id: 'maritime',
    tag: '03 / MARITIME & INDUSTRIAL',
    title: 'Maritime and industrial',
    summary:
      'Support applications in connectivity-restricted environments such as vessels at sea, offshore rigs, underground facilities, and shielded factory floors.',
    technical: 'Self-hosted FastAPI + PostgreSQL server with zero external cloud calls',
    image: '/images/env-warehouse-maritime.jpg',
    imageAlt: 'Maritime port terminal and industrial telemetry buffers synchronizing intermittently',
  },
  {
    id: 'mobile',
    tag: '04 / MOBILE APPLICATIONS',
    title: 'Mobile applications',
    summary:
      'Keep essential workflows available offline on iOS and Android. Local records persist in SQLite WAL mode and survive sudden OS termination mid-sync.',
    technical: '@offline-sync/sqlite + AppState, NetInfo & runBackgroundSync',
    image: '/images/env-field-ops.jpg',
    imageAlt: 'Mobile devices preserving local SQLite data blocks across intermittent networks',
  },
  {
    id: 'distributed-teams',
    tag: '05 / DISTRIBUTED TEAMS',
    title: 'Distributed teams',
    summary:
      'Synchronize changes across teammates when connections become available. Non-overlapping field edits merge automatically while true collisions surface cleanly.',
    technical: 'Per-scope authorization + field-level conflict policies (manual / LWW / serverWins)',
    image: '/images/env-field-ops.jpg',
    imageAlt: 'Distributed devices converging updates into a shared synchronization server',
  },
];

export function UseCasesSection() {
  const [selectedId, setSelectedId] = useState<string>(useCases[0]!.id);
  const active = useCases.find((u) => u.id === selectedId) ?? useCases[0]!;

  return (
    <div className="space-y-10">
      {/* Top asymmetric editorial showcase */}
      <div className="grid items-stretch gap-8 lg:grid-cols-12">
        {/* Left: Interactive list of the 5 environments */}
        <div className="min-w-0 space-y-2 lg:col-span-5">
          {useCases.map((item) => {
            const isSelected = item.id === active.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedId(item.id)}
                className={`w-full cursor-pointer rounded-lg border p-4 text-left transition-all ${
                  isSelected
                    ? 'border-[#36E0C0] bg-[#112238]'
                    : 'border-[#203750] bg-[#0B1728] hover:border-[#35BFFF]/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-mono text-[10.5px] font-bold uppercase tracking-wider ${
                      isSelected ? 'text-[#36E0C0]' : 'text-[#9BAFC2]'
                    }`}
                  >
                    {item.tag}
                  </span>
                  {isSelected && <span className="h-2 w-2 rounded-full bg-[#36E0C0]" />}
                </div>
                <h3 className="font-display mt-1 text-lg font-bold text-[#F4F8FC]">{item.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-[#9BAFC2]">{item.summary}</p>
              </button>
            );
          })}
        </div>

        {/* Right: Large Dark-Technical Artwork Stage */}
        <motion.div
          key={active.id}
          initial={{ opacity: 0.75, scale: 0.99 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.35 }}
          className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-[#203750] bg-[#0B1728] lg:col-span-7"
        >
          <div className="border-b border-[#203750] bg-[#07111F] px-5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs font-semibold text-[#36E0C0]">{active.tag}</span>
              <span className="font-mono text-[11px] text-[#35BFFF]">{active.technical}</span>
            </div>
          </div>

          <div className="relative flex-1 bg-[#07111F] p-4 sm:p-6">
            <img
              src={active.image}
              alt={active.imageAlt}
              className="h-auto w-full rounded-lg border border-[#203750] object-cover"
            />
          </div>

          <div className="border-t border-[#203750] bg-[#112238] px-6 py-4">
            <h4 className="font-display text-base font-bold text-[#F4F8FC]">{active.title}</h4>
            <p className="mt-1 text-sm leading-relaxed text-[#9BAFC2]">{active.summary}</p>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
