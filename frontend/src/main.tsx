import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";

try {
  localStorage.removeItem("iris_user");
  localStorage.removeItem("iris_token");
} catch {
  // The app uses cookies and can start when browser storage is blocked.
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
