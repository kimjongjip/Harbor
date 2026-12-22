import express from "express";
import { z } from "zod";
import type { DayLog } from "./day-log.js";

export const dayQuery = z
  .object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() })
  .strict();

/** The page of the day; it is only read. */
export function createDayRouter(day: DayLog) {
  const router = express.Router();
  router.get("/", (req, res) => {
    res.json(day.view(dayQuery.parse(req.query).date));
  });
  return router;
}
