/**
 * Vercel serverless entry point.
 *
 * Serves the MemoryBridge Express backend under /api/* on the SAME origin as
 * the Vite frontend. Keeping the API same-origin means the httpOnly refresh
 * cookie (mb_refresh_token, SameSite=Strict) stays first-party, so there are no
 * CORS or third-party-cookie problems.
 *
 * The backend is compiled to CommonJS (backend/dist) during the Vercel build;
 * createApp() returns an Express application, which is itself a valid
 * (req, res) request handler that @vercel/node can invoke directly.
 */
import { createApp } from '../backend/dist/app.js';

const app = createApp();

export default app;
