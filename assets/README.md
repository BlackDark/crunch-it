# Assets

The crunch-it logo: a rounded square in the brand blue `#338ced` with a bite out of one corner and a check mark.

| File | Use |
| --- | --- |
| `logo.svg` | The source. The README shows it; `apps/web/public/favicon.svg` is a copy that serves as the favicon and the mark in the web app. |
| `logo.png` | 512 × 512 PNG with a transparent background, for places that take no SVG (GitHub social preview, chat avatars, slides). |
| `logo.webp` | The same image as lossless WebP, for places that take it. GitHub's social preview does not: it takes PNG, JPG or GIF only. |

`apps/web/public/apple-touch-icon.png` is the 180 × 180 home-screen icon for iOS, the mark on white.

To change the logo, edit `logo.svg` and copy it to `apps/web/public/favicon.svg`. Then render the PNGs again from it at their sizes, for example with the browser in Playwright. Reduce them to a 64-colour palette (the mark has few flat colours, so they stay sharp at a fifth of the size), and save `logo.webp` losslessly from `logo.png`.
