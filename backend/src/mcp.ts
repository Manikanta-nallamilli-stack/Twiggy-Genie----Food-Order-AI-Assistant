import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { RequestHandler } from "express";
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9-]+$/).max(40);
const qty = z.number().int().min(1).max(20);
const list = z.array(z.looseObject({}));
const searchOut = z.looseObject({ total: z.number(), restaurants: list });
const cartOut = z.looseObject({ items: list, subtotal: z.number(), tax: z.number(), deliveryFee: z.number(), total: z.number() });
const orderOut = z.looseObject({ id: z.string(), status: z.string(), total: z.number(), items: list });
const filters = {
  city: z.string().optional(), cuisine: z.string().optional(), veg: z.boolean().optional(),
  maxPrice: z.number().positive().optional().describe("Max price per dish in rupees"),
  minSpice: z.number().int().min(1).max(5).optional(), minRating: z.number().min(0).max(5).optional(),
  maxEta: z.number().positive().optional().describe("Max delivery time in minutes"),
};

type Call = [method: string, path: string, body?: object];
type Tool = [name: string, description: string, input: z.ZodRawShape, output: z.ZodType, request: (a: any) => Call];

const search = (a: object): Call => ["GET", `/restaurants?${new URLSearchParams(a as Record<string, string>)}`];

const tools: Tool[] = [
  ["search_restaurants", "Find restaurants with dishes that suit the user's diet and allergies.", filters, searchOut, search],
  ["search_dishes", "Find dishes by name, grouped by restaurant.", { ...filters, q: z.string().min(1) }, searchOut, search],
  ["get_restaurant_details", "Details of one restaurant.", { restaurant_id: id }, z.looseObject({ id: z.string(), name: z.string(), isOpen: z.boolean() }),
    (a) => ["GET", `/restaurants/${a.restaurant_id}`]],
  ["get_menu", "Menu of a restaurant, limited to dishes safe for this user.", { restaurant_id: id }, z.looseObject({ dishes: list, allergenNote: z.string() }),
    (a) => ["GET", `/restaurants/${a.restaurant_id}/menu`]],
  ["add_to_cart", "Add a dish to the cart.", { dish_id: id, quantity: qty.default(1) }, cartOut,
    (a) => ["POST", "/cart/items", { dishId: a.dish_id, quantity: a.quantity }]],
  ["update_cart_item", "Set the quantity of a dish already in the cart.", { dish_id: id, quantity: qty }, cartOut,
    (a) => ["PATCH", `/cart/items/${a.dish_id}`, { quantity: a.quantity }]],
  ["remove_from_cart", "Remove a dish from the cart.", { dish_id: id }, cartOut, (a) => ["DELETE", `/cart/items/${a.dish_id}`]],
  ["view_cart", "Show the cart and totals.", {}, cartOut, () => ["GET", "/cart"]],
  ["preview_order", "Price the order and get a confirmation_id (valid 5 minutes). Show the preview to the user and wait for a yes.",
    { max_total: z.number().positive().optional().describe("Budget the user stated for this order") },
    cartOut.extend({ confirmationId: z.string(), needsExtraConfirmation: z.boolean() }),
    (a) => ["POST", "/orders/preview", { maxTotal: a.max_total }]],
  ["place_order", "Place the order. Call only after the user has said yes to the preview.",
    { confirmation_id: id, confirm_high_value: z.boolean().optional().describe("True only after a second yes for orders above 2000 rupees") },
    orderOut, (a) => ["POST", "/orders", { confirmationId: a.confirmation_id, confirmHighValue: a.confirm_high_value }]],
  ["track_order", "Current status of an order.", { order_id: id }, orderOut, (a) => ["GET", `/orders/${a.order_id}`]],
  ["cancel_order", "Cancel an order that is not yet being prepared.", { order_id: id }, orderOut, (a) => ["POST", `/orders/${a.order_id}/cancel`]],
  ["get_user_profile", "The user's diet, allergies, city and budget.", {}, z.looseObject({ name: z.string() }), () => ["GET", "/auth/me"]],
];

// Stateless Streamable HTTP: every request gets its own server, bound to that user's token.
export const mcpHandler: RequestHandler = async (req, res) => {
  if (req.method !== "POST") return void res.status(405).json({ error: "Use POST" });
  const base = `http://127.0.0.1:${req.socket.localPort}/api`;
  const authorization = req.headers.authorization!;
  const server = new McpServer({ name: "twiggy", version: "1.0.0" });

  for (const [name, description, input, output, request] of tools) {
    server.registerTool(name, { description, inputSchema: z.strictObject(input), outputSchema: output as any }, async (args: any) => {
      const [method, path, body] = request(args);
      const reply = await fetch(base + path, {
        method,
        headers: { authorization, "content-type": "application/json" },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await reply.json()) as Record<string, unknown>;
      const content = [{ type: "text" as const, text: JSON.stringify(data) }];
      return reply.ok ? { content, structuredContent: data } : { content, isError: true };
    });
  }

  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
};
