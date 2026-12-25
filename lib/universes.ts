import universes from "../data/universes.json";

// Index names as the app shows them. Keys in data/universes.json must match these.
export const INDEX_NAMES = [
  "Nifty 50",
  "Nifty 100",
  "Nifty 200",
  "Nifty 500",
  "Nifty LargeMidcap 250",
  "Nifty Midcap 150",
  "Nifty Smallcap 100",
  "Nifty Smallcap 250",
  "Nifty Microcap 250",
  "Nifty Total Market",
  "Nifty 1000",
] as const;

export type IndexName = (typeof INDEX_NAMES)[number];

export function symbolsFor(index: string): string[] {
  const list = (universes as Record<string, unknown>)[index];
  return Array.isArray(list) ? (list as string[]) : [];
}

export function isIndexName(s: string): s is IndexName {
  return (INDEX_NAMES as readonly string[]).includes(s);
}
