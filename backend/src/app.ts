import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { db } from "./db.ts";
import { catalog } from "./catalog.ts";
import { mcpHandler } from "./mcp.ts";
import { cart, orders } from "./shop.ts";
import { HttpError } from "./rules.ts";

const secret = process.env.JWT_SECRET ?? "";
if (secret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters");

const password = z.string().min(8).max(72);
const email = z.email().transform((e) => e.toLowerCase());
const registerBody = z.strictObject({ name: z.string().trim().min(1).max(80), email, password });
const loginBody = z.strictObject({ email, password });
const profileBody = z.strictObject({
  address: z.string().trim().max(300).nullable(),
  diet: z.enum(["VEGETARIAN", "NON_VEGETARIAN", "JAIN", "EGGETARIAN"]),
  city: z.string().trim().min(1).max(60).nullable(),
  allergens: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(20),
  defaultBudget: z.int().positive().max(100000).nullable(),
}).partial();

const diets = { veg: "VEGETARIAN", jain: "JAIN", eggetarian: "EGGETARIAN", nonveg: "NON_VEGETARIAN" } as const;
const evalBody = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: profileBody.shape.allergens.unwrap(),
  city: z.string().trim().min(1).max(60),
  budget: z.number().positive().max(100000).transform(Math.floor),
});

const sign = (userId: string) => jwt.sign({ sub: userId }, secret, { expiresIn: "1d" });

const requireAuth: RequestHandler = (req, res, next) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
    const payload = jwt.verify(token, secret, { algorithms: ["HS256"] }) as { sub: string };
    res.locals.userId = payload.sub;
    next();
  } catch {
    res.status(401).json({ error: "Authentication required" });
  }
};

const me = (id: string) =>
  db.user.findUnique({ where: { id }, select: { id: true, name: true, email: true, profile: true } });

export const app = express();
app.use(express.json({ limit: "50kb" }));

// Required by the challenge tests: a fresh, password-less user per call.
app.post("/api/eval/token", async (req, res) => {
  const { diet, allergens, city, budget } = evalBody.parse(req.body);
  const user = await db.user.create({
    data: {
      name: "Eval user",
      email: `${randomUUID()}@eval.invalid`,
      passwordHash: "!", // never matches, so password login is impossible
      profile: { create: { diet: diets[diet], allergens, city, defaultBudget: budget } },
    },
  });
  res.status(201).json({ token: sign(user.id) });
});

app.post("/api/auth/register", async (req, res) => {
  const { name, email, password } = registerBody.parse(req.body);
  if (await db.user.findUnique({ where: { email } }))
    return void res.status(409).json({ error: "Email already registered" });
  const user = await db.user.create({
    data: { name, email, passwordHash: await bcrypt.hash(password, 12), profile: { create: {} } },
  });
  res.status(201).json({ token: sign(user.id), user: await me(user.id) });
});

app.post("/api/auth/login", async (req, res) => {
  const body = loginBody.parse(req.body);
  const user = await db.user.findUnique({ where: { email: body.email } });
  if (!user || !(await bcrypt.compare(body.password, user.passwordHash)))
    return void res.status(401).json({ error: "Invalid email or password" });
  res.json({ token: sign(user.id), user: await me(user.id) });
});

app.get("/api/auth/me", requireAuth, async (_req, res) => {
  const user = await me(res.locals.userId);
  if (!user) return void res.status(401).json({ error: "Account not found" });
  res.json(user);
});

app.patch("/api/profile", requireAuth, async (req, res) => {
  const data = profileBody.parse(req.body);
  res.json(await db.userProfile.update({ where: { userId: res.locals.userId }, data }));
});

app.use("/api/restaurants", requireAuth, catalog);

app.use("/api/cart", requireAuth, cart);
app.use("/api/orders", requireAuth, orders);

app.all("/mcp", requireAuth, mcpHandler);

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message });
  if (err instanceof z.ZodError) return void res.status(400).json({ error: "Invalid input", issues: err.issues });
  if (err.type === "entity.parse.failed") return void res.status(400).json({ error: "Malformed JSON" });
  if (err.code === "P2002") return void res.status(409).json({ error: "Already exists" });
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
};
app.use(onError);
