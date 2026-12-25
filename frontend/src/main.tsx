import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import "./board.css";
import "./institute.css";
import "./buttons.css";
import { loadLanguage } from "./language.tsx";
import { applyTheme, ErrorBoundary, storedTheme } from "./ui.tsx";

applyTheme(storedTheme());

try {
  localStorage.removeItem("iris_user");
  localStorage.removeItem("iris_token");
} catch {
  // The app uses cookies and can start when browser storage is blocked.
}

// Retire only Iris's legacy service worker/cache. The old version cached
// authenticated API responses, so upgraded browsers should forget it promptly.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.getRegistrations().then(async (registrations) => {
    for (const registration of registrations) {
      const worker = registration.active ?? registration.waiting ?? registration.installing;
      if (worker && new URL(worker.scriptURL).pathname === "/sw.js")
        await registration.unregister();
    }
  }).catch(() => {});
}
if ("caches" in window) caches.delete("iris-v1").catch(() => {});

// Without its word list Iris still opens, in English.
loadLanguage().catch(() => {}).then(() => createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary><App /></ErrorBoundary>
  </StrictMode>,
));
