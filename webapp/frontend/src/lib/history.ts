import { useQuery } from "@tanstack/react-query";
import { get } from "./api";
import type { HistoryResult, SeriesInfo } from "./types";

export function useSeriesList() {
  return useQuery({ queryKey: ["series"], queryFn: () => get<SeriesInfo[]>("/api/history/series"), staleTime: 60_000 });
}

export function useHistory(ids: number[], seconds: number, points = 600, refetchMs = 30_000) {
  const key = ids.join(",");
  return useQuery({
    queryKey: ["history", key, seconds, points],
    enabled: ids.length > 0,
    queryFn: () => get<HistoryResult>(`/api/history?ids=${key}&from=${Date.now() / 1000 - seconds}&points=${points}`),
    refetchInterval: refetchMs,
    staleTime: refetchMs / 2,
  });
}

/** series ids of one device, by metric key */
export function useDeviceSeries(deviceId: string | undefined) {
  const q = useSeriesList();
  const map = new Map<string, number>();
  for (const s of q.data ?? []) if (s.device_id === deviceId) map.set(s.key, s.id);
  return map;
}
