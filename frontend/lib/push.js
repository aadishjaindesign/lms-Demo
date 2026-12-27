// System notifications (shown by the phone/computer even when the LMS is closed) via Web Push.

import { fetchApi } from "@/lib/api";

const post = (path, body) =>
  fetchApi(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

/** "unsupported" | "default" (not asked yet) | "granted" | "denied" */
export const getPushPermission = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
    ? Notification.permission
    : "unsupported";

const decodeKey = (key) =>
  Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

const sameKey = (buffer, key) => {
  if (!buffer) return false;
  const current = new Uint8Array(buffer);
  return current.length === key.length && current.every((byte, i) => byte === key[i]);
};

/** Registers this device for the logged-in student. Permission must already be granted. */
export const syncPushSubscription = async () => {
  if (getPushPermission() !== "granted") return false;
  const res = await fetchApi("/student/push/key", { skipCache: true });
  if (!res.ok) return false;
  const key = decodeKey((await res.json()).publicKey);

  const { pushManager } = await Promise.race([
    navigator.serviceWorker.ready, // never settles if the service worker could not be installed
    new Promise((_, reject) => setTimeout(() => reject(new Error("Service worker not available")), 10000)),
  ]);
  let sub = await pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe(); // made for another server key: it could never receive anything
    sub = null;
  }
  sub ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return (await post("/student/push/subscribe", sub.toJSON())).ok;
};

/** Must be called from a click: browsers only show the permission question then. */
export const enablePush = async () => {
  if ((await Notification.requestPermission()) !== "granted") return false;
  return syncPushSubscription();
};

/** Call before logging out, so the next user of this device doesn't get this student's notifications. */
export const disablePush = async () => {
  try {
    if (getPushPermission() !== "granted") return;
    const registration = await navigator.serviceWorker.getRegistration();
    const sub = await registration?.pushManager.getSubscription();
    if (!sub) return;
    await post("/student/push/unsubscribe", { endpoint: sub.endpoint });
    await sub.unsubscribe();
  } catch (e) {
    console.warn("Could not turn off notifications for this device", e);
  }
};
