import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../api";
import { dateRangeQuery, type DateRangeValue } from "../components/ds";

export function useDashboardData<T>(
  basePath: string,
  range: DateRangeValue,
  departmentId: string = "",
  autoRefreshMs: number = 30_000,
) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams(dateRangeQuery(range));
    if (departmentId) qs.set("department_id", departmentId);
    const sep = basePath.includes("?") ? "&" : "?";
    setLoading((prev) => prev || data === null);

    api<T>(`${basePath}${sep}${qs.toString()}`)
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setError(null);
          setLastUpdated(new Date());
        }
      })
      .catch((e) => {
        if (!cancelled) setError(errorText(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [basePath, range.preset, range.startDate, range.endDate, departmentId, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-refresh every 30s; pause when tab is hidden
  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) setTick((n) => n + 1);
    }, autoRefreshMs);
    const onVis = () => {
      if (!document.hidden) setTick((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [autoRefreshMs]);

  return { data, error, loading, lastUpdated, reload };
}
