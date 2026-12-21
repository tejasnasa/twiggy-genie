export type LatLng = { lat: number; lng: number };

const EARTH_RADIUS_KM = 6371;

export function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function speedKmh(): number {
  const v = Number(process.env.ETA_SPEED_KMH ?? 20);
  return Number.isFinite(v) && v > 0 ? v : 20;
}

/** Travel time in whole minutes (ceil). */
export function travelMinutes(distanceKm: number, speed = speedKmh()): number {
  return Math.max(0, Math.ceil((distanceKm / speed) * 60));
}

/**
 * Delivery ETA = prep_minutes + travel minutes from restaurant to user.
 * (Dataset README: "Delivery ETA = prep_minutes + travel time from the
 * restaurant's lat/lng to the user's address.")
 */
export function computeEtaMinutes(params: {
  prepMinutes: number;
  from: LatLng;
  to: LatLng;
  speed?: number;
}): { etaMinutes: number; travelMinutes: number; distanceKm: number } {
  const distanceKm = haversineKm(params.from, params.to);
  const travel = travelMinutes(distanceKm, params.speed ?? speedKmh());
  return { etaMinutes: params.prepMinutes + travel, travelMinutes: travel, distanceKm };
}
