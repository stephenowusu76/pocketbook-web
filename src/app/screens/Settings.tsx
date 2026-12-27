import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { checkForUpdates, type UpdateCheck } from "../../shell/serviceWorker";
import { BackupSection } from "../components/BackupSection";
import { ChevronIcon } from "../components/Icons";
import { formatBytes, isStandalone, useStorageStatus } from "../hooks";

export function Settings({ version }: { version: string | null }) {
  return (
    <>
      <header class="screen-header">
        <h1>Settings</h1>
      </header>
      <AppSection version={version} />
      <StorageSection />
      <BackupSection />
      <Group title="Privacy">
        <div class="row row-text">
          <p>
            PocketBook works entirely on this device. Your books, reading positions and highlights are stored here and
            never sent anywhere.
          </p>
          <p class="muted">
            Once installed, it makes no network requests except to check this site for a newer version of the app.
          </p>
        </div>
      </Group>
      <Group title="Diagnostics">
        <a class="row row-link" href="checks.html" id="device-checks">
          <span>Device checks</span>
          <span class="row-value">
            <ChevronIcon />
          </span>
        </a>
      </Group>
    </>
  );
}

const UPDATE_MESSAGES: Record<UpdateCheck, string> = {
  upToDate: "PocketBook is up to date.",
  updateFound: "A new version is downloading. You'll be asked to update when it's ready.",
  offline: "Couldn't check: you're offline.",
  unavailable: "Updates aren't available in this browser.",
};

function AppSection({ version }: { version: string | null }) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<UpdateCheck | null>(null);
  return (
    <Group title="App">
      <div class="row">
        <span>Version</span>
        <span class="row-value mono" id="version">
          {version ?? "—"}
        </span>
      </div>
      <div class="row row-stack">
        <button
          type="button"
          class="button"
          id="check-updates"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            setResult(null);
            setResult(await checkForUpdates());
            setChecking(false);
          }}
        >
          {checking ? "Checking…" : "Check for updates"}
        </button>
        {result && (
          <p class="muted" role="status" id="update-result">
            {UPDATE_MESSAGES[result]}
          </p>
        )}
      </div>
    </Group>
  );
}

function StorageSection() {
  const { persisted, usage, quota, requestPersistence } = useStorageStatus();
  const standalone = isStandalone();
  return (
    <Group
      title="Storage"
      footer={
        persisted === false
          ? standalone
            ? "Safari may clear this app's data if the device runs low on space."
            : "In a browser tab, Safari may clear this app's data. Add PocketBook to your Home Screen (Share → Add to Home Screen) to keep it."
          : "Your books won't be removed to free up space."
      }
    >
      <div class="row">
        <span>Keep books when space is low</span>
        <span class="row-value" id="persisted">
          {persisted === null ? "—" : persisted ? "On" : "Off"}
        </span>
      </div>
      {persisted === false && (
        <div class="row row-stack">
          <button type="button" class="button button-secondary" onClick={() => void requestPersistence()}>
            Ask again
          </button>
        </div>
      )}
      <div class="row">
        <span>Used</span>
        <span class="row-value" id="usage">
          {usage === null ? "—" : quota ? `${formatBytes(usage)} of ${formatBytes(quota)}` : formatBytes(usage)}
        </span>
      </div>
    </Group>
  );
}

function Group({ title, footer, children }: { title: string; footer?: string; children: ComponentChildren }) {
  return (
    <section class="group" aria-label={title}>
      <h2 class="group-title">{title}</h2>
      <div class="group-body">{children}</div>
      {footer && <p class="group-footer">{footer}</p>}
    </section>
  );
}
