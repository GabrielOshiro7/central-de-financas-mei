"use client";

import { useState } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { PERIOD_OPTIONS, DEFAULT_PERIOD, parsePeriodParam, type PeriodKey } from "@/lib/finance/period";
import { SALE_STATUS_OPTIONS } from "@/lib/sales/options";

export function SaleFilters() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const period = parsePeriodParam(searchParams.get("period"));
  const status = searchParams.get("status") ?? "";
  const [search, setSearch] = useState(searchParams.get("q") ?? "");
  // Par De/Ate em estado local (mesmo motivo de TransactionFilters: preencher os dois rapido nao perde o primeiro).
  const [start, setStart] = useState(searchParams.get("start") ?? "");
  const [end, setEnd] = useState(searchParams.get("end") ?? "");

  function updateParam(updates: Record<string, string | null>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const query = params.toString();
    router.push(query ? `${pathname}?${query}` : pathname);
  }

  return (
    <div className="flex flex-wrap items-end gap-3 border border-gray-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="min-w-[220px] flex-1">
        <label htmlFor="sale-search" className="mb-1 block text-xs font-medium text-gray-500 dark:text-neutral-400">
          Pesquisar
        </label>
        <input
          id="sale-search"
          type="search"
          value={search}
          placeholder="Número, cliente, item..."
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") updateParam({ q: search || null });
          }}
          onBlur={() => updateParam({ q: search || null })}
          className="w-full border border-gray-300 px-3 py-2 text-sm text-gray-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
        />
      </div>

      <div>
        <label htmlFor="sale-period" className="mb-1 block text-xs font-medium text-gray-500 dark:text-neutral-400">
          Período
        </label>
        <select
          id="sale-period"
          value={period}
          onChange={(e) => {
            const value = e.target.value as PeriodKey;
            updateParam({
              period: value === DEFAULT_PERIOD ? null : value,
              start: value === "CUSTOM" ? start : null,
              end: value === "CUSTOM" ? end : null,
            });
          }}
          className="border border-gray-300 px-3 py-2 text-sm text-gray-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
        >
          {PERIOD_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {period === "CUSTOM" && (
        <>
          <div>
            <label htmlFor="sale-start" className="mb-1 block text-xs font-medium text-gray-500 dark:text-neutral-400">
              De
            </label>
            <input
              id="sale-start"
              type="date"
              value={start}
              onChange={(e) => {
                const value = e.target.value;
                setStart(value);
                updateParam({ start: value || null, end: end || null });
              }}
              className="border border-gray-300 px-3 py-2 text-sm text-gray-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
            />
          </div>
          <div>
            <label htmlFor="sale-end" className="mb-1 block text-xs font-medium text-gray-500 dark:text-neutral-400">
              Até
            </label>
            <input
              id="sale-end"
              type="date"
              value={end}
              onChange={(e) => {
                const value = e.target.value;
                setEnd(value);
                updateParam({ start: start || null, end: value || null });
              }}
              className="border border-gray-300 px-3 py-2 text-sm text-gray-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
            />
          </div>
        </>
      )}

      <div>
        <label htmlFor="sale-status" className="mb-1 block text-xs font-medium text-gray-500 dark:text-neutral-400">
          Status
        </label>
        <select
          id="sale-status"
          value={status}
          onChange={(e) => updateParam({ status: e.target.value || null })}
          className="border border-gray-300 px-3 py-2 text-sm text-gray-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
        >
          <option value="">Todos</option>
          {SALE_STATUS_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
