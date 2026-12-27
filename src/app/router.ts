// Routes live in the URL's hash (`#/settings`), so every screen works from a static host and
// offline, with no server-side routing.

import { useEffect, useState } from "preact/hooks";

export type Route = { name: "library" } | { name: "settings" };

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, "").split(/[?#]/)[0];
  switch (path) {
    case "settings":
      return { name: "settings" };
    default:
      return { name: "library" };
  }
}

export function routeHref(route: Route): string {
  return route.name === "library" ? "#/" : `#/${route.name}`;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(location.hash));
    addEventListener("hashchange", onChange);
    return () => removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
