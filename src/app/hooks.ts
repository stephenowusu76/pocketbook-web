import { useCallback, useEffect, useState } from "preact/hooks";
import { registerServiceWorker, runningVersion } from "../shell/serviceWorker";

/** Registers the service worker once. `update` is set when a new version is ready to switch to. */
export function useServiceWorker(): { version: string | null; update: (() => void) | null } {
  const [version, setVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<(() => void) | null>(null);
  useEffect(() => {
    const refresh = () => void runningVersion().then(setVersion);
    void registerServiceWorker((apply) => setUpdate(() => apply)).then(refresh);
    navigator.serviceWorker?.addEventListener("controllerchange", refresh);
    return () => navigator.serviceWorker?.removeEventListener("controllerchange", refresh);
  }, []);
  return { version, update };
}

export interface StorageStatus {
  /** Whether the browser has promised not to clear this app's data when space is low. */
  persisted: boolean | null;
  usage: number | null;
  quota: number | null;
}

export function useStorageStatus(): StorageStatus & { refresh: () => void; requestPersistence: () => Promise<void> } {
  const [status, setStatus] = useState<StorageStatus>({ persisted: null, usage: null, quota: null });
  const refresh = useCallback(() => {
    void (async () => {
      const persisted = (await navigator.storage?.persisted?.()) ?? null;
      const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
      setStatus({ persisted, usage: estimate?.usage ?? null, quota: estimate?.quota ?? null });
    })();
  }, []);
  const requestPersistence = useCallback(async () => {
    await navigator.storage?.persist?.();
    refresh();
  }, [refresh]);
  useEffect(refresh, [refresh]);
  return { ...status, refresh, requestPersistence };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** True when running as an installed app (from the Home Screen), not in a browser tab. */
export function isStandalone(): boolean {
  return matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}
