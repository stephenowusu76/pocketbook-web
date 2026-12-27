import "./checks/checks.css";
import { runPhase0 } from "./checks/phase0";
import { Checks, render } from "./checks/runner";
import { runningVersion, watchForUpdates } from "./updates";

registerServiceWorker();

const checks = new Checks();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const runButton = $<HTMLButtonElement>("run");
const copyButton = $<HTMLButtonElement>("copy");
const summary = $("summary");

checks.onChange(() => {
  render(checks, $("results"));
  const statuses = [...checks.results.values()].map((r) => r.status);
  const count = (status: string) => statuses.filter((s) => s === status).length;
  summary.textContent = statuses.length
    ? `${count("pass")} passed, ${count("fail")} failed, ${count("warn")} warnings, ${count("waiting")} waiting for you`
    : "";
  copyButton.disabled = !checks.done;
});

runButton.addEventListener("click", async () => {
  runButton.disabled = true;
  try {
    const epubFile = $<HTMLInputElement>("epub-file").files?.[0];
    const pdfFile = $<HTMLInputElement>("pdf-file").files?.[0];
    const [epub, pdf] = await Promise.all([
      epubFile ?? sample("samples/alice-epub3.epub"),
      pdfFile ?? sample("samples/sample.pdf"),
    ]);
    await runPhase0(
      checks,
      { epub, epubName: epubFile?.name ?? "alice-epub3.epub", pdf, pdfName: pdfFile?.name ?? "sample.pdf" },
      { book: $("book-area"), hostile: $("hostile-area"), pdf: $("pdf-area") },
    );
  } finally {
    runButton.disabled = false;
    runButton.textContent = "Run again";
  }
});

copyButton.addEventListener("click", async () => {
  const report = checks.report();
  try {
    await navigator.clipboard.writeText(report);
    copyButton.textContent = "Copied";
  } catch {
    // Clipboard refused (no user activation or permission): show it to copy by hand.
    const area = document.createElement("textarea");
    area.value = report;
    area.rows = 12;
    area.className = "report";
    copyButton.after(area);
    area.select();
  }
});

// For the Playwright tests.
Object.assign(window, { __phase0: checks });

async function sample(path: string): Promise<Blob> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`couldn't load ${path}: HTTP ${response.status}`);
  return response.blob();
}

function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  const register = import.meta.env.DEV
    ? navigator.serviceWorker.register("/src/sw.ts", { type: "module", scope: "/" })
    : navigator.serviceWorker.register("./sw.js", { scope: "./" });
  register
    .then((registration) => {
      watchForUpdates(registration, showUpdateBanner);
      void showVersion();
      navigator.serviceWorker.addEventListener("controllerchange", () => void showVersion());
    })
    .catch((error) => console.error("service worker registration failed", error));
}

async function showVersion(): Promise<void> {
  const version = await runningVersion();
  document.getElementById("version")!.textContent = version ? `Version ${version}` : "";
}

function showUpdateBanner(apply: () => void): void {
  const banner = document.getElementById("update")!;
  banner.hidden = false;
  banner.querySelector("button")!.onclick = () => {
    banner.querySelector("button")!.disabled = true;
    apply();
  };
}
