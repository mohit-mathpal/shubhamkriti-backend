import { readdir, readFile } from 'node:fs/promises';
import type { Client } from 'pg';

// These suites create their own empty DB first. Never migrate a configured
// DATABASE_URL/DIRECT_URL or an existing arbitrary target.
export async function applyCompleteCommerceSchema(
  client: Client,
  database: string,
) {
  if (!/^shubhamkriti_(cart|checkout)_test_[a-f0-9]{32}$/.test(database))
    throw new Error(
      'Refusing schema application outside a newly created commerce test database',
    );
  const actual = await client.query<{ database: string }>(
    'SELECT current_database() AS database',
  );
  if (actual.rows[0]?.database !== database)
    throw new Error('Disposable database target mismatch');
  const root = new URL('../../prisma/migrations/', import.meta.url);
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (!entries.includes('20261129000000_cloudinary_media'))
    throw new Error('Complete Cloudinary migration is required');
  for (const entry of entries)
    await client.query(
      await readFile(new URL(`${entry}/migration.sql`, root), 'utf8'),
    );
  const columns = await client.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ProductMedia'`,
  );
  for (const column of [
    'storageProvider',
    'cloudinaryPublicId',
    'cloudinaryAssetId',
    'version',
    'deliveryType',
    'width',
    'height',
    'format',
    'byteSize',
    'processingStatus',
  ])
    if (!columns.rows.some((row) => row.column_name === column))
      throw new Error(`Missing required ProductMedia column: ${column}`);
  const enums = await client.query<{ typname: string }>(
    `SELECT typname FROM pg_type WHERE typname IN ('MediaStorageProvider', 'MediaProcessingStatus', 'CloudinaryDeliveryType') AND typtype = 'e'`,
  );
  if (enums.rows.length !== 3)
    throw new Error('Complete media lifecycle enums are required');
}
