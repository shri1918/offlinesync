'use client';

import { motion } from 'framer-motion';
import { useState } from 'react';
import {
  CheckIcon,
  DatabaseIcon,
  DevicePhoneIcon,
  LaptopIcon,
  LayersIcon,
  WifiOffIcon,
  WifiOnIcon,
} from './icons';

interface PendingOp {
  opId: string;
  kind: 'create' | 'update';
  summary: string;
}

let simCounter = 200;
function nextSimOpId(): string {
  simCounter += 1;
  return `0195b1-${simCounter.toString(16)}`;
}

export function InteractiveArchitecture() {
  const [online, setOnline] = useState(false);
  const [pendingOps, setPendingOps] = useState<PendingOp[]>([
    { opId: '0195b1-c8', kind: 'update', summary: 'tasks["t-12"].status = "done"' },
  ]);
  const [serverSeq, setServerSeq] = useState(88);
  const [connectedDeviceSeq, setConnectedDeviceSeq] = useState(88);
  const [syncStage, setSyncStage] = useState<'idle' | 'pushing' | 'pulling'>('idle');

  const enqueueLocalOp = (kind: 'create' | 'update') => {
    const op: PendingOp =
      kind === 'create'
        ? { opId: nextSimOpId(), kind: 'create', summary: 'tasks.create({ title: "Inspect pump" })' }
        : { opId: nextSimOpId(), kind: 'update', summary: 'tasks["t-14"].update({ priority: "high" })' };

    if (!online) {
      setPendingOps((prev) => [op, ...prev].slice(0, 4));
      return;
    }

    setSyncStage('pushing');
    setTimeout(() => {
      setServerSeq((s) => s + 1);
      setSyncStage('pulling');
      setTimeout(() => {
        setConnectedDeviceSeq((s) => s + 1);
        setSyncStage('idle');
      }, 450);
    }, 450);
  };

  const toggleConnectivity = () => {
    if (online) {
      setOnline(false);
      setSyncStage('idle');
      return;
    }

    setOnline(true);
    const count = pendingOps.length;
    if (count > 0) {
      setSyncStage('pushing');
      setTimeout(() => {
        setServerSeq((s) => s + count);
        setPendingOps([]);
        setSyncStage('pulling');
        setTimeout(() => {
          setConnectedDeviceSeq((s) => s + count);
          setSyncStage('idle');
        }, 550);
      }, 600);
    }
  };

  return (
    <div className="space-y-6">
      {/* Controls & Connectivity Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#203750] bg-[#0B1728] p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-lg border border-[#203750] bg-[#07111F] p-1">
            <button
              type="button"
              onClick={() => {
                if (!online) toggleConnectivity();
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3.5 py-1.5 font-mono text-xs font-semibold transition ${
                online ? 'bg-[#36E0C0] text-[#07111F]' : 'text-[#9BAFC2] hover:text-[#F4F8FC]'
              }`}
            >
              <WifiOnIcon className="h-3.5 w-3.5" />
              <span>Online</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (online) toggleConnectivity();
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3.5 py-1.5 font-mono text-xs font-semibold transition ${
                !online ? 'bg-amber-400 text-[#07111F]' : 'text-[#9BAFC2] hover:text-[#F4F8FC]'
              }`}
            >
              <WifiOffIcon className="h-3.5 w-3.5" />
              <span>Offline</span>
            </button>
          </div>

          <span className="font-mono text-xs text-[#9BAFC2]">
            {syncStage === 'pushing'
              ? 'Pushing queued ops → POST /sync/push...'
              : syncStage === 'pulling'
                ? 'Pulling updates → GET /sync/pull...'
                : online
                  ? 'Sync link active. Changes replicate to connected devices.'
                  : 'Sync paused. Local writes continue committing in 0ms.'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => enqueueLocalOp('create')}
            className="cursor-pointer rounded-md border border-[#36E0C0]/45 bg-[#36E0C0]/10 px-3 py-1.5 font-mono text-xs font-semibold text-[#36E0C0] transition hover:bg-[#36E0C0]/20"
          >
            + Local Create
          </button>
          <button
            type="button"
            onClick={() => enqueueLocalOp('update')}
            className="cursor-pointer rounded-md border border-[#35BFFF]/45 bg-[#35BFFF]/10 px-3 py-1.5 font-mono text-xs font-semibold text-[#35BFFF] transition hover:bg-[#35BFFF]/20"
          >
            + Local Update
          </button>
        </div>
      </div>

      {/* 5-Stage Interactive Pipeline Topology */}
      <div className="relative overflow-hidden rounded-xl border border-[#203750] bg-[#07111F] p-5 sm:p-7">
        <div className="bg-tech-grid pointer-events-none absolute inset-0 opacity-45" aria-hidden="true" />

        <div className="relative z-10 grid items-stretch gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {/* 1. Application Clients */}
          <div className="flex min-w-0 flex-col justify-between rounded-lg border border-[#203750] bg-[#0B1728] p-4">
            <div>
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-bold text-[#35BFFF]">01 / CLIENTS</span>
                <LaptopIcon className="h-4 w-4 text-[#35BFFF]" />
              </div>
              <h3 className="font-display mt-2 text-sm font-bold text-[#F4F8FC]">Application Clients</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9BAFC2]">
                React (<code className="text-[#A2F5D8]">@offline-sync/react</code>) & React Native (
                <code className="text-[#A2F5D8]">@offline-sync/react-native</code>) mutate locally without
                waiting on the network.
              </p>
            </div>
            <div className="mt-4 rounded border border-[#203750] bg-[#112238] px-2.5 py-1.5 font-mono text-[10.5px] text-[#36E0C0]">
              useOfflineMutation(&apos;tasks&apos;)
            </div>
          </div>

          {/* 2. Local Data / Storage */}
          <div className="flex min-w-0 flex-col justify-between rounded-lg border border-[#36E0C0]/40 bg-[#0B1728] p-4">
            <div>
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-bold text-[#36E0C0]">02 / STORAGE</span>
                <DatabaseIcon className="h-4 w-4 text-[#36E0C0]" />
              </div>
              <h3 className="font-display mt-2 text-sm font-bold text-[#F4F8FC]">Local Data / Storage</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9BAFC2]">
                Atomic commits to IndexedDB (
                <code className="text-[#A2F5D8]">durability: &apos;strict&apos;</code>) or SQLite WAL. Shadow
                + pending ops stored transactionally.
              </p>
            </div>
            <div className="mt-4 rounded border border-[#203750] bg-[#112238] px-2.5 py-1.5 font-mono text-[10.5px] text-[#A2F5D8]">
              Shadow + Pending Overlay
            </div>
          </div>

          {/* 3. Synchronization Layer */}
          <div className="flex min-w-0 flex-col justify-between rounded-lg border border-[#35BFFF]/45 bg-[#112238] p-4">
            <div>
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-bold text-[#35BFFF]">03 / SYNC LAYER</span>
                <LayersIcon className="h-4 w-4 text-[#35BFFF]" />
              </div>
              <h3 className="font-display mt-2 text-sm font-bold text-[#F4F8FC]">Synchronization Layer</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9BAFC2]">
                <code className="text-[#35BFFF]">@offline-sync/core</code> manages the UUIDv7 op queue, Web
                Locks tab leadership, retries, and conflict state.
              </p>
            </div>

            <div className="mt-4 space-y-1.5">
              <div className="flex items-center justify-between font-mono text-[10px] text-[#9BAFC2]">
                <span>Pending Queue</span>
                <span className={pendingOps.length > 0 ? 'font-bold text-amber-300' : 'text-[#36E0C0]'}>
                  {pendingOps.length} ops
                </span>
              </div>
              {pendingOps.length === 0 ? (
                <div className="rounded border border-[#203750] bg-[#07111F] px-2 py-1.5 font-mono text-[10px] text-[#A2F5D8]">
                  Queue empty — converged
                </div>
              ) : (
                pendingOps.slice(0, 2).map((op) => (
                  <motion.div
                    key={op.opId}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="truncate rounded border border-amber-400/35 bg-[#07111F] px-2 py-1 font-mono text-[10px] text-amber-200"
                  >
                    {op.opId}: {op.summary}
                  </motion.div>
                ))
              )}
            </div>
          </div>

          {/* 4. Self-Hosted Server */}
          <div
            className={`flex min-w-0 flex-col justify-between rounded-lg border p-4 transition-all ${
              online ? 'border-[#36E0C0]/55 bg-[#0B1728]' : 'border-[#203750] bg-[#0B1728]/70 opacity-70'
            }`}
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-bold text-[#36E0C0]">04 / SERVER</span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] font-bold ${
                    online ? 'bg-[#36E0C0]/20 text-[#36E0C0]' : 'bg-[#203750] text-[#9BAFC2]'
                  }`}
                >
                  {online ? 'REACHABLE' : 'PAUSED'}
                </span>
              </div>
              <h3 className="font-display mt-2 text-sm font-bold text-[#F4F8FC]">Self-Hosted Server</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9BAFC2]">
                FastAPI + PostgreSQL (<code className="text-[#A2F5D8]">offlinesync-server</code>) enforces
                RLS, sorted scope locks, idempotency, and field-level merges.
              </p>
            </div>
            <div className="mt-4 flex items-center justify-between rounded border border-[#203750] bg-[#07111F] px-2.5 py-1.5 font-mono text-[10.5px]">
              <span className="text-[#9BAFC2]">Server Seq</span>
              <span className="num-tabular font-bold text-[#35BFFF]">#{serverSeq}</span>
            </div>
          </div>

          {/* 5. Connected Devices */}
          <div
            className={`flex min-w-0 flex-col justify-between rounded-lg border p-4 transition-all sm:col-span-2 lg:col-span-1 ${
              online ? 'border-[#35BFFF]/45 bg-[#0B1728]' : 'border-[#203750] bg-[#0B1728]/70 opacity-70'
            }`}
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-bold text-[#35BFFF]">05 / PEERS</span>
                <DevicePhoneIcon className="h-4 w-4 text-[#35BFFF]" />
              </div>
              <h3 className="font-display mt-2 text-sm font-bold text-[#F4F8FC]">Connected Devices</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#9BAFC2]">
                Other tabs update via <code className="text-[#A2F5D8]">BroadcastChannel</code>; remote devices
                fetch latest-state changes via <code className="text-[#A2F5D8]">GET /sync/pull</code>.
              </p>
            </div>
            <div className="mt-4 flex items-center justify-between rounded border border-[#203750] bg-[#07111F] px-2.5 py-1.5 font-mono text-[10.5px]">
              <span className="inline-flex items-center gap-1 text-[#A2F5D8]">
                <CheckIcon className="h-3 w-3 text-[#36E0C0]" /> Cursor
              </span>
              <span className="num-tabular font-bold text-[#36E0C0]">seq #{connectedDeviceSeq}</span>
            </div>
          </div>
        </div>

        {/* Bottom animated directional conduit bar */}
        <div className="relative z-10 mt-6 rounded-lg border border-[#203750] bg-[#0B1728] p-3">
          <div className="flex flex-col gap-1.5 font-mono text-[11px] sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <span className="text-[#36E0C0]">
              Client ↔ Local DB ↔ Sync Core: <strong>Always Active (0ms)</strong>
            </span>
            <span className="hidden text-[#9BAFC2] sm:inline">|</span>
            <span className={online ? 'text-[#35BFFF]' : 'text-amber-300'}>
              Sync Core ↔ Self-Hosted Server ↔ Connected Devices:{' '}
              <strong>{online ? 'Streaming Push & Pull' : 'Suspended Until Reconnect'}</strong>
            </span>
          </div>

          <svg viewBox="0 0 800 22" className="mt-2 h-5 w-full" aria-hidden="true">
            {/* Always-active local segment */}
            <line
              x1="8"
              y1="11"
              x2="380"
              y2="11"
              stroke="#36E0C0"
              strokeWidth="2.5"
              className="animate-dash-flow"
            />
            <circle r="3.5" fill="#36E0C0">
              <animateMotion dur="1.4s" repeatCount="indefinite" path="M 8 11 L 380 11" />
            </circle>

            {/* Internet-dependent segment */}
            <line
              x1="400"
              y1="11"
              x2="792"
              y2="11"
              stroke={online ? '#35BFFF' : '#475569'}
              strokeWidth="2.5"
              strokeDasharray={online ? '6 6' : '3 6'}
              className={online ? 'animate-dash-flow' : ''}
            />
            {online && (
              <circle r="3.5" fill="#35BFFF">
                <animateMotion dur="1.5s" repeatCount="indefinite" path="M 400 11 L 792 11" />
              </circle>
            )}
          </svg>
        </div>
      </div>
    </div>
  );
}
