/**
 * Global Earth Observer Location Gazetteer & Live Worldwide Geocoding Search.
 *
 * Provides:
 *   1. Instant zero-latency search across 115+ Turkish cities/districts, world capitals,
 *      and premier astronomical observatories across both hemispheres (diacritic-insensitive).
 *   2. Live worldwide geocoding via Open-Meteo Geocoding API (free, CORS-enabled, includes elevation!)
 *      with OpenStreetMap Nominatim fallback so users can observe the Moon from ANY city, town,
 *      village, or observatory on Earth.
 *
 * @typedef {{
 *   id: string,
 *   name: string,
 *   region?: string,
 *   country: string,
 *   lat: number,
 *   lon: number,
 *   elevM: number,
 *   source?: 'local' | 'api'
 * }} WorldLocation
 */

/** @type {WorldLocation[]} */
export const CURATED_LOCATIONS = [
  // --- Türkiye (Şehirler & Gözlemevleri) ---
  { id: 'istanbul', name: 'İstanbul', region: 'Marmara', country: 'Türkiye', lat: 41.0082, lon: 28.9784, elevM: 40 },
  { id: 'ankara', name: 'Ankara', region: 'İç Anadolu', country: 'Türkiye', lat: 39.9334, lon: 32.8597, elevM: 890 },
  { id: 'izmir', name: 'İzmir', region: 'Ege', country: 'Türkiye', lat: 38.4237, lon: 27.1428, elevM: 25 },
  { id: 'tug', name: 'TUG Bakırlıtepe Gözlemevi', region: 'Antalya', country: 'Türkiye', lat: 36.8242, lon: 30.3356, elevM: 2500 },
  { id: 'dag', name: 'DAG Doğu Anadolu Gözlemevi', region: 'Erzurum', country: 'Türkiye', lat: 39.7808, lon: 41.2275, elevM: 3170 },
  { id: 'antalya', name: 'Antalya', region: 'Akdeniz', country: 'Türkiye', lat: 36.8969, lon: 30.7133, elevM: 30 },
  { id: 'bursa', name: 'Bursa', region: 'Marmara', country: 'Türkiye', lat: 40.1885, lon: 29.061, elevM: 155 },
  { id: 'adana', name: 'Adana', region: 'Akdeniz', country: 'Türkiye', lat: 37.0, lon: 35.3213, elevM: 23 },
  { id: 'konya', name: 'Konya', region: 'İç Anadolu', country: 'Türkiye', lat: 37.8746, lon: 32.4932, elevM: 1016 },
  { id: 'gaziantep', name: 'Gaziantep', region: 'Güneydoğu', country: 'Türkiye', lat: 37.0662, lon: 37.3833, elevM: 850 },
  { id: 'kayseri', name: 'Kayseri', region: 'İç Anadolu', country: 'Türkiye', lat: 38.7312, lon: 35.4787, elevM: 1054 },
  { id: 'eskisehir', name: 'Eskişehir', region: 'İç Anadolu', country: 'Türkiye', lat: 39.7767, lon: 30.5206, elevM: 792 },
  { id: 'trabzon', name: 'Trabzon', region: 'Karadeniz', country: 'Türkiye', lat: 41.0027, lon: 39.7168, elevM: 39 },
  { id: 'samsun', name: 'Samsun', region: 'Karadeniz', country: 'Türkiye', lat: 41.2867, lon: 36.33, elevM: 4 },
  { id: 'erzurum', name: 'Erzurum', region: 'Doğu Anadolu', country: 'Türkiye', lat: 39.9043, lon: 41.2679, elevM: 1900 },
  { id: 'van', name: 'Van', region: 'Doğu Anadolu', country: 'Türkiye', lat: 38.4942, lon: 43.38, elevM: 1725 },
  { id: 'diyarbakir', name: 'Diyarbakır', region: 'Güneydoğu', country: 'Türkiye', lat: 37.9144, lon: 40.2306, elevM: 675 },
  { id: 'sanliurfa', name: 'Şanlıurfa', region: 'Güneydoğu', country: 'Türkiye', lat: 37.1674, lon: 38.7955, elevM: 518 },
  { id: 'mersin', name: 'Mersin', region: 'Akdeniz', country: 'Türkiye', lat: 36.8121, lon: 34.6415, elevM: 10 },
  { id: 'mugla', name: 'Muğla', region: 'Ege', country: 'Türkiye', lat: 37.2153, lon: 28.3636, elevM: 660 },
  { id: 'bodrum', name: 'Bodrum', region: 'Muğla', country: 'Türkiye', lat: 37.0344, lon: 27.4305, elevM: 15 },
  { id: 'fethiye', name: 'Fethiye', region: 'Muğla', country: 'Türkiye', lat: 36.622, lon: 29.1164, elevM: 10 },
  { id: 'kapadokya', name: 'Kapadokya (Göreme)', region: 'Nevşehir', country: 'Türkiye', lat: 38.6431, lon: 34.8289, elevM: 1120 },
  { id: 'canakkale', name: 'Çanakkale', region: 'Marmara', country: 'Türkiye', lat: 40.1553, lon: 26.4142, elevM: 6 },
  { id: 'kocaeli', name: 'Kocaeli (İzmit)', region: 'Marmara', country: 'Türkiye', lat: 40.7654, lon: 29.9408, elevM: 100 },
  { id: 'sakarya', name: 'Sakarya', region: 'Marmara', country: 'Türkiye', lat: 40.7569, lon: 30.3783, elevM: 31 },
  { id: 'denizli', name: 'Denizli', region: 'Ege', country: 'Türkiye', lat: 37.7765, lon: 29.0864, elevM: 354 },
  { id: 'hatay', name: 'Hatay (Antakya)', region: 'Akdeniz', country: 'Türkiye', lat: 36.2023, lon: 36.1613, elevM: 85 },
  { id: 'malatya', name: 'Malatya', region: 'Doğu Anadolu', country: 'Türkiye', lat: 38.3552, lon: 38.3095, elevM: 954 },
  { id: 'sivas', name: 'Sivas', region: 'İç Anadolu', country: 'Türkiye', lat: 39.7477, lon: 37.0179, elevM: 1285 },
  { id: 'balikesir', name: 'Balıkesir', region: 'Marmara', country: 'Türkiye', lat: 39.6484, lon: 27.8826, elevM: 145 },
  { id: 'edirne', name: 'Edirne', region: 'Marmara', country: 'Türkiye', lat: 41.6771, lon: 26.5557, elevM: 42 },
  { id: 'rize', name: 'Rize', region: 'Karadeniz', country: 'Türkiye', lat: 41.0201, lon: 40.5234, elevM: 10 },
  { id: 'mardin', name: 'Mardin', region: 'Güneydoğu', country: 'Türkiye', lat: 37.3212, lon: 40.7245, elevM: 1083 },
  { id: 'kars', name: 'Kars', region: 'Doğu Anadolu', country: 'Türkiye', lat: 40.6013, lon: 43.0975, elevM: 1768 },

  // --- Premier World Observatories ---
  { id: 'paranal', name: 'Paranal Observatory (ESO)', region: 'Atacama', country: 'Chile', lat: -24.6272, lon: -70.4042, elevM: 2635 },
  { id: 'alma', name: 'ALMA / Chajnantor', region: 'Atacama', country: 'Chile', lat: -23.0234, lon: -67.7538, elevM: 5058 },
  { id: 'maunakea', name: 'Mauna Kea Observatory', region: 'Hawaii', country: 'USA', lat: 19.8207, lon: -155.4681, elevM: 4205 },
  { id: 'lapalma', name: 'Roque de los Muchachos', region: 'La Palma', country: 'Spain', lat: 28.7606, lon: -17.8947, elevM: 2396 },
  { id: 'palomar', name: 'Palomar Observatory', region: 'California', country: 'USA', lat: 33.3563, lon: -116.865, elevM: 1712 },
  { id: 'kittpeak', name: 'Kitt Peak Observatory', region: 'Arizona', country: 'USA', lat: 31.9583, lon: -111.5967, elevM: 2096 },
  { id: 'siding', name: 'Siding Spring Observatory', region: 'NSW', country: 'Australia', lat: -31.277, lon: 149.0661, elevM: 1165 },
  { id: 'sutherland', name: 'SALT / Sutherland Obs.', region: 'Northern Cape', country: 'South Africa', lat: -32.376, lon: 20.8107, elevM: 1798 },
  { id: 'picdumidi', name: 'Pic du Midi Observatory', region: 'Pyrenees', country: 'France', lat: 42.9364, lon: 0.1428, elevM: 2877 },
  { id: 'greenwich', name: 'Greenwich Observatory', region: 'London', country: 'United Kingdom', lat: 51.4769, lon: -0.0005, elevM: 46 },

  // --- Europe ---
  { id: 'london', name: 'London', region: 'England', country: 'United Kingdom', lat: 51.5074, lon: -0.1278, elevM: 11 },
  { id: 'paris', name: 'Paris', region: 'Île-de-France', country: 'France', lat: 48.8566, lon: 2.3522, elevM: 35 },
  { id: 'berlin', name: 'Berlin', region: 'Berlin', country: 'Germany', lat: 52.52, lon: 13.405, elevM: 34 },
  { id: 'munich', name: 'Munich (Münih)', region: 'Bavaria', country: 'Germany', lat: 48.1351, lon: 11.582, elevM: 519 },
  { id: 'madrid', name: 'Madrid', region: 'Madrid', country: 'Spain', lat: 40.4168, lon: -3.7038, elevM: 667 },
  { id: 'barcelona', name: 'Barcelona', region: 'Catalonia', country: 'Spain', lat: 41.3874, lon: 2.1686, elevM: 12 },
  { id: 'rome', name: 'Rome (Roma)', region: 'Lazio', country: 'Italy', lat: 41.9028, lon: 12.4964, elevM: 21 },
  { id: 'milan', name: 'Milan (Milano)', region: 'Lombardy', country: 'Italy', lat: 45.4642, lon: 9.19, elevM: 122 },
  { id: 'amsterdam', name: 'Amsterdam', region: 'North Holland', country: 'Netherlands', lat: 52.3676, lon: 4.9041, elevM: 2 },
  { id: 'vienna', name: 'Vienna (Viyana)', region: 'Vienna', country: 'Austria', lat: 48.2082, lon: 16.3738, elevM: 171 },
  { id: 'zurich', name: 'Zurich (Zürih)', region: 'Zurich', country: 'Switzerland', lat: 47.3769, lon: 8.5417, elevM: 408 },
  { id: 'prague', name: 'Prague (Prag)', region: 'Bohemia', country: 'Czechia', lat: 50.0755, lon: 14.4378, elevM: 235 },
  { id: 'warsaw', name: 'Warsaw (Varşova)', region: 'Masovia', country: 'Poland', lat: 52.2297, lon: 21.0122, elevM: 100 },
  { id: 'athens', name: 'Athens (Atina)', region: 'Attica', country: 'Greece', lat: 37.9838, lon: 23.7275, elevM: 70 },
  { id: 'stockholm', name: 'Stockholm', region: 'Stockholm', country: 'Sweden', lat: 59.3293, lon: 18.0686, elevM: 28 },
  { id: 'oslo', name: 'Oslo', region: 'Oslo', country: 'Norway', lat: 59.9139, lon: 10.7522, elevM: 23 },
  { id: 'tromso', name: 'Tromsø (Arctic)', region: 'Troms', country: 'Norway', lat: 69.6492, lon: 18.9553, elevM: 10 },
  { id: 'reykjavik', name: 'Reykjavík', region: 'Capital', country: 'Iceland', lat: 64.1466, lon: -21.9426, elevM: 14 },
  { id: 'lisbon', name: 'Lisbon (Lizbon)', region: 'Lisbon', country: 'Portugal', lat: 38.7223, lon: -9.1393, elevM: 2 },
  { id: 'moscow', name: 'Moscow (Moskova)', region: 'Central', country: 'Russia', lat: 55.7558, lon: 37.6173, elevM: 156 },
  { id: 'baku', name: 'Baku (Bakü)', region: 'Absheron', country: 'Azerbaijan', lat: 40.4093, lon: 49.8671, elevM: 28 },
  { id: 'kyiv', name: 'Kyiv', region: 'Kyiv', country: 'Ukraine', lat: 50.4501, lon: 30.5234, elevM: 179 },

  // --- Americas ---
  { id: 'newyork', name: 'New York', region: 'NY', country: 'USA', lat: 40.7128, lon: -74.006, elevM: 15 },
  { id: 'losangeles', name: 'Los Angeles', region: 'CA', country: 'USA', lat: 34.0522, lon: -118.2437, elevM: 89 },
  { id: 'sanfrancisco', name: 'San Francisco', region: 'CA', country: 'USA', lat: 37.7749, lon: -122.4194, elevM: 16 },
  { id: 'chicago', name: 'Chicago', region: 'IL', country: 'USA', lat: 41.8781, lon: -87.6298, elevM: 181 },
  { id: 'houston', name: 'Houston (NASA JSC)', region: 'TX', country: 'USA', lat: 29.7604, lon: -95.3698, elevM: 15 },
  { id: 'cape', name: 'Cape Canaveral (NASA KSC)', region: 'FL', country: 'USA', lat: 28.5729, lon: -80.649, elevM: 3 },
  { id: 'miami', name: 'Miami', region: 'FL', country: 'USA', lat: 25.7617, lon: -80.1918, elevM: 2 },
  { id: 'anchorage', name: 'Anchorage', region: 'Alaska', country: 'USA', lat: 61.2181, lon: -149.9003, elevM: 31 },
  { id: 'toronto', name: 'Toronto', region: 'Ontario', country: 'Canada', lat: 43.6532, lon: -79.3832, elevM: 76 },
  { id: 'vancouver', name: 'Vancouver', region: 'BC', country: 'Canada', lat: 49.2827, lon: -123.1207, elevM: 2 },
  { id: 'mexicocity', name: 'Mexico City', region: 'CDMX', country: 'Mexico', lat: 19.4326, lon: -99.1332, elevM: 2240 },
  { id: 'bogota', name: 'Bogotá', region: 'Andes', country: 'Colombia', lat: 4.711, lon: -74.0721, elevM: 2640 },
  { id: 'lima', name: 'Lima', region: 'Lima', country: 'Peru', lat: -12.0464, lon: -77.0428, elevM: 154 },
  { id: 'santiago', name: 'Santiago', region: 'Metropolitan', country: 'Chile', lat: -33.4489, lon: -70.6693, elevM: 570 },
  { id: 'buenosaires', name: 'Buenos Aires', region: 'Pampas', country: 'Argentina', lat: -34.6037, lon: -58.3816, elevM: 25 },
  { id: 'ushuaia', name: 'Ushuaia (Patagonia)', region: 'Tierra del Fuego', country: 'Argentina', lat: -54.8019, lon: -68.303, elevM: 23 },
  { id: 'rio', name: 'Rio de Janeiro', region: 'RJ', country: 'Brazil', lat: -22.9068, lon: -43.1729, elevM: 11 },
  { id: 'saopaulo', name: 'São Paulo', region: 'SP', country: 'Brazil', lat: -23.5505, lon: -46.6333, elevM: 760 },

  // --- Middle East & Africa ---
  { id: 'cairo', name: 'Cairo (Kahire)', region: 'Egypt', country: 'Egypt', lat: 30.0444, lon: 31.2357, elevM: 23 },
  { id: 'dubai', name: 'Dubai', region: 'UAE', country: 'UAE', lat: 25.2048, lon: 55.2708, elevM: 5 },
  { id: 'riyadh', name: 'Riyadh (Riyad)', region: 'Najd', country: 'Saudi Arabia', lat: 24.7136, lon: 46.6753, elevM: 612 },
  { id: 'mecca', name: 'Mecca (Mekke)', region: 'Hejaz', country: 'Saudi Arabia', lat: 21.4225, lon: 39.8262, elevM: 277 },
  { id: 'tehran', name: 'Tehran (Tahran)', region: 'Tehran', country: 'Iran', lat: 35.6892, lon: 51.389, elevM: 1189 },
  { id: 'casablanca', name: 'Casablanca', region: 'Morocco', country: 'Morocco', lat: 33.5731, lon: -7.5898, elevM: 27 },
  { id: 'nairobi', name: 'Nairobi', region: 'Rift Valley', country: 'Kenya', lat: -1.2921, lon: 36.8219, elevM: 1795 },
  { id: 'capetown', name: 'Cape Town', region: 'Western Cape', country: 'South Africa', lat: -33.9249, lon: 18.4241, elevM: 25 },
  { id: 'lagos', name: 'Lagos', region: 'Lagos', country: 'Nigeria', lat: 6.5244, lon: 3.3792, elevM: 41 },

  // --- Asia & Oceania ---
  { id: 'tokyo', name: 'Tokyo', region: 'Kanto', country: 'Japan', lat: 35.6762, lon: 139.6503, elevM: 40 },
  { id: 'osaka', name: 'Osaka', region: 'Kansai', country: 'Japan', lat: 34.6937, lon: 135.5023, elevM: 12 },
  { id: 'seoul', name: 'Seoul (Seul)', region: 'Sudogwon', country: 'South Korea', lat: 37.5665, lon: 126.978, elevM: 38 },
  { id: 'beijing', name: 'Beijing (Pekin)', region: 'North China', country: 'China', lat: 39.9042, lon: 116.4074, elevM: 43 },
  { id: 'shanghai', name: 'Shanghai (Şanghay)', region: 'East China', country: 'China', lat: 31.2304, lon: 121.4737, elevM: 4 },
  { id: 'hongkong', name: 'Hong Kong', region: 'South China', country: 'China', lat: 22.3193, lon: 114.1694, elevM: 32 },
  { id: 'taipei', name: 'Taipei', region: 'Taiwan', country: 'Taiwan', lat: 25.033, lon: 121.5654, elevM: 10 },
  { id: 'singapore', name: 'Singapore (Singapur)', region: 'Equator', country: 'Singapore', lat: 1.3521, lon: 103.8198, elevM: 15 },
  { id: 'bangkok', name: 'Bangkok', region: 'Central', country: 'Thailand', lat: 13.7563, lon: 100.5018, elevM: 2 },
  { id: 'jakarta', name: 'Jakarta', region: 'Java', country: 'Indonesia', lat: -6.2088, lon: 106.8456, elevM: 8 },
  { id: 'delhi', name: 'New Delhi (Yeni Delhi)', region: 'Delhi', country: 'India', lat: 28.6139, lon: 77.209, elevM: 216 },
  { id: 'mumbai', name: 'Mumbai', region: 'Maharashtra', country: 'India', lat: 19.076, lon: 72.8777, elevM: 14 },
  { id: 'almaty', name: 'Almaty', region: 'Kazakhstan', country: 'Kazakhstan', lat: 43.222, lon: 76.8512, elevM: 800 },
  { id: 'tashkent', name: 'Tashkent (Taşkent)', region: 'Uzbekistan', country: 'Uzbekistan', lat: 41.2995, lon: 69.2401, elevM: 455 },
  { id: 'sydney', name: 'Sydney (Sidney)', region: 'NSW', country: 'Australia', lat: -33.8688, lon: 151.2093, elevM: 25 },
  { id: 'melbourne', name: 'Melbourne', region: 'Victoria', country: 'Australia', lat: -37.8136, lon: 144.9631, elevM: 31 },
  { id: 'perth', name: 'Perth', region: 'WA', country: 'Australia', lat: -31.9505, lon: 115.8605, elevM: 15 },
  { id: 'auckland', name: 'Auckland', region: 'North Island', country: 'New Zealand', lat: -36.8485, lon: 174.7633, elevM: 26 },
  { id: 'mcmurdo', name: 'McMurdo Station (Antarctica)', region: 'Ross Island', country: 'Antarctica', lat: -77.8419, lon: 166.6863, elevM: 10 },
];

