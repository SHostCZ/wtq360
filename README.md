# WTQ 360

Jednoduchá iOS PWA webová aplikace pro focení reálných **360° fotek přes gyroskop** s živým **AR tutoriálem** přímo na obrazovce a exportem do **2:1 equirectangular JPEGu (4096 × 2048)** s vloženými **GPano XMP metadaty** (které rozpoznají Google Fotky i 360° prohlížeče).

## Nasazení na Vercel (`wtq360.vercel.app`)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FSHostCZ%2Fwtq360&project-name=wtq360&repository-name=wtq360)

Nebo ve Vercel Dashboardu: **Add New → Project → Import `SHostCZ/wtq360` → Deploy** (Framework Preset: `Vite`, Output Directory: `dist`).

## Jak použít na iPhonu
1. Otevři `https://wtq360.vercel.app` v **Safari** na iPhonu.
2. Klepni na **Sdílet → Přidat na plochu** (ikona WTQ 360 se přidá na plochu).
3. Otevři **WTQ 360**, klepni na **Spustit 360° focení** a povol kameru + gyroskop.
4. Sleduj oranžové AR tečky a šipku — snímky se cvakají automaticky, jakmile kroužkem zamíříš na tečku.
5. Po dokončení se otevře interaktivní 360° náhled. Klepni na **Uložit do Apple Fotek → Uložit obrázek**. Pokud máš zapnuté zálohování do Google Fotek, automaticky se tam nahraje jako reálná 360° fotka.

## Lokální vývoj
```bash
npm install
npm run dev
npm test
npm run build
```
