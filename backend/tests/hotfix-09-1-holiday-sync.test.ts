/**
 * ============================================================================
 * SAM_ATT V2 Standalone — MASTER HOTFIX #09.1 Regression Test Suite
 * Holiday Sync Source Compatibility (Kapook Holiday Calendar Adapter)
 * File: backend/tests/hotfix-09-1-holiday-sync.test.ts
 * ============================================================================
 */

import { installFakeDomEnvironment, FakeEvent, type FakeElement } from './helpers/fakeDom.ts';
const fakeDom = installFakeDomEnvironment();

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

const TEST_RUN_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TEST_DB_PATH = path.join(os.tmpdir(), `sam_att_hf091_${TEST_RUN_ID}.sqlite`);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.JWT_SECRET = 'hotfix_09_1_holiday_sync_jwt_secret_key_min_32_chars';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'hotfix_09_1_scanner_token_min_24_chars';

import {
  resetSqliteInstanceForTests,
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { startIsolatedTestServer } from './helpers/httpTestServer.ts';
import {
  KAPOOK_ALLOWED_HOSTNAME,
  KAPOOK_SOURCE_CLASSIFICATION,
  KAPOOK_SOURCE_NAME,
  buildKapookHolidayUrl,
  classifyKapookGovHolidayCategory,
  fetchKapookHolidaySource,
  parseKapookHolidayHtml,
  setHolidayDnsLookupForTests,
  setHolidayHttpFetcherForTests,
  setHolidaySyncTimeoutMsForTests,
  validateKapookHolidayUrl,
} from '../src/modules/holidays/syncService.ts';
import { loadHospitalHolidaysForRange } from '../src/modules/holidays/service.ts';
import {
  HospitalHolidaysTab,
  buildKapookHolidayUrlForYearCe,
} from '../../frontend/src/components/shifts/HospitalHolidaysTab.tsx';
import { ToastProvider } from '../../frontend/src/components/common/ToastContext.tsx';

// Realistic Kapook 2569 HTML fixture mirroring live https://calendar.kapook.com/2569/holiday structure
const REAL_KAPOOK_2569_HTML_FIXTURE = `<!DOCTYPE html>
<html lang="th">
<head><meta charset="utf-8"><title>วันหยุดราชการและ วันหยุดธนาคาร ประจำปี 2569</title></head>
<body>
<script>window.__banner_ad_payload = "should never run";</script>
<div id="holiday_wrap">
  <ul>
    <li><em><strong>ธนาคาร</strong></em><em><strong>ราชการ</strong></em></li>
    <li><span class="day">พฤหัสบดี </span><span class="date">1 มกราคม 2569 </span><strong><a href="/holiday/newyear">วันขึ้นปีใหม่ </a></strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">ศุกร์ </span><span class="date">2 มกราคม 2569 </span><strong>วันหยุดทำการเพิ่มเป็นกรณีพิเศษ</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">อังคาร </span><span class="date">3 มีนาคม 2569 </span><strong>วันมาฆบูชา</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">จันทร์ </span><span class="date">6 เมษายน 2569 </span><strong>วันจักรี</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">จันทร์ </span><span class="date">13 เมษายน 2569 </span><strong>วันสงกรานต์</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">อังคาร </span><span class="date">14 เมษายน 2569 </span><strong>วันสงกรานต์</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">พุธ </span><span class="date">15 เมษายน 2569 </span><strong>วันสงกรานต์</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li class="ad-banner-item"><div class="promo">โฆษณาโปรโมชั่นท่องเที่ยว</div></li>
    <li><span class="day">ศุกร์ </span><span class="date">1 พฤษภาคม 2569 </span><strong>วันแรงงานแห่งชาติ</strong><em>วันหยุด </em><em>&nbsp;</em></li>
    <li><span class="day">จันทร์ </span><span class="date">4 พฤษภาคม 2569 </span><strong>วันฉัตรมงคล</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">พุธ </span><span class="date">13 พฤษภาคม 2569 </span><strong>วันพืชมงคล</strong><em>&nbsp; </em><em>วันหยุด</em></li>
    <li><span class="day">จันทร์ </span><span class="date">1 มิถุนายน 2569 </span><strong>วันหยุดชดเชยวันวิสาขบูชา</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">พุธ </span><span class="date">3 มิถุนายน 2569 </span><strong>วันเฉลิมพระชนมพรรษา สมเด็จพระนางเจ้าฯ พระบรมราชินี</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">อังคาร </span><span class="date">28 กรกฎาคม 2569 </span><strong>วันเฉลิมพระชนมพรรษา พระบาทสมเด็จพระเจ้าอยู่หัว</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">พุธ </span><span class="date">29 กรกฎาคม 2569 </span><strong>วันอาสาฬหบูชา</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">พฤหัสบดี </span><span class="date">30 กรกฎาคม 2569 </span><strong>วันเข้าพรรษา</strong><em>&nbsp; </em><em>วันหยุด</em></li>
    <li><span class="day">พุธ </span><span class="date">12 สิงหาคม 2569 </span><strong>วันแม่แห่งชาติ</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">อังคาร </span><span class="date">13 ตุลาคม 2569 </span><strong>วันคล้ายวันสวรรคต ร.9</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">ศุกร์ </span><span class="date">16 ตุลาคม 2569 </span><strong>วันหยุดพิเศษธนาคาร</strong><em>วันหยุด </em><em>&nbsp;</em></li>
    <li><span class="day">ศุกร์ </span><span class="date">23 ตุลาคม 2569 </span><strong>วันปิยมหาราช</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">เสาร์ </span><span class="date">5 ธันวาคม 2569 </span><strong>วันพ่อแห่งชาติ</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">จันทร์ </span><span class="date">7 ธันวาคม 2569 </span><strong>วันชดเชยวันพ่อแห่งชาติ</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">พฤหัสบดี </span><span class="date">10 ธันวาคม 2569 </span><strong>วันรัฐธรรมนูญ</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">พุธ </span><span class="date">16 ธันวาคม 2569 </span><strong>วันหยุดราชการกรณีพิเศษ เนื่องในวันพระราชพิธีถวายพระเพลิงพระบรมศพ พระบรมราชชนนีพันปีหลวง</strong><em>วันหยุด </em><em>วันหยุด</em></li>
    <li><span class="day">พฤหัสบดี </span><span class="date">31 ธันวาคม 2569 </span><strong>วันสิ้นปี</strong><em>วันหยุด </em><em>วันหยุด</em></li>
  </ul>
</div>
</body>
</html>`;

function findByTestId(root: FakeElement, testId: string): FakeElement | null {
  return (
    root.querySelectorAll(
      (el) => typeof el.getAttribute === 'function' && el.getAttribute('data-testid') === testId
    )[0] ?? null
  );
}

async function flushRender(ms = 40) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function apiCall(
  baseUrl: string,
  route: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { rawText: text };
  }
  return { status: res.status, data };
}

