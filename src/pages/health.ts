import type { APIRoute } from "astro";
import { pool } from "../lib/postgres";

export const prerender = false;

export const GET: APIRoute = async () => {
  try {
    await pool.query("SELECT 1 FROM rsvps LIMIT 1");
    return new Response("ok");
  } catch {
    return new Response("Database unavailable", { status: 503 });
  }
};
