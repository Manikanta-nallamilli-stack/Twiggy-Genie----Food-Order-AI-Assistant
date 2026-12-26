import type { Diet } from "./generated/prisma/client.ts";

// Guardrail used by search and menus (and later by the cart).
export function isSafe(dish: { vegType: string; jainFriendly: boolean; allergens: string[] }, diet: Diet, allergens: string[]) {
  if (dish.allergens.some((a) => allergens.includes(a.toLowerCase()))) return false;
  if (diet === "VEGETARIAN") return dish.vegType === "veg";
  if (diet === "JAIN") return dish.vegType === "veg" && dish.jainFriendly;
  if (diet === "EGGETARIAN") return dish.vegType !== "nonveg";
  return true;
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  return Math.hypot(x, (b.lat - a.lat) * rad) * 6371;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
