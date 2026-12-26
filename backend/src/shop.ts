import { createHash } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { db } from "./db.ts";
import { HttpError, isSafe } from "./rules.ts";

const DELIVERY_FEE = 30, TAX_RATE = 0.05, HIGH_VALUE = 2000, TTL_MS = 5 * 60_000;
const quantity = z.int().min(1).max(20);

async function readCart(userId: string) {
  const [rows, profile] = await Promise.all([
    db.cartItem.findMany({ where: { userId }, include: { dish: { include: { restaurant: true } } }, orderBy: { dishId: "asc" } }),
    db.userProfile.findUniqueOrThrow({ where: { userId } }),
  ]);
  const items = rows.map(({ dish, quantity }) => ({
    dishId: dish.id, name: dish.name, price: dish.price, quantity, lineTotal: dish.price * quantity,
  }));
  const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
  const tax = Math.round(subtotal * TAX_RATE);
  const deliveryFee = items.length ? DELIVERY_FEE : 0;
  const r = rows[0]?.dish.restaurant;
  return {
    rows, profile,
    view: {
      restaurant: r ? { id: r.id, name: r.name, isOpen: r.isOpen } : null,
      items, subtotal, tax, deliveryFee, total: subtotal + tax + deliveryFee, budget: profile.defaultBudget,
    },
  };
}

// Every rule an order must pass, checked again at preview AND at placement.
async function checkout(userId: string, maxTotal?: number) {
  const { rows, profile, view } = await readCart(userId);
  if (!rows.length) throw new HttpError(409, "Cart is empty");
  if (!view.restaurant!.isOpen) throw new HttpError(409, "Restaurant is closed");
  if (rows.some((r) => !isSafe(r.dish, profile.diet, profile.allergens)))
    throw new HttpError(422, "Cart has a dish that breaks your diet or allergy rules");
  const limit = Math.min(maxTotal ?? Infinity, profile.defaultBudget ?? Infinity);
  if (view.total > limit) throw new HttpError(422, `Total ₹${view.total} is over your budget of ₹${limit}`);
  const hash = createHash("sha256").update(JSON.stringify([view.items, view.total, profile.address])).digest("hex");
  return { view, hash, address: profile.address };
}

// A cart change cancels any pending preview.
const invalidate = (userId: string) => db.confirmation.deleteMany({ where: { userId, usedAt: null } });

export const cart = Router();
cart.get("/", async (_req, res) => void res.json((await readCart(res.locals.userId)).view));

cart.post("/items", async (req, res) => {
  const userId: string = res.locals.userId;
  const body = z.strictObject({ dishId: z.string(), quantity: quantity.default(1) }).parse(req.body);
  const dish = await db.dish.findUnique({ where: { id: body.dishId }, include: { restaurant: true } });
  if (!dish) throw new HttpError(404, "Dish not found");
  if (!dish.restaurant.isOpen) throw new HttpError(409, "Restaurant is closed");
  const { rows, profile } = await readCart(userId);
  if (!isSafe(dish, profile.diet, profile.allergens)) throw new HttpError(422, "Dish breaks your diet or allergy rules");
  if (rows.some((r) => r.dish.restaurantId !== dish.restaurantId))
    throw new HttpError(409, "Cart holds another restaurant's dishes. Remove them first.");
  const next = (rows.find((r) => r.dishId === dish.id)?.quantity ?? 0) + body.quantity;
  if (next > 20) throw new HttpError(422, "Maximum 20 of one dish");
  await db.cartItem.upsert({
    where: { userId_dishId: { userId, dishId: dish.id } },
    create: { userId, dishId: dish.id, quantity: next },
    update: { quantity: next },
  });
  await invalidate(userId);
  res.status(201).json((await readCart(userId)).view);
});

