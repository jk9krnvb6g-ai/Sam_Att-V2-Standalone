import { useEffect, useState } from 'react';
import { apiRequest } from '../services/api.ts';
import {
  normalizeWorkDateYmd,
  type HolidayCalendarEntry,
} from '../utils/holidayDateDisplay.ts';

const yearHolidayCache = new Map<string, HolidayCalendarEntry[]>();
const yearInflight = new Map<string, Promise<HolidayCalendarEntry[]>>();
const subscribers = new Map<string, Set<(items: HolidayCalendarEntry[]) => void>>();

function notifyYearSubscribers(year: string, items: HolidayCalendarEntry[]) {
  yearHolidayCache.set(year, items);
  const subs = subscribers.get(year);
  if (subs) {
    for (const fn of subs) {
      fn(items);
    }
  }
}

export function invalidateHolidayCalendarCache() {
  yearHolidayCache.clear();
  yearInflight.clear();
}

export async function fetchHolidayCalendarYear(year: string): Promise<HolidayCalendarEntry[]> {
  if (!/^\d{4}$/.test(year)) return [];
  const cached = yearHolidayCache.get(year);
  if (cached) return cached;

  const existing = yearInflight.get(year);
  if (existing) return existing;

  const promise = apiRequest<{ items?: HolidayCalendarEntry[] }>(
    `/holidays?year=${encodeURIComponent(year)}`
  )
    .then((res) => {
      const items = Array.isArray(res?.items) ? res.items : [];
      notifyYearSubscribers(year, items);
      return items;
    })
    .catch(() => {
      const fallback = yearHolidayCache.get(year) || [];
      return fallback;
    })
    .finally(() => {
      yearInflight.delete(year);
    });

  yearInflight.set(year, promise);
  return promise;
}

/**
 * โหลดวันหยุดของปีที่เกี่ยวข้องเพียง 1 ครั้งต่อปี (ใช้ cache ร่วมกันทั้งระบบ ไม่มี API Call ต่อแถว)
 */
export function useHolidayCalendarForDate(
  workDate: unknown,
  explicitHolidays?: ReadonlyArray<HolidayCalendarEntry> | null
): ReadonlyArray<HolidayCalendarEntry> {
  const ymd = normalizeWorkDateYmd(workDate);
  const year = ymd ? ymd.slice(0, 4) : '';
  const hasExplicit = Array.isArray(explicitHolidays);

  const [items, setItems] = useState<HolidayCalendarEntry[]>(() =>
    year && !hasExplicit ? yearHolidayCache.get(year) || [] : []
  );

  useEffect(() => {
    if (hasExplicit || !year || !/^\d{4}$/.test(year)) return;
    const cached = yearHolidayCache.get(year);
    if (cached) {
      setItems(cached);
    }
    let subs = subscribers.get(year);
    if (!subs) {
      subs = new Set();
      subscribers.set(year, subs);
    }
    subs.add(setItems);

    if (!cached) {
      void fetchHolidayCalendarYear(year);
    }
    return () => {
      subscribers.get(year)?.delete(setItems);
    };
  }, [year, hasExplicit]);

  return hasExplicit ? explicitHolidays! : items;
}
