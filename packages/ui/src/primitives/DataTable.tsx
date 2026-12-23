import type { ReactNode } from "react";
import { ArrowDown01Icon, ArrowUp01Icon } from "@hugeicons/core-free-icons";
import { Icon } from "./Icon.js";
import { Button } from "./Button.js";

export interface DataColumn<T> {
  id: string;
  header: string;
  /** Rendered cell. Return a string or node; numbers should carry tabular-nums via the cell class. */
  render: (row: T) => ReactNode;
  /** Makes the header a sort button. */
  sortable?: boolean;
  align?: "left" | "right";
  width?: string;
}

export interface DataTableProps<T> {
  rows: ReadonlyArray<T>;
  columns: ReadonlyArray<DataColumn<T>>;
  rowKey: (row: T) => string;
  label: string;
  empty?: ReactNode;
  loading?: boolean;
  sort?: { column: string; direction: "asc" | "desc" } | null;
  onSortChange?: (column: string) => void;
  onRowClick?: (row: T) => void;
  caption?: string;
}

/** A quiet table: hairline separators, uppercase micro-headers, right-aligned numbers. */
export function DataTable<T>({ rows, columns, rowKey, label, empty, loading, sort, onSortChange, onRowClick, caption }: DataTableProps<T>) {
  return (
    <div className="ck-table-wrap">
      <table className="ck-table" aria-label={label}>
        {caption ? <caption className="ck-table__caption">{caption}</caption> : null}
        <thead>
          <tr>
            {columns.map((col) => {
              const active = sort?.column === col.id;
              return (
                <th
                  key={col.id}
                  scope="col"
                  style={col.width ? { width: col.width } : undefined}
                  data-align={col.align ?? "left"}
                  aria-sort={active ? (sort?.direction === "asc" ? "ascending" : "descending") : undefined}
                >
                  {col.sortable && onSortChange ? (
                    <button type="button" className="ck-table__sort" onClick={() => onSortChange(col.id)}>
                      {col.header}
                      {active ? <Icon icon={sort?.direction === "asc" ? ArrowUp01Icon : ArrowDown01Icon} size={12} /> : null}
                    </button>
                  ) : (
                    col.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr>
              <td colSpan={columns.length} className="ck-table__state">
                Loading...
              </td>
            </tr>
          ) : rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="ck-table__state">
                {empty ?? "Nothing to show"}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr
                key={rowKey(row)}
                data-clickable={onRowClick ? "true" : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onKeyDown={
                  onRowClick
                    ? (e) => {
                        if (e.key === "Enter") onRowClick(row);
                      }
                    : undefined
                }
              >
                {columns.map((col) => (
                  <td key={col.id} data-align={col.align ?? "left"} className={col.align === "right" ? "ck-num" : undefined}>
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export interface FilterSelectProps {
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (value: string) => void;
}

/** A small labelled native select. */
export function FilterSelect({ label, value, options, onChange }: FilterSelectProps) {
  return (
    <label className="ck-filter">
      <span className="ck-filter__label">{label}</span>
      <select className="ck-input ck-select" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface ListPagerProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  /** Words around the range, e.g. "servers". */
  noun?: string;
}

/** Prev / Next with a tabular count. Pages are 1-based. */
export function ListPager({ page, pageSize, total, onPageChange, noun = "items" }: ListPagerProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);
  return (
    <div className="ck-pager">
      <span className="ck-pager__count ck-num" aria-live="polite">
        {start} to {end} of {total} {noun}
      </span>
      <div className="ck-pager__controls">
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          Previous
        </Button>
        <span className="ck-pager__page ck-num">
          {page} / {pages}
        </span>
        <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => onPageChange(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}
