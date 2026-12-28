import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./lib/console-capture";
import "./index.css";

// Normalize ``/index.html`` → ``/`` before react-router-dom mounts.
//
// Some deep-link / share-link entrypoints land the player on
// ``.../index.html`` instead of ``.../``. React Router's
// ``BrowserRouter`` matches against the FULL pathname, and the app's
// routes are configured against ``/`` (post-basename strip), so
// ``index.html`` left in the URL falls through to the catch-all
// (NotFoundPage in apps that have one, or simply renders nothing in
// apps that don't). Rewriting via ``history.replaceState`` preserves
// whatever query string and hash the user navigated with (the MAAF
// island gateway authenticates via cookies/headers and doesn't put
// anything in the URL itself, but user-supplied deep-link params
// ride through unmodified) and avoids a network round-trip.
if (window.location.pathname.endsWith("/index.html")) {
  const newPath = window.location.pathname.replace(/\/index\.html$/, "/");
  window.history.replaceState(
    null,
    "",
    newPath + window.location.search + window.location.hash,
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
