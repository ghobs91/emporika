/**
 * Near-duplicate key for a product title: the first five meaningful words,
 * lowercased and stripped of punctuation.
 *
 * Used to collapse the same product listed twice under slightly different
 * titles. Single-letter noise ("-", "a") is dropped, but any token containing
 * a digit is kept, so "Garmin inReach 2" and "Garmin inReach 3" stay distinct.
 */
export function productTitleKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 1 || /\d/.test(word))
    .slice(0, 5)
    .join(' ');
}
