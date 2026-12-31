// Needs a live database — see src/db/test-db.ts. Whether two transactions wait
// for each other is a property of real locks a mocked `db` cannot show.
//
// The hazard: before the admin's first save there is no campaign row, so a
// row lock has nothing to hold and two first saves both create one — the
// older one's sale prices are then owned by a campaign no page shows. The
// table cannot be emptied here (the dev database keeps its campaign), so this
// pins the guarantee those saves rely on instead: a second `lockCurrent`
// waits for the first transaction and then sees the campaign it created.
// Row locks alone cannot give that — the second caller is handed the row it
// queued on, never one inserted meanwhile.
import { eq, inArray } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { campaigns, type Campaign } from '@/db/schema/campaigns';
import { databaseReachable, importWithDb, testDb } from '@/db/test-db';

const { CampaignDao } = await importWithDb(() => import('./CampaignDao'));
const { db } = await importWithDb(() => import('@/db'));

const HOUR = 60 * 60 * 1000;

describe.skipIf(!databaseReachable)('CampaignDao.lockCurrent', () => {
  const made: string[] = [];

  afterEach(async () => {
    if (made.length > 0) {
      await testDb.delete(campaigns).where(inArray(campaigns.id, made));
      made.length = 0;
    }
  });

  it('makes a second caller wait, then see the campaign the first created', async () => {
    let created!: Campaign;
    let releaseFirst!: () => void;
    const firstMayCommit = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstHolds!: () => void;
    const firstHoldsLock = new Promise<void>((resolve) => {
      firstHolds = resolve;
    });

    const first = db.transaction(async (tx) => {
      await CampaignDao.lockCurrent(tx);
      // What a save does when it finds nothing: create the campaign. Newest,
      // so it is "the" campaign once committed.
      [created] = await tx
        .insert(campaigns)
        .values({
          isEnabled: false,
          title: 'کمپین آزمایشی قفل',
          subtitle: 'زیرعنوان',
          ctaLabel: 'دکمه',
          startsAt: new Date(Date.now() - HOUR),
          endsAt: new Date(Date.now() + HOUR),
          createdAt: new Date(Date.now() + 10 * 60_000),
        })
        .returning();
      made.push(created.id);
      firstHolds();
      await firstMayCommit;
    });

    await firstHoldsLock;
    let secondDone = false;
    const second = db.transaction(async (tx) => {
      const seen = await CampaignDao.lockCurrent(tx);
      secondDone = true;
      return seen;
    });
    // The second must still be waiting while the first holds its lock.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(secondDone).toBe(false);

    releaseFirst();
    await first;
    const seen = await second;
    expect(seen?.id).toBe(created.id);

    const [row] = await testDb
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(eq(campaigns.id, created.id));
    expect(row?.id).toBe(created.id);
  });
});