test('MASTER HOTFIX #09.1 — Kapook Holiday Calendar Sync Adapter, Security & Approval Flow', async (t) => {
  resetSqliteInstanceForTests();
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();

  const app = createExpressApp();
  const { server: srv, baseUrl } = await startIsolatedTestServer(app);

  try {
    const adminLogin = await apiCall(baseUrl, '/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@SamAtt2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = String(adminLogin.data.token);

    const staffLogin = await apiCall(baseUrl, '/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken = String(staffLogin.data.token);

    const generalLogin = await apiCall(baseUrl, '/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'user1003', password: 'User@SamAtt2026' },
    });
    assert.equal(generalLogin.status, 200);
    const generalToken = String(generalLogin.data.token);

    // 1. Kapook URL generation for 2569, 2570, 2571
    await t.test('1. Kapook URL generation auto-builds exact BE year endpoints (2569, 2570, 2571)', () => {
      assert.equal(buildKapookHolidayUrl(2569), 'https://calendar.kapook.com/2569/holiday');
      assert.equal(buildKapookHolidayUrl(2570), 'https://calendar.kapook.com/2570/holiday');
      assert.equal(buildKapookHolidayUrl(2571), 'https://calendar.kapook.com/2571/holiday');
      assert.equal(buildKapookHolidayUrlForYearCe(2026), 'https://calendar.kapook.com/2569/holiday');
      assert.equal(buildKapookHolidayUrlForYearCe('2027'), 'https://calendar.kapook.com/2570/holiday');
      assert.equal(buildKapookHolidayUrlForYearCe(2028), 'https://calendar.kapook.com/2571/holiday');
    });

    // 2-7 & 15. Real Kapook 2569 HTML parsing, BE->CE, Bank+Gov, Gov-only, Bank-only exclusion, Ad exclusion, Categories
    await t.test('2-7 & 15. Real 2569 HTML parses Gov+Bank and Gov-only, excludes Bank-only & ads, maps BE->CE and categories', () => {
      const parsed = parseKapookHolidayHtml(REAL_KAPOOK_2569_HTML_FIXTURE, { targetYearCe: 2026 });
      assert.equal(parsed.ok, true);
      if (!parsed.ok) return;

      // 24 total holiday rows in fixture minus 2 bank-only rows (May 1 & Oct 16) = 22 gov rows
      assert.equal(parsed.govHolidaysCount, 22);
      assert.equal(parsed.bankOnlyExcludedCount, 2);
      assert.equal(parsed.nonHolidaySkippedCount, 1);

      const byDate = new Map(parsed.rows.map((r) => [r.holidayDate, r]));

      // BE -> CE conversion check
      assert.ok(parsed.rows.every((r) => r.holidayDate.startsWith('2026-')));

      // Bank + Gov included
      assert.equal(byDate.get('2026-01-01')?.holidayName, 'วันขึ้นปีใหม่');
      assert.equal(byDate.get('2026-01-01')?.category, 'NATIONAL');

      // Gov-only included (Ploughing Day & Buddhist Lent)
      assert.equal(byDate.get('2026-05-13')?.holidayName, 'วันพืชมงคล');
      assert.equal(byDate.get('2026-05-13')?.category, 'NATIONAL');
      assert.equal(byDate.get('2026-07-30')?.holidayName, 'วันเข้าพรรษา');
      assert.equal(byDate.get('2026-07-30')?.category, 'NATIONAL');

      // Bank-only MUST be excluded (Labor Day & Special Bank Holiday Oct 16)
      assert.equal(byDate.has('2026-05-01'), false);
      assert.equal(byDate.has('2026-10-16'), false);
      assert.deepEqual(
        parsed.excludedBankOnlyHolidays.map((h) => h.holidayDate),
        ['2026-05-01', '2026-10-16']
      );

      // Compensatory mapping
      assert.equal(byDate.get('2026-06-01')?.category, 'COMPENSATORY');
      assert.equal(byDate.get('2026-12-07')?.category, 'COMPENSATORY');

      // Special mapping
      assert.equal(byDate.get('2026-01-02')?.category, 'SPECIAL');
      assert.equal(byDate.get('2026-12-16')?.category, 'SPECIAL');
      assert.equal(classifyKapookGovHolidayCategory('วันหยุดชดเชยพิเศษ'), 'COMPENSATORY');
    });

    // 8. Dynamic header inspection when columns are swapped (ราชการ first, ธนาคาร second)
    await t.test('8. Header columns are detected dynamically (supports swapped column order)', () => {
      const swappedHtml = `
        <div id="holiday_wrap"><ul>
          <li><em><strong>ราชการ</strong></em><em><strong>ธนาคาร</strong></em></li>
          <li><span class="day">พุธ</span><span class="date">13 พฤษภาคม 2569</span><strong>วันพืชมงคล</strong><em>วันหยุด</em><em>&nbsp;</em></li>
          <li><span class="day">ศุกร์</span><span class="date">1 พฤษภาคม 2569</span><strong>วันแรงงานแห่งชาติ</strong><em>&nbsp;</em><em>วันหยุด</em></li>
        </ul></div>
      `;
      const parsed = parseKapookHolidayHtml(swappedHtml, { targetYearCe: 2026 });
      assert.equal(parsed.ok, true);
      if (!parsed.ok) return;
      assert.equal(parsed.govHolidaysCount, 1);
      assert.equal(parsed.bankOnlyExcludedCount, 1);
      assert.equal(parsed.rows[0].holidayDate, '2026-05-13');
    });

    // 9. Missing year / fallback year handling
    await t.test('9. Year mismatch / header-only fallback page returns SOURCE_YEAR_NOT_AVAILABLE cleanly', async () => {
      // Live Kapook behavior for unavailable future year (e.g. 2575): HTTP 200 with 2559 title + header-only <ul>
      const headerOnlyHtml = `<html><head><title>วันหยุดราชการและ วันหยุดธนาคาร ประจำปี 2559</title></head><body><div id="holiday_wrap"><ul><li><em><strong>ธนาคาร</strong></em><em><strong>ราชการ</strong></em></li></ul></div></body></html>`;
      const resHeaderOnly = parseKapookHolidayHtml(headerOnlyHtml, { targetYearCe: 2032 });
      assert.equal(resHeaderOnly.ok, false);
      if (!resHeaderOnly.ok) {
        assert.equal(resHeaderOnly.reasonCode, 'SOURCE_YEAR_NOT_AVAILABLE');
      }

      // Year rows from another year (e.g. 2568 rows returned when requesting 2575)
      const wrongYearHtml = `<div id="holiday_wrap"><ul><li><em>ธนาคาร</em><em>ราชการ</em></li><li><span class="date">1 มกราคม 2568</span><strong>วันขึ้นปีใหม่</strong><em>วันหยุด</em><em>วันหยุด</em></li></ul></div>`;
      const resWrongYear = parseKapookHolidayHtml(wrongYearHtml, { targetYearCe: 2032 });
      assert.equal(resWrongYear.ok, false);
      if (!resWrongYear.ok) {
        assert.equal(resWrongYear.reasonCode, 'SOURCE_YEAR_NOT_AVAILABLE');
      }

      // HTTP 404 via fetchKapookHolidaySource
      setHolidayDnsLookupForTests(async () => [{ address: '203.150.10.20', family: 4 }]);
      setHolidayHttpFetcherForTests(async () => ({
        status: 404,
        contentType: 'text/html',
        bodyText: 'Not Found',
      }));
      try {
        const res404 = await fetchKapookHolidaySource({ targetYearCe: 2032 });
        assert.equal(res404.ok, false);
        if (!res404.ok) assert.equal(res404.reasonCode, 'SOURCE_YEAR_NOT_AVAILABLE');
      } finally {
        setHolidayHttpFetcherForTests(null);
        setHolidayDnsLookupForTests(null);
      }
    });

    // 10 & 14. Timeout, HTTP 403/500, empty, format change, invalid/corrupted dates
    await t.test('10 & 14. Error reason codes (FETCH_TIMEOUT, SOURCE_ACCESS_RESTRICTED, SOURCE_UNAVAILABLE, SOURCE_EMPTY, SOURCE_FORMAT_CHANGED, SOURCE_VALIDATION_FAILED)', async () => {
      setHolidayDnsLookupForTests(async () => [{ address: '203.150.10.20', family: 4 }]);
      try {
        // FETCH_TIMEOUT
        setHolidaySyncTimeoutMsForTests(40);
        setHolidayHttpFetcherForTests(
          () =>
            new Promise((resolve) =>
              setTimeout(
                () => resolve({ status: 200, contentType: 'text/html', bodyText: REAL_KAPOOK_2569_HTML_FIXTURE }),
                250
              )
            )
        );
        const timeoutRes = await fetchKapookHolidaySource({ targetYearCe: 2026 });
        assert.equal(timeoutRes.ok, false);
        if (!timeoutRes.ok) assert.equal(timeoutRes.reasonCode, 'FETCH_TIMEOUT');
        setHolidaySyncTimeoutMsForTests(null);

        // HTTP 403 -> SOURCE_ACCESS_RESTRICTED
        setHolidayHttpFetcherForTests(async () => ({
          status: 403,
          contentType: 'text/html',
          bodyText: 'Forbidden',
        }));
        const res403 = await fetchKapookHolidaySource({ targetYearCe: 2026 });
        assert.equal(res403.ok, false);
        if (!res403.ok) assert.equal(res403.reasonCode, 'SOURCE_ACCESS_RESTRICTED');

        // HTTP 503 -> SOURCE_UNAVAILABLE
        setHolidayHttpFetcherForTests(async () => ({
          status: 503,
          contentType: 'text/html',
          bodyText: 'Service Unavailable',
        }));
        const res503 = await fetchKapookHolidaySource({ targetYearCe: 2026 });
        assert.equal(res503.ok, false);
        if (!res503.ok) assert.equal(res503.reasonCode, 'SOURCE_UNAVAILABLE');

        // SOURCE_EMPTY
        const emptyRes = parseKapookHolidayHtml('   ', { targetYearCe: 2026 });
        assert.equal(emptyRes.ok, false);
        if (!emptyRes.ok) assert.equal(emptyRes.reasonCode, 'SOURCE_EMPTY');

        // SOURCE_FORMAT_CHANGED (missing #holiday_wrap)
        const formatRes = parseKapookHolidayHtml('<html><body><div>Changed layout</div></body></html>', {
          targetYearCe: 2026,
        });
        assert.equal(formatRes.ok, false);
        if (!formatRes.ok) assert.equal(formatRes.reasonCode, 'SOURCE_FORMAT_CHANGED');

        // 14. Corrupted / impossible Thai date -> SOURCE_VALIDATION_FAILED (no partial rows returned)
        const badDateHtml = `<div id="holiday_wrap"><ul>
          <li><em>ธนาคาร</em><em>ราชการ</em></li>
          <li><span class="date">1 มกราคม 2569</span><strong>วันขึ้นปีใหม่</strong><em>วันหยุด</em><em>วันหยุด</em></li>
          <li><span class="date">30 กุมภาพันธ์ 2569</span><strong>วันหยุดผิดพลาด</strong><em>วันหยุด</em><em>วันหยุด</em></li>
        </ul></div>`;
        const invalidRes = parseKapookHolidayHtml(badDateHtml, { targetYearCe: 2026 });
        assert.equal(invalidRes.ok, false);
        if (!invalidRes.ok) assert.equal(invalidRes.reasonCode, 'SOURCE_VALIDATION_FAILED');
      } finally {
        setHolidaySyncTimeoutMsForTests(null);
        setHolidayHttpFetcherForTests(null);
        setHolidayDnsLookupForTests(null);
      }
    });

    // 11. SSRF & domain/protocol/IP rejection
    await t.test('11. Strict URL & SSRF controls reject http, wildcards, IP literals, query strings & private DNS', async () => {
      setHolidayDnsLookupForTests(async () => [{ address: '203.150.10.20', family: 4 }]);
      try {
        const badUrls = [
          'http://calendar.kapook.com/2569/holiday',
          'https://www.kapook.com/2569/holiday',
          'https://evil.kapook.com/2569/holiday',
          'https://kapook.com/2569/holiday',
          'https://calendar.kapook.com.evil.com/2569/holiday',
          'https://127.0.0.1/2569/holiday',
          'https://169.254.169.254/2569/holiday',
          'https://user:pass@calendar.kapook.com/2569/holiday',
          'https://calendar.kapook.com:8443/2569/holiday',
          'https://calendar.kapook.com/2569/holiday?redirect=http://127.0.0.1',
          'https://calendar.kapook.com/admin',
        ];
        for (const u of badUrls) {
          const check = await validateKapookHolidayUrl(u);
          assert.equal(check.ok, false, `Must reject disallowed Kapook URL: ${u}`);
          assert.equal(check.errorCode, 'SOURCE_NOT_ALLOWED');
        }

        // Private IP DNS rebinding check
        setHolidayDnsLookupForTests(async () => [{ address: '10.0.0.5', family: 4 }]);
        const privateDnsCheck = await validateKapookHolidayUrl('https://calendar.kapook.com/2569/holiday');
        assert.equal(privateDnsCheck.ok, false);
        assert.equal(privateDnsCheck.errorCode, 'SOURCE_NOT_ALLOWED');
        assert.equal(privateDnsCheck.detailCode, 'SSRF_PRIVATE_IP_BLOCKED');

        // API sync-now endpoint also rejects disallowed Kapook URL with HTTP 400 + audit log
        const apiRejectRes = await apiCall(baseUrl, '/api/Sam_Att/holidays/sync-now', {
          method: 'POST',
          token: staffToken,
          body: {
            sourceAdapter: 'KAPOOK_HOLIDAY_CALENDAR',
            targetYearBe: 2569,
            sourceUrl: 'https://www.kapook.com/2569/holiday',
          },
        });
        assert.equal(apiRejectRes.status, 400);
        assert.equal(apiRejectRes.data.error, 'SOURCE_NOT_ALLOWED');
      } finally {
        setHolidayDnsLookupForTests(null);
      }
    });

    // 12, 13, 16, 17. End-to-end Sync -> Stage Preview -> Diff (NEW/DUPLICATE/CHANGED/CANCELLED/Manual Protected) -> HR Approval -> Audit Logs & RBAC
    await t.test('12, 13, 16, 17. End-to-end staging, Diff categories, zero auto-DB write, manual/cancelled preservation, RBAC & Audit logs', async () => {
      // Seed 2026 holidays in isolated DB to test DUPLICATE, CHANGED (manual protected), and CANCELLED (missing from Kapook)
      await dbExecute(
        `INSERT OR REPLACE INTO hospital_holidays (
          holiday_date, holiday_name, category, scope_type, override_policy, is_active, created_by
        ) VALUES
          ('2026-01-01', 'วันขึ้นปีใหม่', 'NATIONAL', 'ALL', 'EXEMPT', 1, 'admin'),
          ('2026-04-13', 'วันสงกรานต์ (HR แก้ไขเอง)', 'NATIONAL', 'ALL', 'EXEMPT', 1, 'admin'),
          ('2026-11-20', 'วันหยุดเดิมที่ถูกยกเลิกจากแหล่งอ้างอิง', 'NATIONAL', 'ALL', 'EXEMPT', 1, 'admin')`
      );

      const liveBefore = await loadHospitalHolidaysForRange('2026-01-01', '2026-12-31');
      const liveDatesBefore = new Set(liveBefore.map((h) => h.holiday_date));

      // RBAC: GENERAL_USER must be blocked (403)
      const rbacBlocked = await apiCall(baseUrl, '/api/Sam_Att/holidays/sync-now', {
        method: 'POST',
        token: generalToken,
        body: { sourceAdapter: 'KAPOOK_HOLIDAY_CALENDAR', targetYearBe: 2569 },
      });
      assert.equal(rbacBlocked.status, 403);

      // GET /holidays/sync-settings reports kapookDefaultSource while preserving legacy sourceStatus=SOURCE_NOT_CONFIGURED when custom URL unset
      const settingsRes = await apiCall(baseUrl, '/api/Sam_Att/holidays/sync-settings', {
        token: staffToken,
      });
      assert.equal(settingsRes.status, 200);
      assert.equal(settingsRes.data.sourceStatus, 'SOURCE_NOT_CONFIGURED');
      assert.equal(settingsRes.data.kapookDefaultSource?.sourceName, KAPOOK_SOURCE_NAME);
      assert.equal(settingsRes.data.kapookDefaultSource?.classification, KAPOOK_SOURCE_CLASSIFICATION);
      assert.equal(settingsRes.data.kapookDefaultSource?.allowedHostname, KAPOOK_ALLOWED_HOSTNAME);

      setHolidayDnsLookupForTests(async () => [{ address: '203.150.10.20', family: 4 }]);
      setHolidayHttpFetcherForTests(async (url) => {
        assert.equal(url, 'https://calendar.kapook.com/2569/holiday');
        return {
          status: 200,
          contentType: 'text/html; charset=utf-8',
          bodyText: REAL_KAPOOK_2569_HTML_FIXTURE,
        };
      });

      try {
        const syncRes = await apiCall(baseUrl, '/api/Sam_Att/holidays/sync-now', {
          method: 'POST',
          token: staffToken,
          body: {
            sourceAdapter: 'KAPOOK_HOLIDAY_CALENDAR',
            targetYearBe: 2569,
          },
        });
        assert.equal(syncRes.status, 200, JSON.stringify(syncRes.data));
        assert.equal(syncRes.data.status, 'STAGED_PENDING_APPROVAL');
        assert.equal(syncRes.data.sourceClassification, 'THIRD_PARTY_REFERENCE');
        assert.equal(syncRes.data.sourceUrl, 'https://calendar.kapook.com/2569/holiday');
        assert.equal(syncRes.data.itemsFound, 22);
        assert.equal(syncRes.data.excludedBankOnlyCount, 2);
        assert.ok(syncRes.data.summary.newCount >= 1);
        assert.equal(syncRes.data.summary.duplicateCount, 1); // 2026-01-01
        assert.equal(syncRes.data.summary.changedCount, 1); // 2026-04-13
        assert.equal(syncRes.data.summary.cancelledCount, 1); // 2026-11-20 missing from Kapook

        // Zero DB mutation BEFORE HR approval!
        const liveAfterSync = await loadHospitalHolidaysForRange('2026-01-01', '2026-12-31');
        assert.deepEqual(
          new Set(liveAfterSync.map((h) => h.holiday_date)),
          liveDatesBefore,
          'Sync preview MUST NOT mutate hospital_holidays before HR approval'
        );

        // Fetch batch details and inspect CANCELLED & Manual Protected flags
        const batchDetail = await apiCall(
          baseUrl,
          `/api/Sam_Att/holidays/import-batches/${syncRes.data.batchId}`,
          { token: staffToken }
        );
        assert.equal(batchDetail.status, 200);
        const items: any[] = batchDetail.data.items;
        const cancelledItem = items.find((i) => i.holiday_date === '2026-11-20');
        assert.equal(cancelledItem?.diff_status, 'CANCELLED');

        // Approve only NEW items (e.g. 2026-05-13 Ploughing Day & 2026-12-16 Special)
        const newIdsToApprove = items
          .filter((i) => i.diff_status === 'NEW')
          .map((i) => Number(i.id));
        const approveRes = await apiCall(
          baseUrl,
          `/api/Sam_Att/holidays/import/${syncRes.data.batchId}/approve`,
          {
            method: 'POST',
            token: adminToken,
            body: {
              itemIds: newIdsToApprove,
              previewDigest: batchDetail.data.previewDigest,
            },
          }
        );
        assert.equal(approveRes.status, 200, JSON.stringify(approveRes.data));
        assert.equal(approveRes.data.historicalAttendanceAutoRecalculated, false);

        // Verify approved holidays are now live, manual 2026-04-13 preserved, missing 2026-11-20 preserved, bank-only 2026-05-01 NEVER inserted
        const liveAfterApprove = await loadHospitalHolidaysForRange('2026-01-01', '2026-12-31');
        const liveMap = new Map(liveAfterApprove.map((h) => [h.holiday_date, h]));
        assert.equal(liveMap.has('2026-05-13'), true);
        assert.equal(liveMap.has('2026-12-16'), true);
        assert.equal(liveMap.has('2026-05-01'), false);
        assert.equal(liveMap.get('2026-04-13')?.holiday_name, 'วันสงกรานต์ (HR แก้ไขเอง)');
        assert.equal(
          liveMap.get('2026-11-20')?.holiday_name,
          'วันหยุดเดิมที่ถูกยกเลิกจากแหล่งอ้างอิง',
          'Missing/CANCELLED holiday from source must NOT be auto-deleted'
        );

        // Verify audit logs created
        const auditRows = await dbQuery<{ action: string }>(
          `SELECT action FROM audit_logs
           WHERE action IN ('HOLIDAY_SYNC_FETCH_PREVIEW', 'HOLIDAY_SYNC_FETCH_FAILED', 'HOLIDAY_IMPORT_BATCH_APPROVED')`
        );
        const actions = new Set(auditRows.map((a) => a.action));
        assert.ok(actions.has('HOLIDAY_SYNC_FETCH_PREVIEW'));
        assert.ok(actions.has('HOLIDAY_SYNC_FETCH_FAILED'));
        assert.ok(actions.has('HOLIDAY_IMPORT_BATCH_APPROVED'));
      } finally {
        setHolidayHttpFetcherForTests(null);
        setHolidayDnsLookupForTests(null);
      }
    });

    // 18. UI renders Kapook default source, auto-updates URL on BE year change, shows disclaimer & connection status
    await t.test('18. Frontend HospitalHolidaysTab displays Kapook default source, BE-year auto-URL & third-party disclaimer', async () => {
      const origFetch = (globalThis as any).fetch;
      let postedSyncBody: any = null;

      (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.includes('/holidays/sync-settings')) {
          return new Response(
            JSON.stringify({
              settings: {
                id: 1,
                is_enabled: 0,
                frequency: 'MANUAL',
                official_source_url: null,
                source_name: 'แหล่งข้อมูลวันหยุดราชการ',
                last_status: 'SOURCE_NOT_CONFIGURED',
              },
              sourceStatus: 'SOURCE_NOT_CONFIGURED',
              autoSyncSupported: false,
              allowedDomains: ['soc.go.th', 'thaigov.go.th', 'ratchakitcha.soc.go.th', 'data.go.th'],
              kapookDefaultSource: {
                adapter: 'KAPOOK_HOLIDAY_CALENDAR',
                sourceName: KAPOOK_SOURCE_NAME,
                sourceType: 'HTML',
                classification: KAPOOK_SOURCE_CLASSIFICATION,
                allowedHostname: KAPOOK_ALLOWED_HOSTNAME,
                defaultTargetYearCe: 2026,
                defaultTargetYearBe: 2569,
                defaultUrl: 'https://calendar.kapook.com/2569/holiday',
                disclaimerThai:
                  'ข้อมูลนี้ดึงจากแหล่งอ้างอิงภายนอก (Kapook Holiday Calendar · Third-Party Reference) ไม่ใช่ประกาศราชกิจจานุเบกษาโดยตรง',
              },
              recentRuns: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (u.includes('/holidays/import-batches/88')) {
          return new Response(
            JSON.stringify({
              batch: {
                id: 88,
                status: 'PENDING_APPROVAL',
                source_name: KAPOOK_SOURCE_NAME,
                source_url: 'https://calendar.kapook.com/2569/holiday',
                total_items: 22,
                new_count: 20,
                changed_count: 1,
                cancelled_count: 1,
                duplicate_count: 1,
                conflict_count: 0,
                invalid_count: 0,
              },
              items: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (u.includes('/holidays/import-batches')) {
          return new Response(JSON.stringify({ batches: [], syncRuns: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (u.includes('/holidays/sync-now')) {
          postedSyncBody = init?.body ? JSON.parse(String(init.body)) : null;
          return new Response(
            JSON.stringify({
              status: 'STAGED_PENDING_APPROVAL',
              batchId: 88,
              itemsFound: 22,
              excludedBankOnlyCount: 2,
              duplicateCheck: {
                newCount: 20,
                changedCount: 1,
                duplicateCount: 1,
                conflictCount: 0,
                cancelledCount: 1,
              },
              message: 'ดึงข้อมูล Kapook สำเร็จ (รอ HR อนุมัติ)',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const container = fakeDom.createContainer();
      const root = createRoot(container as unknown as HTMLElement);
      try {
        await act(async () => {
          root.render(
            React.createElement(
              ToastProvider,
              null,
              React.createElement(HospitalHolidaysTab, {
                canEdit: true,
                isAdmin: false,
                departments: ['กลุ่มงานพยาบาล'],
                personnel: [],
              })
            )
          );
        });
        await flushRender();

        const syncTabBtns = container.findButtonsByText('ซิงค์ราชการ (HTTPS)');
        assert.ok(syncTabBtns.length >= 1);
        await act(async () => {
          syncTabBtns[0].click();
        });
        await flushRender();

        const kapookPanel = findByTestId(container, 'holiday-kapook-source-panel');
        assert.ok(kapookPanel, 'Kapook default panel must be rendered by default');
        assert.ok(kapookPanel.textContent.includes('Kapook Holiday Calendar'));
        assert.ok(kapookPanel.textContent.includes('THIRD_PARTY_REFERENCE'));

        const generatedUrlInput = findByTestId(container, 'holiday-kapook-generated-url');
        assert.ok(generatedUrlInput);
        assert.equal(generatedUrlInput.value, 'https://calendar.kapook.com/2569/holiday');

        const disclaimerEl = findByTestId(container, 'holiday-kapook-disclaimer');
        assert.ok(disclaimerEl, 'Third-party reference disclaimer must be rendered');
        assert.ok(disclaimerEl.textContent.includes('แหล่งข้อมูลอ้างอิงภายนอก'));

        // Change BE Year selector to 2027 (2570) -> URL auto-updates without typing
        const yearSelect = findByTestId(container, 'holiday-kapook-year-select');
        assert.ok(yearSelect);
        await act(async () => {
          yearSelect.value = '2027';
          const changeEvt = new FakeEvent('change', { bubbles: true, cancelable: true });
          yearSelect.dispatchEvent(changeEvt);
        });
        await flushRender(15);
        assert.equal(generatedUrlInput.value, 'https://calendar.kapook.com/2570/holiday');

        // Click sync button -> submits KAPOOK_HOLIDAY_CALENDAR for 2570 cleanly
        const syncBtn = findByTestId(container, 'holiday-sync-run-btn');
        assert.ok(syncBtn);
        await act(async () => {
          syncBtn.click();
        });
        await flushRender();
        assert.equal(postedSyncBody?.sourceAdapter, 'KAPOOK_HOLIDAY_CALENDAR');
        assert.equal(postedSyncBody?.targetYearBe, 2570);
        assert.equal(postedSyncBody?.sourceUrl, 'https://calendar.kapook.com/2570/holiday');
      } finally {
        (globalThis as any).fetch = origFetch;
        await act(async () => {
          root.unmount();
        });
        container.parentNode?.removeChild(container);
      }
    });
  } finally {
    setHolidaySyncTimeoutMsForTests(null);
    setHolidayHttpFetcherForTests(null);
    setHolidayDnsLookupForTests(null);
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    try {
      if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    } catch {
      // ignore
    }
  }
});
