import { useEffect, useState } from 'react';

/**
 * หน่วงเวลาการเปลี่ยนค่าข้อความค้นหา/ตัวกรอง (250–300 ms) เพื่อลดคำขอซ้ำระหว่างพิมพ์
 */
export function useDebouncedValue<T>(value: T, delayMs = 280): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { name?: string; code?: string };
  return anyErr.name === 'AbortError' || anyErr.code === 'ABORT_ERR';
}
