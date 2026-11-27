import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Download, Search } from "lucide-react";
import { Button } from "./Button";
import { EmptyState } from "./Card";

export interface Column<T> {
  key: string;
  header: string;
  align?: "left" | "right";
  sortValue?: (row: T) => string | number | null | undefined;
  exportValue?: (row: T) => string | number | null | undefined;
  render: (row: T) => ReactNode;
  hideOnMobile?: boolean;
}

export function exportCsv<T>(filename: string, columns: Column<T>[], rows: T[]) {
  const esc = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.map((c) => esc(c.header)).join(",");
  const lines = rows.map((r) =>
    columns.map((c) => esc(c.exportValue ? c.exportValue(r) : c.sortValue ? c.sortValue(r) : "")).join(","),
  );
  const blob = new Blob([[header, ...lines].join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  onRowClick,
  emptyTitle = "No records found",
  emptyDescription,
  searchable = false,
  searchPlaceholder = "Filter rows…",
  searchText,
  pageSize = 10,
  csvFilename,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string | number;
  onRowClick?: (row: T) => void;
  emptyTitle?: string;
  emptyDescription?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  searchText?: (row: T) => string;
  pageSize?: number;
  csvFilename?: string;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => {
      if (searchText) return searchText(r).toLowerCase().includes(q);
      return columns.some((c) => String(c.sortValue?.(r) ?? c.exportValue?.(r) ?? "").toLowerCase().includes(q));
    });
  }, [rows, query, searchText, columns]);

  const sorted = useMemo(() => {
    if (!sort) return filtered;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return filtered;
    const get = col.sortValue;
    return [...filtered].sort((a, b) => {
      const av = get(a);
      const bv = get(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv));
      return sort.dir === "asc" ? cmp : -cmp;
    });
  }, [filtered, sort, columns]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = sorted.slice((safePage - 1) * pageSize, safePage * pageSize);

  function toggleSort(key: string) {
    setPage(1);
    setSort((cur) => {
      if (!cur || cur.key !== key) return { key, dir: "asc" };
      if (cur.dir === "asc") return { key, dir: "desc" };
      return null;
    });
  }

  return (
    <div className="space-y-3">
      {(searchable || csvFilename) && (
        <div className="flex items-center justify-between gap-2 flex-wrap">
          {searchable ? (
            <div className="relative flex-1 min-w-[180px] max-w-xs">
              <Search className="w-4 h-4 text-ink-2 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="w-full pl-9 pr-3 py-1.5 text-sm rounded-xl border border-[color:var(--line-strong)] bg-surface text-ink"
              />
            </div>
          ) : (
            <span />
          )}
          {csvFilename && sorted.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              icon={<Download className="w-3.5 h-3.5" />}
              onClick={() => exportCsv(csvFilename, columns, sorted)}
            >
              Export CSV
            </Button>
          )}
        </div>
      )}

      {!pageRows.length ? (
        <EmptyState title={emptyTitle} description={emptyDescription} />
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden md:block table-wrap">
            <table className="data">
              <thead>
                <tr>
                  {columns.map((c) => {
                    const sortable = !!c.sortValue;
                    const active = sort?.key === c.key;
                    return (
                      <th key={c.key} className={c.align === "right" ? "num" : ""}>
                        {sortable ? (
                          <button
                            type="button"
                            onClick={() => toggleSort(c.key)}
                            className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wider text-xs hover:text-ink ${
                              c.align === "right" ? "ml-auto" : ""
                            }`}
                          >
                            <span>{c.header}</span>
                            {active ? (
                              sort.dir === "asc" ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />
                            ) : (
                              <ArrowUpDown className="w-3 h-3 opacity-50" />
                            )}
                          </button>
                        ) : (
                          c.header
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => (
                  <tr
                    key={rowKey(row)}
                    className={onRowClick ? "clickable" : ""}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    onKeyDown={onRowClick ? (e) => e.key === "Enter" && onRowClick(row) : undefined}
                  >
                    {columns.map((c) => (
                      <td key={c.key} className={c.align === "right" ? "num" : ""}>
                        {c.render(row)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="md:hidden space-y-2.5">
            {pageRows.map((row) => (
              <div
                key={rowKey(row)}
                role={onRowClick ? "button" : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                onKeyDown={onRowClick ? (e) => e.key === "Enter" && onRowClick(row) : undefined}
                className={`rounded-2xl border border-[color:var(--line)] bg-surface p-3.5 shadow-soft space-y-2 ${
                  onRowClick ? "cursor-pointer active:scale-[0.99] hover:border-role" : ""
                }`}
              >
                {columns
                  .filter((c) => !c.hideOnMobile)
                  .map((c, idx) => (
                    <div key={c.key} className={idx === 0 ? "pb-1 border-b border-[color:var(--line)]/60" : "flex items-center justify-between gap-2 text-xs"}>
                      {idx > 0 && <span className="text-ink-2 font-medium">{c.header}</span>}
                      <div className={idx === 0 ? "" : "text-right"}>{c.render(row)}</div>
                    </div>
                  ))}
              </div>
            ))}
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between gap-2 text-xs text-ink-2 pt-1">
              <span className="tabular-nums">
                Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, sorted.length)} of {sorted.length}
              </span>
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="secondary" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} icon={<ChevronLeft className="w-3.5 h-3.5" />}>
                  Prev
                </Button>
                <span className="px-2 tabular-nums font-medium">
                  {safePage} / {totalPages}
                </span>
                <Button size="sm" variant="secondary" disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)}>
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
