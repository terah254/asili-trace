import { z } from 'zod';

/** Response body of `GET /health`. The Python ML service returns the same shape. */
export const healthResponseSchema = z.strictObject({
  status: z.literal('ok'),
  service: z.string().min(1),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
