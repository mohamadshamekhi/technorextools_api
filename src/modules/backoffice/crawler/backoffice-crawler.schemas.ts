import { z } from 'zod';

const objectIdSchema = z.string().length(24, 'شناسه باید ۲۴ کاراکتر باشد');

export const VALID_SCHEDULES = [
  'every_30m',
  'every_1h',
  'every_6h',
  'every_12h',
  'every_24h',
] as const;

export const createCrawlerJobSchema = z.object({
  name: z.string().trim().min(1).max(80),
  schedule: z.enum(VALID_SCHEDULES),
  isActive: z.boolean().default(true),
});
export type CreateCrawlerJobInput = z.infer<typeof createCrawlerJobSchema>;

export const updateCrawlerJobSchema = createCrawlerJobSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'فیلدی برای تغییر ارسال نشده' });
export type UpdateCrawlerJobInput = z.infer<typeof updateCrawlerJobSchema>;

export const listRunsQuerySchema = z.object({
  skip: z.coerce.number().int().min(0).default(0),
  take: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListRunsQuery = z.infer<typeof listRunsQuerySchema>;

export const jobIdParamSchema = z.object({ id: objectIdSchema });
export const runIdParamSchema = z.object({ runId: objectIdSchema });
