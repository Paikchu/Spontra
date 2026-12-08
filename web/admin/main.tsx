import { createRoot } from "react-dom/client";
import { BusinessViewAdmin, THEME_KEY } from "./business-view-admin";
import "@fontsource-variable/geist";
import "./admin-tailwind.css";
import "@/web/shared/styles/spontra-ui.css";
import "./report-admin.css";
import "./admin-theme.css";
try { if (localStorage.getItem(THEME_KEY) === "light") document.documentElement.classList.replace("dark", "light"); } catch { /* Private window: stay ink. */ }
createRoot(document.getElementById("root")!).render(<BusinessViewAdmin />);
