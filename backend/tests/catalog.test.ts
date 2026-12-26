import test from "node:test";
import assert from "node:assert/strict";
import { app } from "../src/app.ts";
import { db } from "../src/db.ts";

test("search and menu respect diet, allergens and city (needs seeded data)", async (t) => {
  const server = app.listen(0);
  const base = `http://localhost:${(server.address() as { port: number }).port}/api`;
  const res = await fetch(`${base}/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
  });
  const { token } = (await res.json()) as { token: string };
  t.after(async () => {
    await db.user.deleteMany({ where: { email: { endsWith: "@eval.invalid" } } });
    await db.$disconnect();
    server.close();
  });
  const get = async (path: string) =>
    (await (await fetch(base + path, { headers: { authorization: `Bearer ${token}` } })).json()) as any;

  const found = await get("/restaurants?maxPrice=300&maxEta=30&minSpice=4");
  assert.ok(found.total > 0);
  for (const r of found.restaurants) {
    assert.equal(r.city, "Bengaluru");
    assert.equal(r.description, undefined);
    for (const d of r.topDishes) assert.ok(d.price <= 300 && d.etaMinutes <= 30);
  }
  const menu = await get("/restaurants/R001/menu");
  assert.ok(menu.dishes.length > 0);
  for (const d of menu.dishes) assert.ok(d.vegType === "veg" && !d.allergens.includes("peanut"));
});
