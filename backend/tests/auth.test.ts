import test from "node:test";
import assert from "node:assert/strict";
import { app } from "../src/app.ts";
import { db } from "../src/db.ts";

test("register, login, me and profile", async (t) => {
  const server = app.listen(0);
  const base = `http://localhost:${(server.address() as { port: number }).port}/api`;
  const email = `test-${Date.now()}@example.com`;
  t.after(async () => {
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
    server.close();
  });
  const call = (method: string, path: string, body?: object, token?: string) =>
    fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
  const creds = { email, password: "password123" };

  const reg = await call("POST", "/auth/register", { name: "Asha", ...creds });
  assert.equal(reg.status, 201);
  assert.ok(!(await reg.text()).includes("passwordHash"));
  assert.equal((await call("POST", "/auth/register", { name: "Asha", ...creds })).status, 409);
  assert.equal((await call("POST", "/auth/login", { ...creds, password: "wrongpass1" })).status, 401);

  const { token } = (await (await call("POST", "/auth/login", creds)).json()) as { token: string };
  assert.equal((await call("GET", "/auth/me")).status, 401);
  assert.equal((await call("GET", "/auth/me", undefined, token)).status, 200);

  const profile = await call("PATCH", "/profile", { diet: "JAIN", allergens: ["Peanut"] }, token);
  assert.deepEqual(((await profile.json()) as { allergens: string[] }).allergens, ["peanut"]);
  assert.equal((await call("PATCH", "/profile", { userId: "x" }, token)).status, 400);

  const res = await call("POST", "/eval/token", { diet: "eggetarian", allergens: ["Peanut"], city: "Test City", budget: 500 });
  assert.equal(res.status, 201);
  const evalToken = ((await res.json()) as { token: string }).token;
  const user = (await (await call("GET", "/auth/me", undefined, evalToken)).json()) as {
    id: string; profile: { diet: string; allergens: string[] };
  };
  assert.equal(user.profile.diet, "EGGETARIAN");
  assert.deepEqual(user.profile.allergens, ["peanut"]);
  await db.user.delete({ where: { id: user.id } });
});
