import { Request, Response, NextFunction } from "express";
import { z } from "zod";

import { HTTP_STATUS } from "../constants";

// ---------------------------------------------------------------------------
// Reusable validator: parse req.body against a schema, send 400 on failure.
// Returns true if validation passed, false if a 400 was already sent.
// ---------------------------------------------------------------------------
export function validateBody<T>(
  schema: z.ZodType<T>,
  req: Request,
  res: Response,
): req is Request & { body: T } {
  const result = schema.safeParse(req.body);
  if (result.success) {
    req.body = result.data;
    return true;
  }
  res.status(HTTP_STATUS.BAD_REQUEST).json({
    success: false,
    error: "Validation failed",
    details: result.error.issues.map((i) => ({
      path: i.path.join("."),
      message: i.message,
    })),
  });
  return false;
}

// ---------------------------------------------------------------------------
// Issue #295 — POST /footprint/diff request body schema
// ---------------------------------------------------------------------------
const FootprintSideSchema = z.object({
  readOnly: z.array(z.string()).max(1000),
  readWrite: z.array(z.string()).max(1000),
});

export const FootprintDiffBodySchema = z.object({
  before: FootprintSideSchema,
  after: FootprintSideSchema,
});

export type FootprintDiffBody = z.infer<typeof FootprintDiffBodySchema>;
