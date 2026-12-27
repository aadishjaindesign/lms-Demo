"use client";

import { useLiveStatus } from "@/lib/live";

// Shows that the page updates by itself (replaces manual refresh buttons)
export default function LiveBadge() {
  const live = useLiveStatus();
  return (
    <span
      role="status"
      title={live ? "This page updates automatically" : "Connection lost, trying again"}
      className="px-3 py-2 text-xs font-bold rounded-[8px] border border-white/10 bg-white/5 text-gray-300 flex items-center gap-2 whitespace-nowrap"
    >
      <span className={`w-2 h-2 rounded-full ${live ? "bg-emerald-400" : "bg-amber-400"}`} />
      {live ? "Live" : "Connecting…"}
    </span>
  );
}
