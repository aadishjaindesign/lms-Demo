"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { fetchApi } from "@/lib/api";
import { useLiveRefresh } from "@/lib/live";
import { enablePush, getPushPermission, syncPushSubscription } from "@/lib/push";
import { BellIcon } from "@/components/DashboardIcons";

const TOAST_MS = 6000;
const NotificationContext = createContext(null);

const timeAgo = (date) => {
  const minutes = Math.floor((Date.now() - new Date(date).getTime()) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(date).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
};

export function NotificationProvider({ children }) {
  const router = useRouter();
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [permission, setPermission] = useState("unsupported");
  const [enabling, setEnabling] = useState(false);
  const [pushError, setPushError] = useState("");
  const newestRef = useRef(null); // createdAt of the newest one seen, to detect new arrivals

  const load = useCallback(async () => {
    try {
      const res = await fetchApi("/student/notifications", { skipCache: true });
      if (!res.ok) return;
      const data = await res.json();
      setItems(data.items);
      setUnread(data.unread);
      const newest = data.items[0];
      const isNew = newestRef.current !== null && newest && newest.createdAt > newestRef.current && !newest.readAt;
      newestRef.current = newest?.createdAt || "";
      // With push on, the system notification already announces it
      if (isNew && getPushPermission() !== "granted") setToast(newest);
    } catch (e) {
      // offline: the next live update loads them
    }
  }, []);

  useEffect(() => {
    load();
    setPermission(getPushPermission());
    syncPushSubscription().catch((e) => console.warn("Push registration failed", e));
  }, [load]);
  useLiveRefresh(["notifications"], load);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const openPanel = () => {
    setOpen(true);
    setToast(null);
    if (unread > 0) {
      setUnread(0);
      fetchApi("/student/notifications/read", { method: "POST" }).catch(() => {});
    }
  };

  const openItem = (item) => {
    setOpen(false);
    setToast(null);
    router.push(item.url);
  };

  const handleEnable = async () => {
    setEnabling(true);
    setPushError("");
    try {
      const ok = await enablePush();
      if (!ok && getPushPermission() === "granted") setPushError("Could not turn on notifications. Please try again.");
    } catch (e) {
      console.warn("Push setup failed", e);
      setPushError("Could not turn on notifications. Please try again.");
    } finally {
      setPermission(getPushPermission());
      setEnabling(false);
    }
  };

  return (
    <NotificationContext.Provider value={{ unread, openPanel }}>
      {children}

      {toast && (
        <button
          onClick={() => openItem(toast)}
          role="status"
          className="fixed z-[70] top-[calc(env(safe-area-inset-top)+12px)] left-3 right-3 sm:left-auto sm:right-5 sm:w-96 text-left rounded-[12px] bg-[#1C1C1E] border border-white/15 shadow-2xl p-4 flex gap-3 text-white"
        >
          <BellIcon className="w-5 h-5 mt-0.5 text-[#ff6b6b] shrink-0" />
          <span className="min-w-0">
            <span className="block text-sm font-bold">{toast.title}</span>
            <span className="block text-xs text-gray-400 mt-0.5 break-words">{toast.body}</span>
          </span>
        </button>
      )}

      {open && (
        <div className="fixed inset-0 z-[70] bg-black/60" onClick={() => setOpen(false)}>
          <div
            role="dialog"
            aria-label="Notifications"
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-y-0 right-0 w-full sm:w-96 bg-[#121011] border-l border-white/10 shadow-2xl flex flex-col text-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <h2 className="text-lg font-bold">Notifications</h2>
              <button onClick={() => setOpen(false)} aria-label="Close" className="p-2 -mr-2 text-gray-400 hover:text-white">
                ✕
              </button>
            </div>

            {permission === "default" && (
              <div className="m-4 p-4 rounded-[10px] bg-white/5 border border-white/10">
                <p className="text-sm font-semibold">Get notified on this device</p>
                <p className="text-xs text-gray-400 mt-1">Know about new videos even when the app is closed.</p>
                <button
                  onClick={handleEnable}
                  disabled={enabling}
                  className="mt-3 px-4 py-2 rounded-[8px] bg-[#D71D3A] hover:brightness-110 text-xs font-bold disabled:opacity-60"
                >
                  {enabling ? "Turning on…" : "Turn on notifications"}
                </button>
              </div>
            )}
            {permission === "denied" && (
              <p className="m-4 text-xs text-gray-400">
                Notifications are blocked for this site. Allow them in your browser&apos;s site settings.
              </p>
            )}
            {pushError && <p className="mx-4 text-xs text-rose-400">{pushError}</p>}

            <div className="flex-1 overflow-y-auto">
              {items.length === 0 ? (
                <p className="py-16 text-center text-sm text-gray-500">No notifications yet</p>
              ) : (
                items.map((item) => (
                  <button
                    key={item._id}
                    onClick={() => openItem(item)}
                    className="w-full text-left px-5 py-3.5 border-b border-white/5 hover:bg-white/5 flex gap-3"
                  >
                    <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${item.readAt ? "bg-transparent" : "bg-[#ff4d4d]"}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold break-words">{item.title}</span>
                      <span className="block text-xs text-gray-400 mt-0.5 break-words">{item.body}</span>
                      <span className="block text-[11px] text-gray-500 mt-1">{timeAgo(item.createdAt)}</span>
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </NotificationContext.Provider>
  );
}

export function NotificationBell({ className = "" }) {
  const { unread, openPanel } = useContext(NotificationContext);
  return (
    <button
      onClick={openPanel}
      aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
      className={`relative w-9 h-9 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-gray-300 hover:text-white hover:bg-white/10 transition-colors shrink-0 ${className}`}
    >
      <BellIcon className="w-[18px] h-[18px]" />
      {unread > 0 && (
        <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#D71D3A] text-white text-[10px] font-bold flex items-center justify-center">
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </button>
  );
}
