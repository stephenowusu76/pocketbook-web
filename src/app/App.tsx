import { LibraryIcon, SettingsIcon } from "./components/Icons";
import { useServiceWorker } from "./hooks";
import { routeHref, useRoute, type Route } from "./router";
import { Library } from "./screens/Library";
import { Reader } from "./screens/Reader";
import { Settings } from "./screens/Settings";

export function App() {
  const route = useRoute();
  const { version, update } = useServiceWorker();

  // Reading takes the whole screen: no tab bar.
  if (route.name === "read") {
    return (
      <>
        {update && <UpdateBanner apply={update} />}
        <Reader key={route.id} id={route.id} />
      </>
    );
  }

  return (
    <div class="app">
      {update && <UpdateBanner apply={update} />}
      <main class="screen" key={route.name}>
        {route.name === "library" ? <Library /> : <Settings version={version} />}
      </main>
      <TabBar current={route} />
    </div>
  );
}

function UpdateBanner({ apply }: { apply: () => void }) {
  return (
    <div class="update-banner" role="status">
      <span>A new version of PocketBook is ready.</span>
      <button
        type="button"
        class="button button-small"
        onClick={(event) => {
          (event.currentTarget as HTMLButtonElement).disabled = true;
          apply();
        }}
      >
        Update now
      </button>
    </div>
  );
}

const TABS = [
  { route: { name: "library" } as Route, label: "Library", Icon: LibraryIcon },
  { route: { name: "settings" } as Route, label: "Settings", Icon: SettingsIcon },
];

function TabBar({ current }: { current: Route }) {
  return (
    <nav class="tab-bar" aria-label="Sections">
      {TABS.map(({ route, label, Icon }) => {
        const selected = route.name === current.name;
        return (
          <a href={routeHref(route)} class="tab" aria-current={selected ? "page" : undefined}>
            <Icon filled={selected} />
            <span>{label}</span>
          </a>
        );
      })}
    </nav>
  );
}
