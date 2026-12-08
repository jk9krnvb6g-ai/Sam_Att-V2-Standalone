import {
  DatabaseUnavailableError,
  dbQuery,
  listExistingTableNames,
  type DbTransactionContext,
} from '../../database/adapter.ts';

export class PeriodLockUnavailableError extends Error {
  statusCode = 503;
  code = 'PERIOD_LOCK_UNAVAILABLE';
  PublicSafeMessage =
    'ไม่สามารถตรวจสอบสถานะปิดงวดบัญชีเวลาได้ในขณะนี้ ระบบปฏิเสธการแก้ไขข้อมูล (Fail-Closed)';
  internalDiagnosticMessage: string;

  constructor(internalDiagnosticMessage: string) {
    super('ไม่สามารถตรวจสอบสถานะปิดงวดบัญชีเวลาได้ในขณะนี้ (Fail-Closed)');
    this.name = 'PeriodLockUnavailableError';
    this.internalDiagnosticMessage = internalDiagnosticMessage;
  }
}

export interface ClosedPeriodInfo {
  closed: boolean;
  periodYm: string;
  status: string;
  closedBy: string | null;
  closedAt: string | null;
}

export function extractYearMonth(dateInput: unknown): string {
  const str = String(dateInput ?? '').trim();
  const match = /^(\d{4}-\d{2})/.exec(str);
  return match ? match[1] : '';
}

export function enumerateMonthsInRange(dateFrom: string, dateTo: string): string[] {
  const startYm = extractYearMonth(dateFrom);
  const endYm = extractYearMonth(dateTo);
  if (!/^\d{4}-\d{2}$/.test(startYm) || !/^\d{4}-\d{2}$/.test(endYm) || startYm > endYm) {
    return [];
  }
  const [sy, sm] = startYm.split('-').map(Number);
  const [ey, em] = endYm.split('-').map(Number);
  const result: string[] = [];
  let y = sy;
  let m = sm;
  let guard = 0;
  while ((y < ey || (y === ey && m <= em)) && guard < 120) {
    result.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    guard += 1;
  }
  return result;
}

async function runLockQuery<T>(
  sql: string,
  params: unknown[],
  tx?: DbTransactionContext
): Promise<T[]> {
  try {
    return tx ? await tx.query<T>(sql, params) : await dbQuery<T>(sql, params);
  } catch (err) {
    if (err instanceof DatabaseUnavailableError) throw err;
    const tables = await listExistingTableNames().catch((metaErr) => {
      if (metaErr instanceof DatabaseUnavailableError) throw metaErr;
      throw new PeriodLockUnavailableError(
        `Failed checking attendance_periods metadata: ${(metaErr as Error).message}`
      );
    });
    if (!tables.has('attendance_periods')) {
      const hasMig002 = tables.has('schema_migrations')
        ? await dbQuery<{ version: string }>(
            "SELECT version FROM schema_migrations WHERE version = '002' LIMIT 1"
          ).catch((migErr) => {
            if (migErr instanceof DatabaseUnavailableError) throw migErr;
            throw new PeriodLockUnavailableError(
              `Failed checking schema_migrations for attendance_periods: ${(migErr as Error).message}`
            );
          })
        : [];
      if (hasMig002.length === 0) {
        return [];
      }
    }
    throw new PeriodLockUnavailableError(
      `Failed querying attendance_periods: ${(err as Error).message}`
    );
  }
}

export async function isPeriodClosed(
  workDateOrYm: unknown,
  tx?: DbTransactionContext
): Promise<ClosedPeriodInfo> {
  const periodYm = extractYearMonth(workDateOrYm);
  if (!/^\d{4}-\d{2}$/.test(periodYm)) {
    return { closed: false, periodYm: '', status: 'OPEN', closedBy: null, closedAt: null };
  }
  const rows = await runLockQuery<{
    period_ym: string;
    status: string;
    closed_by: string | null;
    closed_at: string | null;
  }>(
    'SELECT period_ym, status, closed_by, closed_at FROM attendance_periods WHERE period_ym = ? LIMIT 1',
    [periodYm],
    tx
  );
  if (rows.length === 0) {
    return { closed: false, periodYm, status: 'OPEN', closedBy: null, closedAt: null };
  }
  const row = rows[0];
  return {
    closed: String(row.status || '').toUpperCase() === 'CLOSED',
    periodYm,
    status: String(row.status || 'OPEN').toUpperCase(),
    closedBy: row.closed_by ?? null,
    closedAt: row.closed_at ? String(row.closed_at) : null,
  };
}

export async function findClosedPeriodsInRange(
  dateFrom: string,
  dateTo: string,
  tx?: DbTransactionContext
): Promise<string[]> {
  const months = enumerateMonthsInRange(dateFrom, dateTo);
  if (months.length === 0) return [];
  const placeholders = months.map(() => '?').join(', ');
  const rows = await runLockQuery<{ period_ym: string }>(
    `SELECT period_ym FROM attendance_periods WHERE status = 'CLOSED' AND period_ym IN (${placeholders}) ORDER BY period_ym ASC`,
    months,
    tx
  );
  return rows.map((r) => String(r.period_ym));
}

export async function findClosedPeriodsInDates(
  dates: string[],
  tx?: DbTransactionContext
): Promise<string[]> {
  const months = Array.from(
    new Set(dates.map((d) => extractYearMonth(d)).filter((ym) => /^\d{4}-\d{2}$/.test(ym)))
  ).sort();
  if (months.length === 0) return [];
  const placeholders = months.map(() => '?').join(', ');
  const rows = await runLockQuery<{ period_ym: string }>(
    `SELECT period_ym FROM attendance_periods WHERE status = 'CLOSED' AND period_ym IN (${placeholders}) ORDER BY period_ym ASC`,
    months,
    tx
  );
  return rows.map((r) => String(r.period_ym));
}

export async function listAllClosedPeriods(tx?: DbTransactionContext): Promise<string[]> {
  const rows = await runLockQuery<{ period_ym: string }>(
    "SELECT period_ym FROM attendance_periods WHERE status = 'CLOSED' ORDER BY period_ym ASC",
    [],
    tx
  );
  return rows.map((r) => String(r.period_ym)).filter((ym) => /^\d{4}-\d{2}$/.test(ym));
}
