// A product's other names — another spelling of its brand («بیوفلین» beside
// «بایوفلاین»), its Latin name — kept in `products.alternate_names` as one line
// of comma-separated names. The search index reads that line whole (see
// `SEARCHABLE_FIELDS`); the product page and its `Product.alternateName` read
// it through `splitAlternateNames`.
//
// Client-safe, like ./product-input.ts: the admin form imports the limits.
import { foldPersianLetters } from '@/lib/catalog/search-text';

/** How many names a product may carry; past a handful they read as stuffing. */
export const MAX_ALTERNATE_NAMES = 8;

/** The comma and the Persian comma «،» both separate names. */
const SEPARATOR = /[,،]/;

/**
 * Zero-width marks and spaces at either end of a name. `trim()` keeps the
 * zero-width ones, so a stray ZWNJ would turn a repeat into a second name that
 * prints exactly like the first. Inside a name the ZWNJ stays: it is how
 * Persian is spelled.
 */
const EDGE_ZERO_WIDTH = /^[\s\u200b-\u200d\ufeff]+|[\s\u200b-\u200d\ufeff]+$/g;

/** A name needs a letter or a digit; «-» or «.» alone names nothing. */
const READABLE = /[\p{L}\p{N}]/u;

/** The stored form: the names joined by «، ». */
const JOINER = '، ';

/**
 * The names in `value`, in the order typed: each trimmed (zero-width marks at
 * its ends included), the ones without a letter or digit dropped, and a
 * repeat — compared ignoring Latin case and Arabic ي/ك — kept only the first
 * time.
 */
export function splitAlternateNames(
  value: string | null | undefined,
): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of (value ?? '').split(SEPARATOR)) {
    const name = part.replace(/\s+/g, ' ').replace(EDGE_ZERO_WIDTH, '');
    // The same name typed on an Arabic keyboard is a repeat: the search
    // already treats ي and ی as one letter.
    const key = foldPersianLetters(name).toLowerCase();
    if (!READABLE.test(name) || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

/**
 * The one line the column stores: the names joined by «، », or `null` when
 * there are none — so «cleared in the form» and «never set» are one state.
 */
export function joinAlternateNames(names: string[]): string | null {
  return names.length > 0 ? names.join(JOINER) : null;
}
