#!/usr/bin/env node
/**
 * Link client packages to their definition when the link is missing.
 *
 * Why: package coverage (`client_package_definitions.service_ids`) is what stops
 * a Reformer package from paying for a Mat class. A package row with
 * `package_definition_id IS NULL` has no definition, so it is treated as
 * UNRESTRICTED and pays for everything. Many packages (admin- and online-created)
 * were saved without the link, which re-opened exactly the bug PR #9 fixed.
 *
 * This links only rows whose `package_name` matches a definition name EXACTLY
 * (case/whitespace-insensitive) within the SAME salon. Anything without an exact
 * match (e.g. "November Challenge", "1+1") is left untouched and stays
 * unrestricted — that is a deliberate product decision, not a data error.
 *
 * Prices are not affected: credit value uses COALESCE(cp.price, d.price), and
 * every row linked here already carries its own price.
 *
 * Usage:
 *   node --env-file=.env.local scripts/backfill-package-definition-links.mjs          # dry-run
 *   node --env-file=.env.local scripts/backfill-package-definition-links.mjs --apply  # write
 */
import { neon } from '@neondatabase/serverless';

const sql = neon(process.env.DATABASE_URL);
const APPLY = process.argv.includes('--apply');

async function main() {
  const candidates = await sql`
    SELECT cp.id::text AS id, cp.salon_id::text AS salon_id, cp.client_name,
           cp.package_name, cp.price AS cp_price,
           d.id::text AS definition_id, d.service_ids
    FROM client_packages cp
    JOIN client_package_definitions d
      ON d.salon_id = cp.salon_id
     AND lower(trim(d.name)) = lower(trim(cp.package_name))
    WHERE cp.package_definition_id IS NULL
    ORDER BY cp.package_name, cp.client_name
  `;

  if (candidates.length === 0) {
    console.log('Nothing to link — every package already has a definition or no exact name match.');
    return;
  }

  // Safety: never silently change a price. Linking only matters for coverage.
  const nullPriced = candidates.filter((row) => row.cp_price == null);

  const byName = new Map();
  for (const row of candidates) {
    byName.set(row.package_name, (byName.get(row.package_name) ?? 0) + 1);
  }
  console.log(`Packages to link: ${candidates.length}`);
  for (const [name, count] of byName) console.log(`  ${count} x "${name}"`);
  if (nullPriced.length > 0) {
    console.log(`\n  NOTE: ${nullPriced.length} row(s) have no own price and would inherit the definition price.`);
  }

  const untouched = await sql`
    SELECT cp.package_name, count(*)::int AS n
    FROM client_packages cp
    WHERE cp.package_definition_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM client_package_definitions d
        WHERE d.salon_id = cp.salon_id AND lower(trim(d.name)) = lower(trim(cp.package_name))
      )
    GROUP BY cp.package_name
    ORDER BY n DESC
  `;
  if (untouched.length > 0) {
    console.log('\nLeft unrestricted (no exact definition match):');
    for (const row of untouched) console.log(`  ${row.n} x "${row.package_name}"`);
  }

  if (!APPLY) {
    console.log('\nDRY-RUN. Re-run with --apply to write the links.');
    return;
  }

  const updated = await sql`
    UPDATE client_packages cp
    SET package_definition_id = d.id
    FROM client_package_definitions d
    WHERE cp.package_definition_id IS NULL
      AND d.salon_id = cp.salon_id
      AND lower(trim(d.name)) = lower(trim(cp.package_name))
    RETURNING cp.id::text AS id, cp.package_name
  `;
  console.log(`\nAPPLIED. Linked ${updated.length} package(s) to their definition.`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
