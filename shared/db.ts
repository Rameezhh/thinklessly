import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma = globalForPrisma.prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

let databaseConfigured = false;

/**
 * Applies provider-specific settings once. SQLite needs WAL and foreign keys;
 * PostgreSQL needs nothing extra, so the same bootstrap works on both.
 */
export async function configureDatabase(): Promise<void> {
  if (databaseConfigured) return;
  const url = process.env.DATABASE_URL ?? "";
  if (url.startsWith("file:") || url.startsWith("sqlite:")) {
    await prisma.$queryRawUnsafe("PRAGMA journal_mode = WAL");
    await prisma.$queryRawUnsafe("PRAGMA foreign_keys = ON");
    await prisma.$queryRawUnsafe("PRAGMA busy_timeout = 5000");
  }
  databaseConfigured = true;
}

export const configureSqlite = configureDatabase;
