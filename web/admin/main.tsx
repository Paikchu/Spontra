import { createRoot } from "react-dom/client";
import { BusinessViewAdmin } from "./business-view-admin";
import { readPreference, THEME_KEY } from "./preferences";
import "./admin-tailwind.css";
import "@/web/shared/styles/spontra-ui.css";
import "./report-admin.css";
import "./admin-theme.css";

if (readPreference(THEME_KEY) === "light") {
  document.documentElement.classList.replace("dark", "light");
}
createRoot(document.getElementById("root")!).render(<BusinessViewAdmin />);
