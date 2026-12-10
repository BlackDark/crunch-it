import { createSignal } from "solid-js";

export type Theme = "dark" | "light";
const key = "crunch-it.theme";

const [theme, setThemeSignal] = createSignal<Theme>(
  document.documentElement.classList.contains("dark") ? "dark" : "light",
);

/** The colour theme: dark unless the user chose light on this device. */
export { theme };

export function setTheme(next: Theme) {
  document.documentElement.classList.toggle("dark", next === "dark");
  try {
    if (next === "light") localStorage.setItem(key, "light");
    else localStorage.removeItem(key);
  } catch {
    // Storage may be off; the theme still applies until the page reloads.
  }
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", next === "dark" ? "#0b0b0c" : "#f6f6f7");
  setThemeSignal(next);
}

/** A theme CSS variable's current value, for canvas drawing. */
export const token = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
