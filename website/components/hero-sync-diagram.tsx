'use client';

import { motion } from 'framer-motion';
import { useEffect, useState } from 'react';
import { CheckIcon, DatabaseIcon, DevicePhoneIcon, LaptopIcon, WifiOffIcon, WifiOnIcon } from './icons';

interface PacketEvent {
  id: string;
  label: string;
  device: 'laptop' | 'mobile';
}

export function HeroSyncDiagram() {
  const [online, setOnline] = useState(true);
  const [autoMode, setAutoMode] = useState(true);
  const [laptopPending, setLaptopPending] = useState(0);
  const [mobilePending, setMobilePending] = useState(0);
  const [serverSeq, setServerSeq] = useState(142);
  const [syncingNow, setSyncingNow] = useState(false);
  const [recentPackets, setRecentPackets] = useState<PacketEvent[]>([
    { id: 'op-7a01', label: 'tasks.create → v1', device: 'laptop' },
    { id: 'op-7a02', label: 'tasks.update → done:true', device: 'mobile' },
  ]);

  // Automatic demonstration cycle when user has not manually overridden connectivity
  useEffect(() => {
    if (!autoMode) return;
    let tick = 0;
    const timer = setInterval(() => {
      tick += 1;
      const cycle = tick % 6;
      if (cycle === 2) {
        setOnline(false);
        setLaptopPending(1);
        setMobilePending(1);
        setRecentPackets([
          { id: 'op-7b03', label: 'local write (0ms) → queued', device: 'laptop' },
          { id: 'op-7b04', label: 'SQLite WAL commit → queued', device: 'mobile' },
        ]);
      } else if (cycle === 3) {
        setLaptopPending(2);
        setMobilePending(2);
      } else if (cycle === 4) {
        setOnline(true);
        setSyncingNow(true);
        setTimeout(() => {
          setServerSeq((s) => s + 4);
          setLaptopPending(0);
          setMobilePending(0);
          setSyncingNow(false);
          setRecentPackets([
            { id: 'seq-146', label: 'reconciled & pulled to all devices', device: 'laptop' },
          ]);
        }, 700);
      } else if (cycle === 0) {
        setServerSeq((s) => s + 1);
      }
    }, 2600);
    return () => clearInterval(timer);
  }, [autoMode]);

  const handleToggleNetwork = () => {
    setAutoMode(false);
    if (online) {
      setOnline(false);
      setLaptopPending((p) => p + 1);
      setMobilePending((p) => p + 1);
      setRecentPackets([{ id: 'op-local', label: 'offline mutation queued in IndexedDB', device: 'laptop' }]);
    } else {
      setOnline(true);
      const total = laptopPending + mobilePending;
      if (total > 0) {
        setSyncingNow(true);
        setTimeout(() => {
          setServerSeq((s) => s + total);
          setLaptopPending(0);
          setMobilePending(0);
          setSyncingNow(false);
          setRecentPackets([
            { id: 'op-synced', label: `pushed ${total} ops → pulled to connected devices`, device: 'mobile' },
          ]);
        }, 650);
      }
    }
  };

  const handleLocalEdit = (device: 'laptop' | 'mobile') => {
    setAutoMode(false);
    if (device === 'laptop') {
      if (online) {
        setSyncingNow(true);
        setTimeout(() => {
          setServerSeq((s) => s + 1);
          setSyncingNow(false);
          setRecentPackets([
            { id: 'op-live', label: 'laptop write → pushed & replicated', device: 'laptop' },
          ]);
        }, 420);
      } else {
        setLaptopPending((p) => p + 1);
        setRecentPackets([
          { id: 'op-idb', label: 'laptop IndexedDB write (0ms) → queued', device: 'laptop' },
        ]);
      }
    } else if (online) {
      setSyncingNow(true);
      setTimeout(() => {
        setServerSeq((s) => s + 1);
        setSyncingNow(false);
        setRecentPackets([{ id: 'op-mob', label: 'mobile write → pushed & replicated', device: 'mobile' }]);
      }, 420);
    } else {
      setMobilePending((p) => p + 1);
      setRecentPackets([{ id: 'op-sql', label: 'mobile SQLite WAL write → queued', device: 'mobile' }]);
    }
  };

  const totalPending = laptopPending + mobilePending;

  return (
    <div className="relative overflow-hidden rounded-xl border border-[#203750] bg-[#0B1728] p-5 shadow-2xl sm:p-6">
      {/* Subtle inner grid */}
      <div className="bg-tech-grid pointer-events-none absolute inset-0 opacity-45" aria-hidden="true" />

      {/* Top telemetry bar */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-b border-[#203750] pb-4">
        <div className="flex items-center gap-3">
          <span className="relative flex h-2.5 w-2.5">
            <span
              className={`animate-pulse-halo absolute inline-flex h-full w-full rounded-full ${
                online ? 'bg-[#36E0C0]' : 'bg-amber-400'
              }`}
            />
            <span
              className={`relative inline-flex h-2.5 w-2.5 rounded-full ${
                online ? 'bg-[#36E0C0]' : 'bg-amber-400'
              }`}
            />
          </span>
          <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#F4F8FC]">
            {syncingNow
              ? 'Synchronizing Pending Queue → Server'
              : online
                ? 'Network Available · Sync Paths Active'
                : 'Internet Unavailable · Local Writes Active'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleToggleNetwork}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 font-mono text-xs font-semibold transition ${
              online
                ? 'border-[#203750] bg-[#112238] text-[#35BFFF] hover:border-[#35BFFF]'
                : 'border-amber-400/50 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
            }`}
          >
            {online ? <WifiOnIcon className="h-3.5 w-3.5" /> : <WifiOffIcon className="h-3.5 w-3.5" />}
            <span>{online ? 'Drop Connectivity' : 'Restore Connectivity'}</span>
          </button>
        </div>
      </div>

      {/* Main Architecture Topology */}
      <div className="relative z-10 mt-6 grid items-center gap-5 lg:grid-cols-12">
        {/* Left: Application Devices + Local Databases */}
        <div className="min-w-0 space-y-4 lg:col-span-5">
          {/* Laptop Client + IndexedDB */}
          <motion.div
            layout
            className="rounded-lg border border-[#203750] bg-[#112238] p-4 transition-colors"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-md border border-[#203750] bg-[#07111F] text-[#35BFFF]">
                  <LaptopIcon className="h-4.5 w-4.5" />
                </span>
                <div>
                  <p className="font-display text-sm font-bold text-[#F4F8FC]">Laptop Web App</p>
                  <p className="font-mono text-[11px] text-[#9BAFC2]">
                    Local DB: IndexedDB (@offline-sync/web)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleLocalEdit('laptop')}
                className="cursor-pointer rounded border border-[#36E0C0]/40 bg-[#36E0C0]/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-[#36E0C0] transition hover:bg-[#36E0C0]/20"
              >
                + Write
              </button>
            </div>

            <div className="mt-3 flex items-center justify-between rounded border border-[#203750] bg-[#07111F] px-3 py-2 font-mono text-[11px]">
              <span className="text-[#9BAFC2]">Local Op Queue</span>
              <span className={laptopPending > 0 ? 'font-bold text-[#36E0C0]' : 'text-[#A2F5D8]'}>
                {laptopPending > 0
                  ? `${laptopPending} glowing packet${laptopPending > 1 ? 's' : ''}`
                  : 'Synced (0 pending)'}
              </span>
            </div>
          </motion.div>

          {/* Mobile Client + SQLite */}
          <motion.div
            layout
            className="rounded-lg border border-[#203750] bg-[#112238] p-4 transition-colors"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-md border border-[#203750] bg-[#07111F] text-[#36E0C0]">
                  <DevicePhoneIcon className="h-4.5 w-4.5" />
                </span>
                <div>
                  <p className="font-display text-sm font-bold text-[#F4F8FC]">Mobile App</p>
                  <p className="font-mono text-[11px] text-[#9BAFC2]">
                    Local DB: SQLite WAL (@offline-sync/sqlite)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleLocalEdit('mobile')}
                className="cursor-pointer rounded border border-[#35BFFF]/40 bg-[#35BFFF]/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-[#35BFFF] transition hover:bg-[#35BFFF]/20"
              >
                + Write
              </button>
            </div>

            <div className="mt-3 flex items-center justify-between rounded border border-[#203750] bg-[#07111F] px-3 py-2 font-mono text-[11px]">
              <span className="text-[#9BAFC2]">SQLite WAL Buffer</span>
              <span className={mobilePending > 0 ? 'font-bold text-[#35BFFF]' : 'text-[#A2F5D8]'}>
                {mobilePending > 0
                  ? `${mobilePending} glowing packet${mobilePending > 1 ? 's' : ''}`
                  : 'Synced (0 pending)'}
              </span>
            </div>
          </motion.div>
        </div>

        {/* Center: Network Conduits & Packet Stream */}
        <div className="flex min-w-0 flex-col items-center justify-center lg:col-span-3">
          {/* Vertical mobile/tablet conduit */}
          <div className="flex w-full flex-col items-center py-1 lg:hidden" aria-hidden="true">
            <svg viewBox="0 0 180 64" className="h-14 w-44">
              <line
                x1="90"
                y1="4"
                x2="90"
                y2="60"
                stroke={online ? '#35BFFF' : '#475569'}
                strokeWidth="2"
                className={online ? 'animate-dash-flow' : ''}
              />
              <rect
                x="30"
                y="20"
                width="120"
                height="24"
                rx="6"
                fill="#07111F"
                stroke={online ? '#36E0C0' : '#F59E0B'}
                strokeWidth="1.3"
              />
              <text
                x="90"
                y="35"
                textAnchor="middle"
                fontSize="9"
                fontFamily="JetBrains Mono, monospace"
                fontWeight="700"
                fill={online ? '#36E0C0' : '#FBBF24'}
              >
                {online ? 'HTTPS SYNC LINK' : 'LINK OFFLINE'}
              </text>
              {online && (
                <circle r="3.5" fill="#36E0C0">
                  <animateMotion dur="1.4s" repeatCount="indefinite" path="M 90 4 L 90 60" />
                </circle>
              )}
            </svg>
          </div>

          <svg viewBox="0 0 220 150" className="hidden h-36 w-full max-w-[220px] lg:block" aria-hidden="true">
            {/* Upper Laptop -> Server Path */}
            <path
              d="M 10 38 C 75 38, 135 66, 210 66"
              fill="none"
              stroke={online ? '#35BFFF' : '#475569'}
              strokeWidth="2"
              className={online ? 'animate-dash-flow' : ''}
              opacity={online ? 0.95 : 0.45}
            />
            {/* Lower Mobile -> Server Path */}
            <path
              d="M 10 112 C 75 112, 135 84, 210 84"
              fill="none"
              stroke={online ? '#36E0C0' : '#475569'}
              strokeWidth="2"
              className={online ? 'animate-dash-flow-reverse' : ''}
              opacity={online ? 0.95 : 0.45}
            />

            {/* Network gate badge */}
            <rect
              x="54"
              y="60"
              width="112"
              height="28"
              rx="6"
              fill="#07111F"
              stroke={online ? '#36E0C0' : '#F59E0B'}
              strokeWidth="1.3"
            />
            <text
              x="110"
              y="78"
              textAnchor="middle"
              fontSize="9.5"
              fontFamily="JetBrains Mono, monospace"
              fontWeight="700"
              fill={online ? '#36E0C0' : '#FBBF24'}
            >
              {online ? 'HTTPS SYNC LINK' : 'LINK OFFLINE'}
            </text>

            {/* Glowing animated packets when online */}
            {online && (
              <>
                <circle r="4.5" fill="#35BFFF">
                  <animateMotion dur="1.7s" repeatCount="indefinite" path="M 10 38 C 75 38, 135 66, 210 66" />
                </circle>
                <circle r="4.5" fill="#36E0C0">
                  <animateMotion
                    dur="2.1s"
                    repeatCount="indefinite"
                    path="M 210 84 C 135 84, 75 112, 10 112"
                  />
                </circle>
                <circle r="3" fill="#A2F5D8">
                  <animateMotion
                    dur="2.4s"
                    repeatCount="indefinite"
                    path="M 10 112 C 75 112, 135 84, 210 84"
                  />
                </circle>
              </>
            )}
          </svg>

          <div className="mt-1 rounded border border-[#203750] bg-[#07111F] px-2.5 py-1 font-mono text-[10px] text-[#9BAFC2]">
            {online ? 'POST /sync/push · GET /sync/pull' : `Buffering ${totalPending} local changes`}
          </div>
        </div>

        {/* Right: Self-Hosted Sync Server + PostgreSQL */}
        <div className="min-w-0 lg:col-span-4">
          <div className="rounded-lg border border-[#36E0C0]/40 bg-[#07111F] p-4">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-md border border-[#36E0C0]/40 bg-[#112238] text-[#36E0C0]">
                <DatabaseIcon className="h-5 w-5" />
              </span>
              <div>
                <p className="font-display text-sm font-bold text-[#F4F8FC]">Self-Hosted Sync Server</p>
                <p className="font-mono text-[11px] text-[#9BAFC2]">FastAPI + PostgreSQL (RLS)</p>
              </div>
            </div>

            <div className="mt-4 space-y-2 rounded-md border border-[#203750] bg-[#0B1728] p-3 font-mono text-[11px]">
              <div className="flex items-center justify-between">
                <span className="text-[#9BAFC2]">Scope Cursor</span>
                <span className="num-tabular font-bold text-[#35BFFF]">seq #{serverSeq}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#9BAFC2]">Idempotency</span>
                <span className="inline-flex items-center gap-1 text-[#A2F5D8]">
                  <CheckIcon className="h-3 w-3 text-[#36E0C0]" /> UUIDv7 opId
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#9BAFC2]">Conflict Engine</span>
                <span className="text-[#36E0C0]">Field-level</span>
              </div>
            </div>

            <div className="mt-3 space-y-1.5 border-t border-[#203750] pt-3">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#9BAFC2]">
                Packet Stream
              </p>
              {recentPackets.map((pkt) => (
                <div
                  key={pkt.id}
                  className="flex items-center justify-between rounded bg-[#112238] px-2.5 py-1.5 font-mono text-[10.5px]"
                >
                  <span className="text-[#35BFFF]">{pkt.id}</span>
                  <span className="truncate pl-2 text-[#F4F8FC]">{pkt.label}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
