import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { app } from "../src/app.ts";
import { db } from "../src/db.ts";

test("MCP client can order end to end", async (t) => {
  const server = app.listen(0);
  const root = `http://localhost:${(server.address() as { port: number }).port}`;
  const res = await fetch(`${root}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 1500 }),
  });
  const { token } = (await res.json()) as { token: string };
  const userId = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()).sub as string;
  const client = new Client({ name: "test", version: "1" });
  t.after(async () => {
    await client.close();
    await db.user.delete({ where: { id: userId } });
    await db.$disconnect();
    server.close();
  });
  assert.equal((await fetch(`${root}/mcp`, { method: "POST" })).status, 401);
  await client.connect(new StreamableHTTPClientTransport(new URL(`${root}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 13);
  const run = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as any;
  const ok = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await run(name, args);
    assert.ok(!r.isError, `${name}: ${r.content[0].text}`);
    return r.structuredContent;
  };

  await ok("search_restaurants", { maxPrice: 400 });
  await ok("get_menu", { restaurant_id: "R001" });
  await ok("add_to_cart", { dish_id: "D0001" });
  assert.ok((await run("place_order", { confirmation_id: "made-up" })).isError);
  const preview = await ok("preview_order");
  const order = await ok("place_order", { confirmation_id: preview.confirmationId });
  assert.equal((await ok("track_order", { order_id: order.id })).status, "PLACED");
  assert.equal((await ok("cancel_order", { order_id: order.id })).status, "CANCELLED");
});
