import { PrismaClient } from '@prisma/client';

/** Single shared client. Connects as the non-superuser `app_rw` role so RLS is enforced. */
export const prisma = new PrismaClient();
