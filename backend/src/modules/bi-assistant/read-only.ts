import type { Prisma, PrismaClient } from "@prisma/client";

export type ReadOnlyTx = Prisma.TransactionClient;

/**
 * Runs `fn` inside a Postgres transaction declared READ ONLY. Any INSERT,
 * UPDATE, DELETE or DDL attempted inside it — by a bug or otherwise — is
 * rejected by the database itself ("cannot execute … in a read-only
 * transaction"), so the assistant's query tools cannot change data.
 */
export async function runReadOnly<T>(prisma: PrismaClient, fn: (tx: ReadOnlyTx) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      return fn(tx);
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}
