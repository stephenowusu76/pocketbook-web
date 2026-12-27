// A small list of named checks, shown on the page and exposed as `window.__phase0` for the
// Playwright tests.

export type Status = "running" | "pass" | "fail" | "warn" | "info" | "waiting";

export interface CheckResult {
  id: string;
  group: string;
  title: string;
  status: Status;
  detail: string;
}

type Listener = () => void;

export class Checks {
  readonly results = new Map<string, CheckResult>();
  private listeners = new Set<Listener>();
  done = false;

  onChange(listener: Listener): void {
    this.listeners.add(listener);
  }

  set(id: string, group: string, title: string, status: Status, detail = ""): void {
    this.results.set(id, { id, group, title, status, detail });
    this.emit();
  }

  update(id: string, status: Status, detail: string): void {
    const result = this.results.get(id);
    if (!result) return;
    this.results.set(id, { ...result, status, detail });
    this.emit();
  }

  /** Runs `body` as one check. A thrown error fails it; otherwise `body` returns its outcome. */
  async run(
    id: string,
    group: string,
    title: string,
    body: () => Promise<[Status, string]> | [Status, string],
  ): Promise<Status> {
    this.set(id, group, title, "running");
    try {
      const [status, detail] = await body();
      this.update(id, status, detail);
      return status;
    } catch (error) {
      this.update(id, "fail", describe(error));
      return "fail";
    }
  }

  clear(): void {
    this.results.clear();
    this.done = false;
    this.emit();
  }

  finish(): void {
    this.done = true;
    this.emit();
  }

  report(): string {
    const lines = [
      `PocketBook phase 0 checks — ${new Date().toISOString()}`,
      navigator.userAgent,
      `standalone: ${matchMedia("(display-mode: standalone)").matches || ("standalone" in navigator && (navigator as { standalone?: boolean }).standalone === true)}`,
      "",
    ];
    for (const r of this.results.values()) {
      lines.push(`[${r.status.toUpperCase()}] ${r.group} / ${r.title}${r.detail ? ` — ${r.detail}` : ""}`);
    }
    return lines.join("\n");
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

export function render(checks: Checks, list: HTMLElement): void {
  const groups = new Map<string, CheckResult[]>();
  for (const result of checks.results.values()) {
    const group = groups.get(result.group) ?? [];
    group.push(result);
    groups.set(result.group, group);
  }
  list.replaceChildren(
    ...[...groups].map(([name, results]) => {
      const section = document.createElement("section");
      const heading = document.createElement("h3");
      heading.textContent = name;
      section.append(heading);
      for (const r of results) {
        const row = document.createElement("div");
        row.className = "check";
        row.dataset.status = r.status;
        row.dataset.id = r.id;
        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = r.status;
        const text = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = r.title;
        const detail = document.createElement("p");
        detail.textContent = r.detail;
        text.append(title, detail);
        row.append(badge, text);
        section.append(row);
      }
      return section;
    }),
  );
}
