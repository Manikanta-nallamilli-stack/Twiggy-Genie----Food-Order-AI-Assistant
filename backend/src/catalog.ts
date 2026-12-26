import { Router } from "express";
import { z } from "zod";
import { db } from "./db.ts";
import { distanceKm, isSafe } from "./rules.ts";

const query = z.object({
  city: z.string().optional(),
  cuisine: z.string().optional(),
  q: z.string().optional(), // dish name
  veg: z.enum(["true", "false"]).optional(),
  maxPrice: z.coerce.number().positive().optional(),
  minSpice: z.coerce.number().int().min(1).max(5).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  maxEta: z.coerce.number().positive().optional(),
});

const profileOf = (userId: string) => db.userProfile.findUniqueOrThrow({ where: { userId } });
const same = (a: string) => ({ equals: a, mode: "insensitive" as const });

export const catalog = Router();

catalog.get("/", async (req, res) => {
  const f = query.parse(req.query);
  const profile = await profileOf(res.locals.userId);
  const city = f.city ?? profile.city ?? undefined;
  const rows = await db.restaurant.findMany({
    where: {
      city: city ? same(city) : undefined,
      cuisine: f.cuisine ? same(f.cuisine) : undefined,
      rating: { gte: f.minRating ?? 0 },
    },
    include: { dishes: true },
  });
  // No coordinates for the user yet, so assume the middle of the city.
  const all = await db.restaurant.findMany({ where: { city: city ? same(city) : undefined }, select: { lat: true, lng: true } });
  const mean = (k: "lat" | "lng") => all.reduce((s, r) => s + r[k], 0) / all.length;
  const home = { lat: mean("lat"), lng: mean("lng") };

  const results = rows.flatMap(({ dishes, description, lat, lng, ...r }) => {
    const travel = Math.ceil(distanceKm(home, { lat, lng }) * 3); // 20 km/h
    const matches = dishes
      .filter((d) =>
        isSafe(d, profile.diet, profile.allergens) &&
        (f.veg !== "true" || d.vegType === "veg") &&
        (!f.q || d.name.toLowerCase().includes(f.q.toLowerCase())) &&
        (!f.maxPrice || d.price <= f.maxPrice) &&
        (!f.minSpice || d.spiceLevel >= f.minSpice) &&
        (!f.maxEta || d.prepMinutes + travel <= f.maxEta))
      .sort((a, b) => b.rating - a.rating);
    if (!matches.length) return [];
    const etaMinutes = Math.min(...matches.map((d) => d.prepMinutes)) + travel;
    const topDishes = matches.slice(0, 3).map((d) => ({ id: d.id, name: d.name, price: d.price, etaMinutes: d.prepMinutes + travel }));
    return [{ ...r, etaMinutes, topDishes }];
  });
  results.sort((a, b) => Number(b.isOpen) - Number(a.isOpen) || b.rating - a.rating);
  res.json({ total: results.length, restaurants: results.slice(0, 10) });
});

catalog.get(["/:id", "/:id/menu"], async (req, res) => {
  const row = await db.restaurant.findUnique({
    where: { id: String(req.params.id) },
    include: { dishes: { orderBy: { id: "asc" } } },
  });
  if (!row) return void res.status(404).json({ error: "Restaurant not found" });
  const { dishes, description, ...restaurant } = row;
  if (!req.path.endsWith("/menu")) return void res.json(restaurant);
  const profile = await profileOf(res.locals.userId);
  const safe = dishes.filter((d) => isSafe(d, profile.diet, profile.allergens));
  res.json({
    restaurant,
    dishes: safe,
    hiddenByDietOrAllergy: dishes.length - safe.length,
    allergenNote: "Based on listed allergens only; cross-contamination is unknown.",
  });
});
