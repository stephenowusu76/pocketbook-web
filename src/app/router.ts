// Routes live in the URL's hash (`#/settings`), so every screen works from a static host and
// offline, with no server-side routing.

import { useEffect, useState } from "preact/hooks";

export type Route = { name: "library" } | { name: "settings" } | { name: "read"; id: string };

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, "").split(/[?#]/)[0];
  const [first, second] = path.split("/");
  if (first === "settings") return { name: "settings" };
  if (first === "read" && second) {
    try {
      return { name: "read", id: decodeURIComponent(second) };
    } catch {
      /* a malformed id: back to the library */
    }
  }
  return { name: "library" };
}

export function routeHref(route: Route): string {
  switch (route.name) {
    case "library":
      return "#/";
    case "settings":
      return "#/settings";
    case "read":
      return `#/read/${encodeURIComponent(route.id)}`;
  }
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
