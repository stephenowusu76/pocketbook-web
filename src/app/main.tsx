import { render } from "preact";
import { App } from "./App";
import "./app.css";

render(<App />, document.getElementById("app")!);

// Ask the browser to keep this app's data when space is low. Safari grants it to Home Screen
// apps; in a browser tab it's usually refused, quietly. Settings shows which.
void navigator.storage?.persisted?.().then((persisted) => {
  if (!persisted) void navigator.storage.persist?.();
});
