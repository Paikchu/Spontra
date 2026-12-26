function prefersLightTheme() {
  try {
    return localStorage.getItem("business-map-theme") === "light";
  } catch {
    return false;
  }
}

if (prefersLightTheme()) {
  document.documentElement.classList.replace("dark", "light");
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", "light");
}