cart.patch("/items/:id", async (req, res) => {
  const userId: string = res.locals.userId;
  const body = z.strictObject({ quantity }).parse(req.body);
  const { count } = await db.cartItem.updateMany({ where: { userId, dishId: String(req.params.id) }, data: body });
  if (!count) throw new HttpError(404, "Item not in cart");
  await invalidate(userId);
  res.json((await readCart(userId)).view);
});

cart.delete("/items/:id", async (req, res) => {
  const userId: string = res.locals.userId;
  const { count } = await db.cartItem.deleteMany({ where: { userId, dishId: String(req.params.id) } });
  if (!count) throw new HttpError(404, "Item not in cart");
  await invalidate(userId);
  res.json((await readCart(userId)).view);
});

// Simulator: status follows the clock, one step per minute, so it survives restarts.
const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const withStatus = <T extends { createdAt: Date; cancelledAt: Date | null }>(o: T) => ({
  ...o,
  status: o.cancelledAt ? "CANCELLED" : STEPS[Math.min(4, Math.floor((Date.now() - o.createdAt.getTime()) / 60_000))]!,
});

async function findOrder(id: string, userId: string) {
  const order = await db.order.findFirst({ where: { id, userId } });
  if (!order) throw new HttpError(404, "Order not found");
  return withStatus(order);
}

export const orders = Router();

orders.post("/preview", async (req, res) => {
  const userId: string = res.locals.userId;
  const { maxTotal } = z.strictObject({ maxTotal: z.number().positive().optional() }).parse(req.body ?? {});
  const { view, hash, address } = await checkout(userId, maxTotal);
  await invalidate(userId);
  const c = await db.confirmation.create({ data: { userId, cartHash: hash, expiresAt: new Date(Date.now() + TTL_MS) } });
  res.json({ ...view, address, confirmationId: c.id, expiresAt: c.expiresAt, needsExtraConfirmation: view.total > HIGH_VALUE });
});

orders.post("/", async (req, res) => {
  const userId: string = res.locals.userId;
  const body = z.strictObject({ confirmationId: z.string(), confirmHighValue: z.boolean().optional() }).parse(req.body);
  const pending = { id: body.confirmationId, userId, usedAt: null, expiresAt: { gt: new Date() } };
  const c = await db.confirmation.findFirst({ where: pending });
  if (!c) throw new HttpError(409, "Confirmation is invalid, expired or already used. Preview again.");
  const { view, hash } = await checkout(userId);
  if (hash !== c.cartHash) throw new HttpError(409, "Order details changed. Preview again.");
  if (view.total > HIGH_VALUE && !body.confirmHighValue)
    throw new HttpError(409, `Total is above ₹${HIGH_VALUE}. Ask the user again, then send confirmHighValue.`);
  const order = await db.$transaction(async (tx) => {
    // Only one request can claim the confirmation, which prevents duplicate orders.
    const claimed = await tx.confirmation.updateMany({ where: pending, data: { usedAt: new Date() } });
    if (!claimed.count) throw new HttpError(409, "Confirmation already used");
    await tx.cartItem.deleteMany({ where: { userId } });
    return tx.order.create({ data: { userId, restaurantId: view.restaurant!.id, items: view.items, total: view.total } });
  });
  res.status(201).json(withStatus(order));
});

orders.get("/", async (_req, res) => {
  const rows = await db.order.findMany({ where: { userId: res.locals.userId }, orderBy: { createdAt: "desc" }, take: 20 });
  res.json(rows.map(withStatus));
});

orders.get("/:id", async (req, res) => void res.json(await findOrder(String(req.params.id), res.locals.userId)));

orders.post("/:id/cancel", async (req, res) => {
  const order = await findOrder(String(req.params.id), res.locals.userId);
  if (!["PLACED", "ACCEPTED"].includes(order.status)) throw new HttpError(409, `Cannot cancel: order is ${order.status}`);
  const updated = await db.order.update({ where: { id: order.id }, data: { cancelledAt: new Date() } });
  res.json(withStatus(updated));
});
