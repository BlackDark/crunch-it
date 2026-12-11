import { createSignal } from "solid-js";

/** What the user picked; `system` follows the device's colour scheme. */
export type ThemeChoice = "system" | "dark" | "light";
const key = "crunch-it.theme";
const media = window.matchMedia("(prefers-color-scheme: dark)");

function stored(): ThemeChoice {
  try {
    const value = localStorage.getItem(key);
    return value === "dark" || value === "light" ? value : "system";
  } catch {
    return "system";
  }
}

const [choice, setChoice] = createSignal<ThemeChoice>(stored());
const [systemDark, setSystemDark] = createSignal(media.matches);

/** The theme choice on this device: the system's unless the user picked one. */
export { choice as themeChoice };

/** The colour theme in effect. */
export const theme = () => {
  const picked = choice();
  return picked === "system" ? (systemDark() ? "dark" : "light") : picked;
};

function apply(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", dark ? "#0b0b0c" : "#f6f6f7");
}

media.addEventListener("change", (event) => {
  setSystemDark(event.matches);
  if (choice() === "system") apply(event.matches);
});

export function setTheme(next: ThemeChoice) {
  try {
    if (next === "system") localStorage.removeItem(key);
    else localStorage.setItem(key, next);
  } catch {
    // Storage may be off; the theme still applies until the page reloads.
  }
  setChoice(next);
  apply(next === "system" ? media.matches : next === "dark");
}

/** A theme CSS variable's current value, for canvas drawing. */
export const token = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
