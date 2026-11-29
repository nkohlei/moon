# Lunar Atlas (`moon`)

Interactive 3D Moon explorer and 27K high-fidelity tiled lunar surface atlas built with Three.js and Vite.

Live: https://moon-woad-two.vercel.app

## Features

- **27K Tiled Lunar Surface** — High-resolution lunar imagery converted and tiled for crisp zoomable planetary rendering in WebGL.
- **Interactive 3D Globe** — Smooth orbital navigation powered by Three.js with Atlas Mode toggle.
- **Mission & Landing Site Markers** — Toggleable lunar mission landmarks and points of interest with interactive details.
- **Live Coordinate HUD** — Real-time latitude (`LAT`) and longitude (`LNG`) readout overlay with keyboard shortcuts (`H` for HUD, `M` for markers).
- **Mobile-Ready Controls** — Dedicated responsive bottom-sheet mission browser for touch devices.

## Tech Stack

| Layer | Technologies |
| --- | --- |
| 3D / WebGL | Three.js |
| Build & Dev | Vite, Vanilla JavaScript (ES Modules), CSS3 |
| Server / Assets | Express.js, Python (`src/convert_tif.py` for GeoTIFF tiling) |

## Local Development

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
npm start
```

## Author

Built and maintained by **Bilal Yılmaz** ([@nkohlei](https://github.com/nkohlei)).
