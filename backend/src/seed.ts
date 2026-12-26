import { readFileSync } from "node:fs";
import { db } from "./db.ts";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), "utf8")) as any[];

const restaurants = load("restaurants").map(({ open_hours, is_open, price_band, ...r }) => ({
  ...r, openHours: open_hours, isOpen: is_open, priceBand: price_band,
}));
const dishes = load("dishes").map(({ restaurant_id, veg_type, jain_friendly, spice_level, prep_minutes, ...d }) => ({
  ...d, restaurantId: restaurant_id, vegType: veg_type, jainFriendly: jain_friendly, spiceLevel: spice_level, prepMinutes: prep_minutes,
}));

const r = await db.restaurant.createMany({ data: restaurants, skipDuplicates: true });
const d = await db.dish.createMany({ data: dishes, skipDuplicates: true });
console.log(`Added ${r.count} restaurants and ${d.count} dishes`);
await db.$disconnect();
