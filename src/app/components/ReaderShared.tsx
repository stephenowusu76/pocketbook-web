// Pieces both readers (EPUB and PDF) share: the top bar, saving the position, the system theme.

import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { Location } from "../../engine/location";
import { updateBookPosition } from "../../storage/db";
import { routeHref } from "../router";
import { BackIcon } from "./Icons";

export function ReaderTopBar({ title, children }: { title: string; children?: ComponentChildren }) {
  return (
    <header class="reader-top">
      <a href={routeHref({ name: "library" })} class="reader-button reader-back" aria-label="Library">
        <BackIcon />
        <span>Library</span>
      </a>
      <h1 class="reader-title">{title}</h1>
      <div class="reader-actions">{children}</div>
    </header>
  );
}

/** Saves the reading position: deliberate jumps at once; page turns and scrolling half a second
 *  after they settle, but never more than 1.5 s after the first unsaved change (so steady
 *  movement can't put saving off); and anything unsaved when the page is hidden. (A save started
 *  as the page unloads isn't guaranteed to finish, hence not waiting on jumps.) */
export class PositionSaver {
  private pending: { location: Location; progression: number } | null = null;
  private pendingSince = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<unknown> = Promise.resolve();
  private readonly openedAt = Date.now();
  private readonly onHide = () => void this.flush();

  constructor(private readonly id: string) {
    addEventListener("pagehide", this.onHide);
    document.addEventListener("visibilitychange", this.onHide);
  }

  save(location: Location, progression: number, immediate = false): void {
    if (!this.pending) this.pendingSince = Date.now();
    this.pending = { location, progression };
    clearTimeout(this.timer);
    if (immediate) return void this.flush();
    const wait = Math.min(500, Math.max(0, 1500 - (Date.now() - this.pendingSince)));
    this.timer = setTimeout(() => void this.flush(), wait);
  }

  /** Writes any unsaved position now. Resolves once everything is saved. */
  flush(): Promise<unknown> {
    clearTimeout(this.timer);
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      this.saving = this.saving.then(() =>
        updateBookPosition(this.id, { location: pending.location, progression: pending.progression, lastOpenedAt: this.openedAt }).catch(
          (error) => console.error("couldn't save the reading position", error),
        ),
      );
    }
    return this.saving;
  }

  /** Stops listening (after the final flush). */
  dispose(): void {
    removeEventListener("pagehide", this.onHide);
    document.removeEventListener("visibilitychange", this.onHide);
  }
}

export function hostOf(href: string): string {
  try {
    return new URL(href).host || href;
  } catch {
    return href;
  }
}

export function useSystemDark(): boolean {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const onChange = () => setDark(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return dark;
}
