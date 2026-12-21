import { eq } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { addresses, cityCentroids, profiles, type Address, type Profile } from "@/lib/db/schema";
import type { LatLng } from "@/lib/domain/eta";
import { AppError } from "@/lib/errors";

export type UserContext = {
  userId: string;
  profile: Profile;
  address: Address | null;
  city: string;
  location: LatLng;
};

/** Load the profile + user location (default address, else city centroid). */
export async function loadUserContext(db: Database, userId: string): Promise<UserContext> {
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!profile) throw new AppError("USER_NOT_FOUND", "User profile not found", 404);

  let address: Address | null = null;
  if (profile.defaultAddressId) {
    const [a] = await db.select().from(addresses).where(eq(addresses.id, profile.defaultAddressId)).limit(1);
    address = a ?? null;
  }
  if (!address) {
    const [a] = await db.select().from(addresses).where(eq(addresses.userId, userId)).limit(1);
    address = a ?? null;
  }

  const centroids = await db.select().from(cityCentroids);
  const centroid = centroids.find((c) => c.city === profile.city) ?? centroids[0];
  if (!centroid) throw new AppError("CITY_DATA_MISSING", "City coordinates are not seeded", 500);

  const hasCoords =
    address && typeof address.lat === "number" && typeof address.lng === "number" && Number.isFinite(address.lat) && Number.isFinite(address.lng);
  const location: LatLng = hasCoords ? { lat: address!.lat as number, lng: address!.lng as number } : { lat: centroid.lat, lng: centroid.lng };

  return { userId, profile, address, city: profile.city, location };
}

export async function cityLocation(db: Database, city: string): Promise<LatLng | null> {
  const centroids = await db.select().from(cityCentroids);
  const c = centroids.find((x) => x.city.toLowerCase() === city.toLowerCase());
  return c ? { lat: c.lat, lng: c.lng } : null;
}
