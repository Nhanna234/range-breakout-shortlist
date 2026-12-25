"use client";

import { useMemo, useState, type ReactNode } from "react";

export interface Column<T> {
  key: string;
  label: string;
  /** Value used for sorting. null, undefined or NaN always sort last. */
  value: (row: T) => string | number | null | undefined;
  /** How the cell is displayed. Defaults to the sort value. */
  render?: (row: T) => ReactNode;
  align?: "left" | "right";
}

type Sort = { key: string; dir: "asc" | "desc" } | null;

function isEmpty(v: unknown): boolean {
  return v == null || v === "" || (typeof v === "number" && !Number.isFinite(v));
}

export default function SortableTable<T>({
  rows,
  columns,
  rowKey,
  defaultSort = null,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  defaultSort?: Sort;
}) {
  const [sort, setSort] = useState<Sort>(defaultSort);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const sign = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = col.value(a);
      const vb = col.value(b);
      // Empty values go last in both directions, so they never bury the real ranking.
      if (isEmpty(va) && isEmpty(vb)) return 0;
      if (isEmpty(va)) return 1;
      if (isEmpty(vb)) return -1;
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * sign;
      return String(va).localeCompare(String(vb), "en", { numeric: true }) * sign;
    });
  }, [rows, columns, sort]);

  function toggle(key: string) {
    setSort((s) => (s?.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  }

  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b text-left">
            {columns.map((c) => {
              const active = sort?.key === c.key;
              const arrow = active ? (sort!.dir === "asc" ? " ▲" : " ▼") : "";
              return (
                <th
                  key={c.key}
                  aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : "none"}
                  className={`py-2 pr-3 ${c.align === "right" ? "text-right" : "text-left"}`}
                >
                  <button
                    type="button"
                    onClick={() => toggle(c.key)}
                    className="whitespace-nowrap font-semibold hover:underline"
                    title="Sort"
                  >
                    {c.label}
                    <span className="text-xs text-gray-500">{arrow}</span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={rowKey(row)} className="border-b">
              {columns.map((c) => (
                <td key={c.key} className={`py-1 pr-3 ${c.align === "right" ? "text-right" : "text-left"}`}>
                  {c.render ? c.render(row) : (c.value(row) ?? "—")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
