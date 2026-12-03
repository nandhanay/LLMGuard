# LLMGuard Brand Assets

Processed transparent logo cutouts, derived favicons, and Open Graph image for LLMGuard.

## Asset Inventory & Usage

| File | Dimensions | Usage |
| --- | --- | --- |
| `logo.png` / `logo.webp` | `304x320` | 1x full logo in app sidebar (`32px` height), landing header (`36px`), footer (`28px`), login card (`72px`), and CTA (`120px`). |
| `logo@2x.png` / `logo@2x.webp` | `608x640` | 2x high-DPI srcset for the full logo. |
| `favicon.svg` | `64x64` viewBox | Derived simplified silhouette (shield, padlock, keyhole) in `#2C5A85` for browser tabs. |
| `favicon-32.png` | `32x32` | Fallback 32px PNG favicon. |
| `favicon-192.png` | `192x192` | PWA / Android launcher icon. |
| `favicon-512.png` | `512x512` | High-res launcher / manifest icon. |
| `apple-touch-icon.png` | `180x180` | iOS home screen icon on `#FAF9F7` page background with `24px` padding. |
| `og-image.png` | `1200x630` | Social share card on `#FAF9F7` with centered `220px` logo, wordmark, and tagline. |

## Usage Guidelines

- **Minimum size:** Do not render the full logo below `28px` height (`28px` footer, `32px` sidebar, `36px` landing header). At favicon sizes (`16px`–`32px`), use `favicon.svg` or `favicon-32.png` instead.
- **Dark backgrounds:** In dark mode (`#1A1918` / `#171615`), `src/components/Logo.jsx` automatically places the logo inside a `#F3F1EE` rounded tile (`8px` radius, `4px` padding at small sizes) so the dark navy shield strokes remain legible.
- **Artwork integrity:** Never recolor, stretch, or add drop shadows/glows to the full logo.

## Regenerating Assets

Source artwork: `frontend/src/assets/logo-source.png` (`1376x768`).

Using Python 3.11 with Pillow, NumPy, and SciPy:

```bash
# Flood-fill neutral checkerboard removal, 2px edge alpha matting,
# 4% padding crop, premultiplied Lanczos resizing to 320px/640px height,
# derived #2C5A85 silhouette favicons, and 1200x630 og-image.png.
```