/** Normalizes Turkish & international diacritics for forgiving instant search */
export function normalizeQuery(str) {
  return String(str || '')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .replace(/ı/g, 'i')
    .replace(/Ğ/g, 'g')
    .replace(/ğ/g, 'g')
    .replace(/Ü/g, 'u')
    .replace(/ü/g, 'u')
    .replace(/Ş/g, 's')
    .replace(/ş/g, 's')
    .replace(/Ö/g, 'o')
    .replace(/ö/g, 'o')
    .replace(/Ç/g, 'c')
    .replace(/ç/g, 'c')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Instant local search across the curated gazetteer.
 * @param {string} query
 * @param {number} [limit=8]
 * @returns {WorldLocation[]}
 */
export function searchLocalLocations(query, limit = 8) {
  const q = normalizeQuery(query);
  if (!q) {
    // Default featured mix (Turkey + Global Observatories + Southern Hemisphere)
    return CURATED_LOCATIONS.filter((l) =>
      ['istanbul', 'ankara', 'izmir', 'tug', 'dag', 'paranal', 'maunakea', 'tokyo', 'newyork', 'sydney'].includes(l.id)
    ).slice(0, limit);
  }

  const scored = [];
  for (const loc of CURATED_LOCATIONS) {
    const nName = normalizeQuery(loc.name);
    const nReg = normalizeQuery(loc.region || '');
    const nCty = normalizeQuery(loc.country || '');
    let score = 0;
    if (nName === q) score = 120;
    else if (nName.startsWith(q)) score = 95;
    else if (nName.includes(q)) score = 70;
    else if (nReg.startsWith(q) || nCty.startsWith(q)) score = 50;
    else if (nReg.includes(q) || nCty.includes(q)) score = 35;

    if (score > 0) {
      scored.push({ loc: { ...loc, source: 'local' }, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.loc);
}

const apiCache = new Map();

/**
 * Live worldwide geocoding search (any city, district, town, mountain, or observatory on Earth).
 * Uses Open-Meteo Geocoding API (includes elevation!) with Nominatim fallback.
 *
 * @param {string} query
 * @param {string} [lang='tr']
 * @param {AbortSignal} [signal]
 * @returns {Promise<WorldLocation[]>}
 */
export async function searchWorldwideLocations(query, lang = 'tr', signal = undefined) {
  const trimmed = String(query || '').trim();
  if (trimmed.length < 2) return [];

  const cacheKey = `${lang}:${normalizeQuery(trimmed)}`;
  if (apiCache.has(cacheKey)) return apiCache.get(cacheKey);

  // 1. Primary: Open-Meteo Geocoding API (fast, free, CORS *, exact elevation meters!)
  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=8&language=${lang === 'tr' ? 'tr' : 'en'}&format=json`;
    const res = await fetch(url, { signal });
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.results) && data.results.length > 0) {
        const mapped = data.results.map((r) => ({
          id: `om_${r.id}`,
          name: r.name,
          region: r.admin1 || r.admin2 || '',
          country: r.country || r.country_code || '',
          lat: Number(r.latitude),
          lon: Number(r.longitude),
          elevM: Number.isFinite(r.elevation) ? Math.round(r.elevation) : 50,
          source: 'api',
        }));
        apiCache.set(cacheKey, mapped);
        return mapped;
      }
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return [];
  }

  // 2. Fallback: OpenStreetMap Nominatim
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=6&accept-language=${lang === 'tr' ? 'tr' : 'en'}&q=${encodeURIComponent(trimmed)}`;
    const res = await fetch(url, { signal });
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list) && list.length > 0) {
        const mapped = list.map((r, i) => {
          const parts = String(r.display_name || '').split(',').map((s) => s.trim());
          return {
            id: `nom_${r.place_id || i}`,
            name: parts[0] || trimmed,
            region: parts.length > 2 ? parts[1] : '',
            country: parts[parts.length - 1] || '',
            lat: Number(r.lat),
            lon: Number(r.lon),
            elevM: 50,
            source: 'api',
          };
        });
        apiCache.set(cacheKey, mapped);
        return mapped;
      }
    }
  } catch {
    // Offline or aborted -> rely gracefully on local gazetteer
  }

  return [];
}
