import test from "node:test";
import assert from "node:assert/strict";
import { app } from "../src/app.ts";
import { db } from "../src/db.ts";

test("cart, guardrails and ordering (needs seeded data)", async (t) => {
  const server = app.listen(0);
  const base = `http://localhost:${(server.address() as { port: number }).port}/api`;
  const ids: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
    server.close();
  });
  const call = async (method: string, path: string, token?: string, body?: object) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const newUser = async (budget = 5000) => {
    const { body } = await call("POST", "/eval/token", undefined, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget });
    ids.push((await call("GET", "/auth/me", body.token)).body.id);
    return body.token as string;
  };
  const a = await newUser(), b = await newUser();
  const veg = await db.dish.findFirstOrThrow({ where: { vegType: "veg", restaurant: { isOpen: true }, NOT: { allergens: { has: "peanut" } } } });
  const meat = await db.dish.findFirstOrThrow({ where: { vegType: "nonveg", restaurant: { isOpen: true } } });
  const closed = await db.dish.findFirst({ where: { restaurant: { isOpen: false } } });
  const add = (dishId: string, quantity = 1) => call("POST", "/cart/items", a, { dishId, quantity });
  const preview = async () => (await call("POST", "/orders/preview", a, {})).body;
  const place = (confirmationId: string, token = a) => call("POST", "/orders", token, { confirmationId });

  assert.equal((await add(meat.id)).status, 422);
  if (closed) assert.equal((await add(closed.id)).status, 409);
  assert.equal((await add(veg.id)).status, 201);
  assert.equal((await call("POST", "/orders/preview", a, { maxTotal: 1 })).status, 422);

  const stale = await preview();
  await add(veg.id);
  assert.equal((await place(stale.confirmationId)).status, 409);

  const old = await preview();
  await db.confirmation.update({ where: { id: old.confirmationId }, data: { expiresAt: new Date(0) } });
  assert.equal((await place(old.confirmationId)).status, 409);

  const good = await preview();
  assert.equal((await place(good.confirmationId, b)).status, 409);
  const both = await Promise.all([place(good.confirmationId), place(good.confirmationId)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  const order = both.find((r) => r.status === 201)!.body;
  assert.equal(order.status, "PLACED");
  assert.equal((await call("GET", `/orders/${order.id}`, b)).status, 404);
  assert.equal((await call("POST", `/orders/${order.id}/cancel`, a)).body.status, "CANCELLED");

  await add(veg.id, 20);
  const big = await preview();
  if (big.needsExtraConfirmation) assert.equal((await place(big.confirmationId)).status, 409);
});
