# Assets

The crunch-it logo: a rounded square in the brand blue `#338ced` with a bite out of one corner and a check mark.

| File | Use |
| --- | --- |
| `logo.svg` | The source. The README shows it; `apps/web/public/favicon.svg` is a copy that serves as the favicon and the mark in the web app. |
| `logo.png` | 512 × 512 PNG with a transparent background, for places that take no SVG (GitHub social preview, chat avatars, slides). |

`apps/web/public/apple-touch-icon.png` is the 180 × 180 home-screen icon for iOS, the mark on white.

Change `logo.svg` first, copy it to `apps/web/public/favicon.svg`, and render both PNGs again from it at their sizes, for example with the browser in Playwright.
