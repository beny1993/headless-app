// Runs a hand-written data migration against throwaway copies of its tables,
// for the suites that pin one (`src/db/seed/*-migration.integration.test.ts`).
// Raw SQL appears here only because a migration cannot be exercised any other
// way.
import { TransactionRollbackError, sql } from 'drizzle-orm';
import type { Tx } from '@/db';
import { testDb } from '@/db/test-db';

/**
 * Runs `run` with `search_path` pointed at schema `schema`, which holds empty
 * copies (`LIKE … INCLUDING ALL`, so no foreign keys) of `tables`, inside a
 * transaction that is always rolled back. A migration's unqualified table names
 * then resolve to the copies, so real rows are never read, locked or changed,
 * whatever the dev database already holds.
 */
export async function inScratchSchema(
  schema: string,
  tables: readonly string[],
  run: (tx: Tx) => Promise<void>,
): Promise<void> {
  try {
    await testDb.transaction(async (tx) => {
      await tx.execute(sql.raw(`CREATE SCHEMA ${schema}`));
      for (const table of tables) {
        await tx.execute(
          sql.raw(
            `CREATE TABLE ${schema}."${table}" (LIKE public."${table}" INCLUDING ALL)`,
          ),
        );
      }
      await tx.execute(sql.raw(`SET LOCAL search_path TO ${schema}`));
      await run(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
}
