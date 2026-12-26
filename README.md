# Twiggy Genie

Commerce API and MCP server (the chat web app is not built yet).

## Local setup
In `backend/`: copy `.env.example` to `.env`, then run `npm install`, `npm run db:migrate -- --name init`, `npm run db:generate`, `npm run db:seed`, `npm test`, `npm run dev`.

## Test token and MCP
    POST /api/eval/token
    {"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}

Connect an MCP client (Streamable HTTP) to `/mcp` with the header `Authorization: Bearer <token>`.

## Deploy (Render + Neon)
Root directory `backend`; build `npm install && npm run deploy:build`; start `npm start`; environment variables `DATABASE_URL` and `JWT_SECRET` (32+ characters).

## AI usage log
Code written with help from Claude (architecture, backend, MCP server, tests).
