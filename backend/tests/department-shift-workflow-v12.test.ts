/**
 * ============================================================================
 * MASTER UX/UI & WORKFLOW SIMPLIFICATION V1.2 — TEST SUITE
 * ไฟล์: backend/tests/department-shift-workflow-v12.test.ts
 * ============================================================================
 * ครอบคลุมครบทุกข้อกำหนด V1.2 (Option C — Scoped Department Shift Workflow):
 *  - Navigation & Route Preservation (7 TOP_NAV_GROUPS, no menu deletion)
 *  - Approach 7A RBAC (default false, ADMIN-only toggle, audit log, fail-closed 403)
 *  - HOSOffice department_code canonical resolution & uncoded fail-closed guard
 *  - XLSX ZIP / Bomb / Path-Traversal / Macro / External-Links hardening + Template export
 *  - Isolated Draft Processing (closing result does not overwrite active submission)
 *  - Duplicate identical file SHA guard + Revision Superceded lifecycle
 *  - Cross-department row rejection + Out-of-period + Overlap + Inactive personnel checks
 *  - HR Overview / Batch-Process / Stale Snapshot Guard (409 STALE_HR_BATCH_REPROCESS_REQUIRED)
 *  - Partial Department Confirmation (HR_PROCESSED only, skips NOT_SUBMITTED & ISSUE_FOUND)
 *  - Conflict Policy REPLACE_DATE + shift_cancellation_logs + Attendance Protection Rollback
 *  - attendance_periods NEVER auto-closed on partial confirm; closed period blocks write (409)
 *  - Purple Enterprise UI compliance (zero blue/indigo, zero invalid text-[Npx], zero scrollIntoView)
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const TEST_DB_FILE = path.join(
  os.tmpdir(),
  `sam_att_v12_dept_shift_${process.pid}_${Date.now()}.sqlite`
);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_FILE;
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.JWT_SECRET = 'v12-department-shift-test-secret-key-2026';
process.env.SCANNER_SYNC_ENABLED = 'false';
process.env.SCANNER_AUTO_SCHEDULER_ENABLED = 'false';
process.env.HOSOFFICE_DB_HOST = 'CHANGE_ME';
process.env.HOSOFFICE_DB_PASSWORD = 'CHANGE_ME';

import { createExpressApp } from '../src/app.ts';
import {
  closeDatabaseConnections,
  resetSqliteInstanceForTests,
  runMigrations,
  seedBaselineAndSyntheticData,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import {
  buildXlsxBufferFromRows,
  extractScheduleRecordsFromXlsxBuffer,
  readZipArchiveEntries,
} from '../src/utils/xlsx.ts';
import {
  startIsolatedTestServer,
  type IsolatedHttpTestServer,
} from './helpers/httpTestServer.ts';
import {
  TOP_NAV_GROUPS,
  getVisibleTopNavGroups,
} from '../../frontend/src/components/layout/Sidebar.tsx';

let testServer: IsolatedHttpTestServer | null = null;
let adminToken = '';
let staffToken = '';
let userToken = '';
let opdSubmitToken = '';
let erSubmitToken = '';
let uncodedUserToken = '';
let unlinkedUserToken = '';

let shiftMorningCode = 'M';
let shiftAfternoonCode = 'A';
let shiftNightCode = 'N';

const TEST_PERIOD_YM = '2026-08';

async function apiCall(
  routePath: string,
  options: { method?: string; token?: string; body?: unknown } = {}
) {
  if (!testServer) throw new Error('Isolated HTTP test server is not initialized');
  return await testServer.request(routePath, {
    method: options.method || 'GET',
    token: options.token,
    body: options.body,
  });
}

function buildMinimalZipWithEntries(
  entries: Array<{ name: string; data: Buffer; compress?: boolean }>
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const compressed = entry.compress ? zlib.deflateRawSync(uncompressed) : uncompressed;
    const method = entry.compress ? 8 : 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const localRecord = Buffer.concat([localHeader, nameBuf, compressed]);
    localParts.push(localRecord);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(Buffer.concat([centralHeader, nameBuf]));
    offset += localRecord.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function makeShiftXlsxBase64(
  rows: Array<{ personId: string; workDate: string; shiftCode: string; note?: string }>
): string {
  const matrix: string[][] = [
    ['person_id', 'work_date', 'shift_code', 'note'],
    ...rows.map((r) => [r.personId, r.workDate, r.shiftCode, r.note || '']),
  ];
  return buildXlsxBufferFromRows('ตารางเวร', matrix).toString('base64');
}

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

describe('MASTER UX/UI & WORKFLOW SIMPLIFICATION V1.2 — Department Shift Workflow', () => {
  before(async () => {
    resetSqliteInstanceForTests(TEST_DB_FILE);
    await runMigrations();
    await seedBaselineAndSyntheticData();

    // Seed an additional uncoded personnel record & inactive personnel record for edge testing
    await dbExecute(
      `INSERT IGNORE INTO personnel (
        person_id, fingle_id, title_name, first_name, last_name, full_name,
        position_name, department_code, department_name, work_group_name,
        personnel_type_code, personnel_type_name, is_active, mapping_status
      ) VALUES
      ('SAM-P901', '9901', 'น.ส.', 'ไร้รหัส', 'หน่วยงาน', 'น.ส.ไร้รหัส หน่วยงาน', 'พยาบาลวิชาชีพ', NULL, 'กลุ่มงานไม่ระบุรหัส', 'กลุ่มงานการพยาบาล', 'CIVIL_SERVANT', 'ข้าราชการ', 1, 'VALID'),
      ('SAM-P902', '9902', 'นาย', 'พ้นสภาพ', 'ทดสอบ', 'นายพ้นสภาพ ทดสอบ', 'พนักงานทั่วไป', 'DEP-OPD', 'กลุ่มงานการแพทย์ / ผู้ป่วยนอก (OPD)', 'กลุ่มงานการแพทย์', 'CIVIL_SERVANT', 'ข้าราชการ', 0, 'VALID')`
    );

    const app = createExpressApp();
    testServer = await startIsolatedTestServer(app);

    const [adminLogin, staffLogin, userLogin] = await Promise.all([
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'Admin@SamAtt2026' },
      }),
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
      }),
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'user1003', password: 'User@SamAtt2026' },
      }),
    ]);

    assert.equal(adminLogin.status, 200);
    assert.equal(staffLogin.status, 200);
    assert.equal(userLogin.status, 200);
    adminToken = adminLogin.data.token;
    staffToken = staffLogin.data.token;
    userToken = userLogin.data.token;

    // Fetch active shifts so we use exact shift_codes seeded in DB
    const shiftsRes = await apiCall('/api/Sam_Att/shifts', { token: adminToken });
    assert.equal(shiftsRes.status, 200);
    const activeShifts = (shiftsRes.data.items || []).filter(
      (s: any) => Number(s.is_active ?? 1) === 1
    );
    assert.ok(activeShifts.length >= 2, 'Expected at least 2 active shift templates');
    shiftMorningCode = String(activeShifts[0].shift_code);
    shiftAfternoonCode = String(activeShifts[1].shift_code);
    shiftNightCode = String((activeShifts[2] || activeShifts[1]).shift_code);

    // Create dedicated test users via ADMIN API:
    // 1) OPD submitter (SAM-P001)
    // 2) ER submitter (SAM-P002)
    // 3) Uncoded department user (SAM-P901, with flag enabled to prove fail-closed 403!)
    // 4) Unlinked user (approvedPersonId = null, with flag enabled to prove fail-closed 403!)
    const createdUsers = await Promise.all([
      apiCall('/api/Sam_Att/users', {
        method: 'POST',
        token: adminToken,
        body: {
          username: 'opd_submitter',
          password: 'Submit@SamAtt2026',
          displayName: 'หัวหน้าเวร OPD',
          role: 'GENERAL_USER',
          approvedPersonId: 'SAM-P001',
          canSubmitDepartmentShift: true,
        },
      }),
      apiCall('/api/Sam_Att/users', {
        method: 'POST',
        token: adminToken,
        body: {
          username: 'er_submitter',
          password: 'Submit@SamAtt2026',
          displayName: 'หัวหน้าเวร ER',
          role: 'GENERAL_USER',
          approvedPersonId: 'SAM-P002',
          canSubmitDepartmentShift: true,
        },
      }),
      apiCall('/api/Sam_Att/users', {
        method: 'POST',
        token: adminToken,
        body: {
          username: 'uncoded_dept_user',
          password: 'Submit@SamAtt2026',
          displayName: 'ผู้ใช้ไม่มีรหัสหน่วยงาน',
          role: 'GENERAL_USER',
          approvedPersonId: 'SAM-P901',
          canSubmitDepartmentShift: true,
        },
      }),
      apiCall('/api/Sam_Att/users', {
        method: 'POST',
        token: adminToken,
        body: {
          username: 'unlinked_dept_user',
          password: 'Submit@SamAtt2026',
          displayName: 'ผู้ใช้ยังไม่ผูกบุคลากร',
          role: 'GENERAL_USER',
          approvedPersonId: null,
          canSubmitDepartmentShift: true,
        },
      }),
    ]);

    for (const r of createdUsers) {
      assert.equal(r.status, 201, `Expected 201 creating test user, got ${r.status}: ${r.rawText}`);
    }

    const [opdLogin, erLogin, uncodedLogin, unlinkedLogin] = await Promise.all([
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'opd_submitter', password: 'Submit@SamAtt2026' },
      }),
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'er_submitter', password: 'Submit@SamAtt2026' },
      }),
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'uncoded_dept_user', password: 'Submit@SamAtt2026' },
      }),
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'unlinked_dept_user', password: 'Submit@SamAtt2026' },
      }),
    ]);

    opdSubmitToken = opdLogin.data.token;
    erSubmitToken = erLogin.data.token;
    uncodedUserToken = uncodedLogin.data.token;
    unlinkedUserToken = unlinkedLogin.data.token;
  });

  after(async () => {
    if (testServer) {
      await testServer.close();
      testServer = null;
    }
    await closeDatabaseConnections();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        if (fs.existsSync(`${TEST_DB_FILE}${suffix}`)) {
          fs.unlinkSync(`${TEST_DB_FILE}${suffix}`);
        }
      } catch {
        // ignore cleanup error
      }
    }
  });

  test('1. Navigation uses 5 V1.3 TOP_NAV_GROUPS, 4-tier visibility, and preserves V1.2 department shift UI components', () => {
    assert.equal(TOP_NAV_GROUPS.length, 5);
    const allKeys = TOP_NAV_GROUPS.flatMap((g) =>
      g.items.flatMap((i) => [i.key, ...(i.matchViews ?? [])])
    );
    assert.ok(allKeys.includes('myAttendance'));
    assert.ok(allKeys.includes('shifts'));
    assert.ok(allKeys.includes('adminUsers'));

    const deptSubmitGroups = getVisibleTopNavGroups('GENERAL_USER', { canSubmitDepartmentShift: true });
    assert.equal(deptSubmitGroups.length, 3);
    assert.ok(deptSubmitGroups.some((g) => g.id === 'top_shifts'));

    const adminViewsSrc = readSource('frontend/src/pages/AdminViews.tsx');
    assert.ok(adminViewsSrc.includes('อนุญาตให้ส่งข้อมูลตารางเวรของหน่วยงาน'));

    const myAttSrc = readSource('frontend/src/pages/MyAttendanceView.tsx');
    assert.ok(myAttSrc.includes('ส่งข้อมูลตารางเวร'));
    assert.ok(myAttSrc.includes('DepartmentShiftSubmitWorkspace'));

    const shiftsSrc = readSource('frontend/src/pages/ShiftsView.tsx');
    assert.ok(shiftsSrc.includes('SUBMISSIONS_HR'));
    assert.ok(shiftsSrc.includes('ส่งข้อมูลตารางเวรหน่วยงาน'));
    assert.ok(shiftsSrc.includes('HrShiftSubmissionsWorkspace'));
  });

  test('2. RBAC Approach 7A: default false, ADMIN toggle + audit log, non-ADMIN blocked, fail-closed 403 for ineligible users', async () => {
    // user1003 defaults to canSubmitDepartmentShift === false
    const meDefault = await apiCall('/api/Sam_Att/auth/me', { token: userToken });
    assert.equal(meDefault.status, 200);
    assert.equal(meDefault.data.user.canSubmitDepartmentShift, false);
    assert.equal(meDefault.data.user.departmentSubmitEligibility.allowed, false);
    assert.equal(meDefault.data.user.departmentSubmitEligibility.reasonCode, 'PERMISSION_DISABLED');

    // Unauthorized general user gets 403 on status/template/process/submit
    const deniedStatus = await apiCall(`/api/Sam_Att/shift-submissions/my-department/status?periodYm=${TEST_PERIOD_YM}`, {
      token: userToken,
    });
    assert.equal(deniedStatus.status, 403);
    assert.equal(deniedStatus.data.error, 'FORBIDDEN_DEPARTMENT_SUBMIT');

    // HR (RESPONSIBLE_STAFF) cannot edit users / grant canSubmitDepartmentShift
    const staffDeniedUserEdit = await apiCall(`/api/Sam_Att/users/${meDefault.data.user.id}`, {
      method: 'PUT',
      token: staffToken,
      body: {
        displayName: 'Hack',
        role: 'GENERAL_USER',
        approvedPersonId: 'SAM-P003',
        isActive: true,
        canSubmitDepartmentShift: true,
      },
    });
    assert.equal(staffDeniedUserEdit.status, 403);

    // ADMIN can grant & revoke canSubmitDepartmentShift and writes USER_DEPARTMENT_SUBMIT_PERMISSION_UPDATED
    const grantRes = await apiCall(`/api/Sam_Att/users/${meDefault.data.user.id}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        displayName: meDefault.data.user.displayName,
        role: 'GENERAL_USER',
        approvedPersonId: 'SAM-P003',
        isActive: true,
        canSubmitDepartmentShift: true,
      },
    });
    assert.equal(grantRes.status, 200);

    const meGranted = await apiCall('/api/Sam_Att/auth/me', { token: userToken });
    assert.equal(meGranted.data.user.canSubmitDepartmentShift, true);
    assert.equal(meGranted.data.user.departmentSubmitEligibility.allowed, true);
    assert.equal(meGranted.data.user.departmentSubmitEligibility.departmentCode, 'DEP-ADM');

    // Revoke back so DEP-ADM remains NOT_SUBMITTED for partial confirmation test later
    const revokeRes = await apiCall(`/api/Sam_Att/users/${meDefault.data.user.id}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        displayName: meDefault.data.user.displayName,
        role: 'GENERAL_USER',
        approvedPersonId: 'SAM-P003',
        isActive: true,
        canSubmitDepartmentShift: false,
      },
    });
    assert.equal(revokeRes.status, 200);

    const auditRows = await dbQuery<{ action: string }>(
      "SELECT action FROM audit_logs WHERE action = 'USER_DEPARTMENT_SUBMIT_PERMISSION_UPDATED' ORDER BY id DESC LIMIT 5"
    );
    assert.ok(auditRows.length >= 2, 'Expected permission toggle audit logs');

    // Unlinked user & uncoded department user fail closed with 403 even though flag is 1
    const unlinkedStatus = await apiCall(`/api/Sam_Att/shift-submissions/my-department/status?periodYm=${TEST_PERIOD_YM}`, {
      token: unlinkedUserToken,
    });
    assert.equal(unlinkedStatus.status, 403);
    assert.equal(unlinkedStatus.data.error, 'PERSON_MAPPING_REQUIRED');

    const uncodedStatus = await apiCall(`/api/Sam_Att/shift-submissions/my-department/status?periodYm=${TEST_PERIOD_YM}`, {
      token: uncodedUserToken,
    });
    assert.equal(uncodedStatus.status, 403);
    assert.equal(uncodedStatus.data.error, 'DEPARTMENT_IDENTITY_UNRESOLVED');

    // General user cannot access HR endpoints
    const hrOverviewDenied = await apiCall(`/api/Sam_Att/shift-submissions/hr/overview?periodYm=${TEST_PERIOD_YM}`, {
      token: opdSubmitToken,
    });
    assert.equal(hrOverviewDenied.status, 403);
  });

  test('3. Template XLSX export + XLSX ZIP hardening (invalid zip, traversal, macro, external links, zip bomb)', async () => {
    assert.ok(testServer);
    // Download real template.xlsx as OPD submitter (should contain OPD personnel, NOT ER personnel)
    const templateHttpRes = await fetch(
      `${testServer.baseUrl}/api/Sam_Att/shift-submissions/template.xlsx?periodYm=${TEST_PERIOD_YM}`,
      {
        headers: { Authorization: `Bearer ${opdSubmitToken}`, Connection: 'close' },
      }
    );
    assert.equal(templateHttpRes.status, 200);
    const tplBuf = Buffer.from(await templateHttpRes.arrayBuffer());
    const entries = readZipArchiveEntries(tplBuf);
    assert.ok(entries.has('[Content_Types].xml'));
    const parsedRows = extractScheduleRecordsFromXlsxBuffer(tplBuf);
    assert.ok(parsedRows.some((r) => r.personId === 'SAM-P001'));
    assert.ok(!parsedRows.some((r) => r.personId === 'SAM-P002'), 'Template must be scoped to user department');

    // 1) Invalid zip
    const badZipRes = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'corrupt.xlsx',
        fileBase64: Buffer.from('not-a-zip-file').toString('base64'),
      },
    });
    assert.equal(badZipRes.status, 400);

    // 2) Path traversal
    const traversalZip = buildMinimalZipWithEntries([
      { name: '../evil.xml', data: Buffer.from('<evil/>') },
    ]);
    const traversalRes = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'traversal.xlsx',
        fileBase64: traversalZip.toString('base64'),
      },
    });
    assert.equal(traversalRes.status, 400);

    // 3) Macro vbaProject.bin
    const macroZip = buildMinimalZipWithEntries([
      { name: 'xl/vbaProject.bin', data: Buffer.from('macro') },
    ]);
    const macroRes = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'macro.xlsx',
        fileBase64: macroZip.toString('base64'),
      },
    });
    assert.equal(macroRes.status, 400);

    // 4) External links
    const extLinkZip = buildMinimalZipWithEntries([
      { name: 'xl/externalLinks/externalLink1.xml', data: Buffer.from('<ext/>') },
    ]);
    const extRes = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'ext.xlsx',
        fileBase64: extLinkZip.toString('base64'),
      },
    });
    assert.equal(extRes.status, 400);

    // 5) Zip bomb (>10MB entry uncompressed)
    const bigEntry = Buffer.alloc(10 * 1024 * 1024 + 1024, 0x41);
    const bombZip = buildMinimalZipWithEntries([
      { name: 'xl/worksheets/sheet1.xml', data: bigEntry, compress: true },
    ]);
    const bombRes = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'bomb.xlsx',
        fileBase64: bombZip.toString('base64'),
      },
    });
    assert.equal(bombRes.status, 400);
  });

  test('4. Validation rules: cross-dept, inactive personnel, out-of-period date, invalid shift, duplicate in file; isolated Draft does not overwrite active submission', async () => {
    // Upload file with multiple deliberate errors -> creates DRAFT_ISSUE, canSubmitToHr === false
    const badRowsB64 = makeShiftXlsxBase64([
      { personId: 'SAM-P002', workDate: `${TEST_PERIOD_YM}-05`, shiftCode: shiftMorningCode }, // Wrong dept (ER)
      { personId: 'SAM-P902', workDate: `${TEST_PERIOD_YM}-05`, shiftCode: shiftMorningCode }, // Inactive personnel
      { personId: 'SAM-P001', workDate: '2026-09-01', shiftCode: shiftMorningCode }, // Out of period
      { personId: 'SAM-P001', workDate: `${TEST_PERIOD_YM}-06`, shiftCode: 'NO_SUCH_SHIFT' }, // Invalid shift
      { personId: 'SAM-P001', workDate: `${TEST_PERIOD_YM}-07`, shiftCode: shiftMorningCode },
      { personId: 'SAM-P001', workDate: `${TEST_PERIOD_YM}-07`, shiftCode: shiftAfternoonCode }, // Duplicate date+shift or overlap
    ]);

    const badDraftRes = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'opd_bad_draft.xlsx',
        fileBase64: badRowsB64,
      },
    });
    assert.equal(badDraftRes.status, 200);
    assert.equal(badDraftRes.data.canSubmitToHr, false);
    assert.equal(badDraftRes.data.batch.status, 'DRAFT_ISSUE');
    assert.ok(badDraftRes.data.batch.invalidRows >= 4);

    // Attempting to submit DRAFT_ISSUE must be rejected with 400/409
    const blockedSubmit = await apiCall('/api/Sam_Att/shift-submissions/my-department/submit', {
      method: 'POST',
      token: opdSubmitToken,
      body: { draftBatchId: badDraftRes.data.batch.id },
    });
    assert.equal(blockedSubmit.status, 400);
    assert.equal(blockedSubmit.data.error, 'DRAFT_HAS_VALIDATION_ERRORS');

    // Now upload a clean OPD file & submit as Rev.1
    const opdValidV1B64 = makeShiftXlsxBase64([
      { personId: 'SAM-P001', workDate: `${TEST_PERIOD_YM}-05`, shiftCode: shiftMorningCode, note: 'OPD v1' },
      { personId: 'SAM-P004', workDate: `${TEST_PERIOD_YM}-05`, shiftCode: shiftAfternoonCode, note: 'OPD v1' },
    ]);
    const opdDraft1 = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'opd_aug_v1.xlsx',
        fileBase64: opdValidV1B64,
      },
    });
    assert.equal(opdDraft1.status, 200);
    assert.equal(opdDraft1.data.canSubmitToHr, true);

    const submit1 = await apiCall('/api/Sam_Att/shift-submissions/my-department/submit', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        draftBatchId: opdDraft1.data.batch.id,
        idempotencyKey: 'opd-v1-idem-1',
      },
    });
    assert.equal(submit1.status, 200);
    assert.equal(submit1.data.batch.status, 'SUBMITTED');
    assert.ok(submit1.data.batch.revisionNo >= 1);

    // Idempotent replay of submit returns same batch
    const submit1Replay = await apiCall('/api/Sam_Att/shift-submissions/my-department/submit', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        draftBatchId: opdDraft1.data.batch.id,
        idempotencyKey: 'opd-v1-idem-1',
      },
    });
    assert.equal(submit1Replay.status, 200);
    assert.equal(submit1Replay.data.idempotentReplay, true);

    // Identical SHA file uploaded & submitted again must be blocked (DUPLICATE_SUBMISSION_FILE)
    const dupDraft = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'opd_aug_v1_copy.xlsx',
        fileBase64: opdValidV1B64,
      },
    });
    assert.equal(dupDraft.status, 200);
    const dupSubmit = await apiCall('/api/Sam_Att/shift-submissions/my-department/submit', {
      method: 'POST',
      token: opdSubmitToken,
      body: { draftBatchId: dupDraft.data.batch.id },
    });
    assert.equal(dupSubmit.status, 409);
    assert.equal(dupSubmit.data.error, 'DUPLICATE_SUBMISSION_FILE');

    // Upload a DIFFERENT valid draft WITHOUT clicking submit -> active submission MUST STILL be Rev.1!
    const opdDraft2 = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'opd_aug_draft_only.xlsx',
        fileBase64: makeShiftXlsxBase64([
          { personId: 'SAM-P001', workDate: `${TEST_PERIOD_YM}-08`, shiftCode: shiftMorningCode },
        ]),
      },
    });
    assert.equal(opdDraft2.status, 200);

    const statusCheck = await apiCall(
      `/api/Sam_Att/shift-submissions/my-department/status?periodYm=${TEST_PERIOD_YM}`,
      { token: opdSubmitToken }
    );
    assert.equal(statusCheck.status, 200);
    assert.equal(statusCheck.data.activeSubmission.id, submit1.data.batch.id);
    assert.equal(statusCheck.data.activeSubmission.fileName, 'opd_aug_v1.xlsx');

    // ER cannot view OPD's batch result (403 FORBIDDEN_CROSS_DEPARTMENT)
    const crossRead = await apiCall(
      `/api/Sam_Att/shift-submissions/${submit1.data.batch.id}/result`,
      { token: erSubmitToken }
    );
    assert.equal(crossRead.status, 403);
  });

  test('5. HR Batch Process, Stale Snapshot Guard, Partial Department Confirmation, REPLACE_DATE & Attendance Protection', async () => {
    // Seed an existing shift on SAM-P001 for 2026-08-05 (different shift template) to verify REPLACE_DATE soft-cancel + log
    const existingShifts = await dbQuery<{ id: number }>(
      "SELECT id FROM shift_assignments WHERE person_id = 'SAM-P001' AND work_date = '2026-08-05' AND status = 'ACTIVE'"
    );
    if (existingShifts.length === 0) {
      const altTpl = await dbQuery<{
        id: number;
        shift_code: string;
        shift_name: string;
        start_time: string;
        end_time: string;
        cutoff_time: string;
      }>(
        'SELECT id, shift_code, shift_name, start_time, end_time, cutoff_time FROM shifts WHERE shift_code = ? LIMIT 1',
        [shiftAfternoonCode]
      );
      await dbExecute(
        `INSERT INTO shift_assignments (
          person_id, work_date, shift_id, status, snapshot_shift_code, snapshot_shift_name,
          snapshot_start_time, snapshot_end_time, snapshot_cutoff_time, snapshot_grace_minutes, snapshot_is_cross_midnight, assigned_by
        ) VALUES ('SAM-P001', '2026-08-05', ?, 'ACTIVE', ?, ?, ?, ?, ?, 15, 0, 'test-seed')`,
        [
          altTpl[0].id,
          altTpl[0].shift_code,
          altTpl[0].shift_name,
          altTpl[0].start_time,
          altTpl[0].end_time,
          altTpl[0].cutoff_time || '04:00:00',
        ]
      );
    }

    // ER submits a file with a valid row AND we also test ISSUE_FOUND scenario by injecting an invalid post-submit state on ER
    const erDraft = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: erSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'er_aug_v1.xlsx',
        fileBase64: makeShiftXlsxBase64([
          { personId: 'SAM-P002', workDate: `${TEST_PERIOD_YM}-10`, shiftCode: shiftMorningCode },
        ]),
      },
    });
    assert.equal(erDraft.status, 200);
    const erSubmit = await apiCall('/api/Sam_Att/shift-submissions/my-department/submit', {
      method: 'POST',
      token: erSubmitToken,
      body: { draftBatchId: erDraft.data.batch.id },
    });
    assert.equal(erSubmit.status, 200);

    // Simulate a live DB change on ER's item so HR Batch Process flags ER as ISSUE_FOUND (while OPD is HR_PROCESSED and DEP-ADM is NOT_SUBMITTED!)
    await dbExecute(
      "UPDATE shift_submission_items SET work_date = '2026-09-10' WHERE batch_id = ?",
      [erSubmit.data.batch.id]
    );

    // HR runs batch-process -> OPD becomes HR_PROCESSED, ER becomes ISSUE_FOUND, DEP-ADM stays NOT_SUBMITTED
    const batchProc1 = await apiCall('/api/Sam_Att/shift-submissions/hr/batch-process', {
      method: 'POST',
      token: staffToken,
      body: { periodYm: TEST_PERIOD_YM },
    });
    assert.equal(batchProc1.status, 200);
    assert.equal(batchProc1.data.summary.readyCount, 1);
    assert.equal(batchProc1.data.summary.issueCount, 1);
    assert.ok(batchProc1.data.summary.notSubmittedCount >= 1);
    assert.ok(batchProc1.data.impactSummary.replacedShiftsCount >= 1, 'Expected REPLACE_DATE impact on SAM-P001 2026-08-05');

    const overview1 = await apiCall(
      `/api/Sam_Att/shift-submissions/hr/overview?periodYm=${TEST_PERIOD_YM}`,
      { token: staffToken }
    );
    assert.equal(overview1.status, 200);
    const opdRow = overview1.data.departments.find((d: any) => d.departmentCode === 'DEP-OPD');
    const erRow = overview1.data.departments.find((d: any) => d.departmentCode === 'DEP-ER');
    const admRow = overview1.data.departments.find((d: any) => d.departmentCode === 'DEP-ADM');
    assert.equal(opdRow.processingStatus, 'HR_PROCESSED');
    assert.equal(erRow.processingStatus, 'ISSUE_FOUND');
    assert.equal(admRow.submissionStatus, 'NOT_SUBMITTED');

    // Stale snapshot test: OPD re-submits modified file -> old batchRunId MUST fail with 409 STALE_HR_BATCH_REPROCESS_REQUIRED
    const opdDraftV2 = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'opd_aug_v2.xlsx',
        fileBase64: makeShiftXlsxBase64([
          { personId: 'SAM-P001', workDate: `${TEST_PERIOD_YM}-05`, shiftCode: shiftMorningCode, note: 'OPD v2' },
          { personId: 'SAM-P004', workDate: `${TEST_PERIOD_YM}-05`, shiftCode: shiftAfternoonCode, note: 'OPD v2' },
          { personId: 'SAM-P001', workDate: `${TEST_PERIOD_YM}-11`, shiftCode: shiftNightCode, note: 'OPD v2 new' },
        ]),
      },
    });
    const opdSubmitV2 = await apiCall('/api/Sam_Att/shift-submissions/my-department/submit', {
      method: 'POST',
      token: opdSubmitToken,
      body: { draftBatchId: opdDraftV2.data.batch.id },
    });
    assert.equal(opdSubmitV2.status, 200);
    assert.equal(opdSubmitV2.data.batch.status, 'REVISION_SUBMITTED');
    assert.ok(opdSubmitV2.data.batch.revisionNo > 2);

    const staleConfirm = await apiCall('/api/Sam_Att/shift-submissions/hr/confirm', {
      method: 'POST',
      token: staffToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        batchRunId: batchProc1.data.batchRunId,
      },
    });
    assert.equal(staleConfirm.status, 409);
    assert.equal(staleConfirm.data.error, 'STALE_HR_BATCH_REPROCESS_REQUIRED');

    // Re-run batch-process so snapshot matches fresh state
    const batchProc2 = await apiCall('/api/Sam_Att/shift-submissions/hr/batch-process', {
      method: 'POST',
      token: staffToken,
      body: { periodYm: TEST_PERIOD_YM },
    });
    assert.equal(batchProc2.status, 200);
    assert.equal(batchProc2.data.summary.readyCount, 1);

    // Partial Confirmation: confirms ONLY OPD, skips ER (ISSUE_FOUND) and DEP-ADM (NOT_SUBMITTED)
    const partialConfirm = await apiCall('/api/Sam_Att/shift-submissions/hr/confirm', {
      method: 'POST',
      token: staffToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        batchRunId: batchProc2.data.batchRunId,
        idempotencyKey: 'hr-confirm-partial-1',
      },
    });
    assert.equal(partialConfirm.status, 200);
    assert.equal(partialConfirm.data.summary.confirmedDepartmentsCount, 1);
    assert.equal(partialConfirm.data.summary.skippedIssueCount, 1);
    assert.ok(partialConfirm.data.summary.skippedNotSubmittedCount >= 1);
    assert.ok(partialConfirm.data.summary.replacedShiftsCount >= 1);

    // Verify shift_cancellation_logs was written for replaced 2026-08-05 shift
    const cancelLogs = await dbQuery<{ person_id: string; work_date: string }>(
      "SELECT person_id, work_date FROM shift_cancellation_logs WHERE person_id = 'SAM-P001' AND work_date = '2026-08-05'"
    );
    assert.ok(cancelLogs.length >= 1, 'Expected shift_cancellation_logs entry on REPLACE_DATE');

    // Verify new shift 2026-08-11 exists as ACTIVE
    const newShift = await dbQuery<{ snapshot_shift_code: string }>(
      "SELECT snapshot_shift_code FROM shift_assignments WHERE person_id = 'SAM-P001' AND work_date = '2026-08-11' AND status = 'ACTIVE'"
    );
    assert.equal(newShift.length, 1);
    assert.equal(newShift[0].snapshot_shift_code, shiftNightCode);

    // Verify attendance_periods was NEVER auto-closed!
    const periodRows = await dbQuery<{ status: string }>(
      'SELECT status FROM attendance_periods WHERE period_ym = ?',
      [TEST_PERIOD_YM]
    );
    assert.ok(periodRows.length === 0 || periodRows[0].status !== 'CLOSED');

    // Verify HR history returns the confirmed run
    const hrHistory = await apiCall(
      `/api/Sam_Att/shift-submissions/hr/history?periodYm=${TEST_PERIOD_YM}`,
      { token: staffToken }
    );
    assert.equal(hrHistory.status, 200);
    assert.ok(hrHistory.data.confirmRuns.length >= 1);
    assert.equal(hrHistory.data.confirmRuns[0].departmentsConfirmed, 1);

    // Verify Attendance Protection blocks overwrite of VERIFIED_APPROVED date & rolls back atomically
    await dbExecute(
      `INSERT INTO attendance (
        person_id, work_date, shift_assignment_id, shift_code, shift_name,
        scheduled_start, scheduled_end, status, review_status
      ) VALUES (
        'SAM-P002', '2026-08-15', 0, ?, 'Protected', '2026-08-15 08:00:00', '2026-08-15 16:00:00',
        'NORMAL', 'VERIFIED_APPROVED'
      )`,
      [shiftAfternoonCode]
    );
    const altTplForEr = await dbQuery<{
      id: number;
      shift_code: string;
      shift_name: string;
      start_time: string;
      end_time: string;
      cutoff_time: string;
    }>(
      'SELECT id, shift_code, shift_name, start_time, end_time, cutoff_time FROM shifts WHERE shift_code = ? LIMIT 1',
      [shiftAfternoonCode]
    );
    await dbExecute(
      `INSERT INTO shift_assignments (
        person_id, work_date, shift_id, status, snapshot_shift_code, snapshot_shift_name,
        snapshot_start_time, snapshot_end_time, snapshot_cutoff_time, snapshot_grace_minutes, snapshot_is_cross_midnight, assigned_by
      ) VALUES ('SAM-P002', '2026-08-15', ?, 'ACTIVE', ?, ?, ?, ?, ?, 15, 0, 'test-seed')`,
      [
        altTplForEr[0].id,
        altTplForEr[0].shift_code,
        altTplForEr[0].shift_name,
        altTplForEr[0].start_time,
        altTplForEr[0].end_time,
        altTplForEr[0].cutoff_time || '04:00:00',
      ]
    );

    const erProtectedDraft = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: erSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'er_protected_test.xlsx',
        fileBase64: makeShiftXlsxBase64([
          { personId: 'SAM-P002', workDate: `${TEST_PERIOD_YM}-15`, shiftCode: shiftMorningCode },
        ]),
      },
    });
    assert.equal(erProtectedDraft.status, 200);
    assert.equal(erProtectedDraft.data.canSubmitToHr, false);
    assert.equal(erProtectedDraft.data.items[0].errorCode, 'VERIFIED_ATTENDANCE_PROTECTED');
  });

  test('6. Closed attendance_periods blocks process/submit/confirm with 409 PERIOD_CLOSED', async () => {
    await dbExecute(
      `INSERT INTO attendance_periods (period_ym, status, closed_at, closed_by)
       VALUES (?, 'CLOSED', '2026-09-01 10:00:00', 'admin')
       ON CONFLICT(period_ym) DO UPDATE SET status = 'CLOSED'`,
      [TEST_PERIOD_YM]
    );

    const closedProcess = await apiCall('/api/Sam_Att/shift-submissions/my-department/process', {
      method: 'POST',
      token: opdSubmitToken,
      body: {
        periodYm: TEST_PERIOD_YM,
        filename: 'closed.xlsx',
        fileBase64: makeShiftXlsxBase64([
          { personId: 'SAM-P001', workDate: `${TEST_PERIOD_YM}-20`, shiftCode: shiftMorningCode },
        ]),
      },
    });
    assert.equal(closedProcess.status, 409);
    assert.equal(closedProcess.data.error, 'PERIOD_CLOSED');

    const closedBatchProcess = await apiCall('/api/Sam_Att/shift-submissions/hr/batch-process', {
      method: 'POST',
      token: staffToken,
      body: { periodYm: TEST_PERIOD_YM },
    });
    assert.equal(closedBatchProcess.status, 409);
    assert.equal(closedBatchProcess.data.error, 'PERIOD_CLOSED');
  });

  test('7. Purple Enterprise UI & Guardrail Compliance on V1.2 files', () => {
    const filesToCheck = [
      'frontend/src/components/shifts/DepartmentShiftSubmitWorkspace.tsx',
      'frontend/src/components/shifts/HrShiftSubmissionsWorkspace.tsx',
      'frontend/src/pages/AdminViews.tsx',
      'frontend/src/pages/MyAttendanceView.tsx',
      'frontend/src/pages/ShiftsView.tsx',
    ];
    const indexCss = readSource('frontend/src/index.css');
    const declaredSizes = new Set(
      Array.from(indexCss.matchAll(/--text-(\d+(?:_\d+)?)px/g)).map((m) =>
        m[1].replace('_', '.')
      )
    );

    for (const rel of filesToCheck) {
      const content = readSource(rel);
      assert.ok(
        !/#2563EB|text-blue-|bg-blue-|border-blue-|ring-blue-|text-indigo-|bg-indigo-|border-indigo-|ring-indigo-/i.test(
          content
        ),
        `Forbidden blue/indigo token found in ${rel}`
      );
      if (rel.includes('components/shifts/')) {
        assert.ok(!content.includes('scrollIntoView'), `No auto-scroll allowed in ${rel}`);
        assert.ok(!content.includes('SlideOverDrawer'), `No SlideOverDrawer allowed in ${rel}`);
        for (const match of content.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) {
          const px = match[1];
          assert.ok(
            declaredSizes.size === 0 ||
              [
                '9',
                '9.5',
                '10',
                '10.5',
                '11',
                '11.5',
                '12',
                '12.5',
                '13',
                '13.5',
                '14',
                '14.5',
                '15',
                '15.5',
                '16',
                '16.5',
                '17',
                '17.5',
                '18',
                '18.5',
                '19',
                '20',
                '21',
                '22',
                '24',
                '26',
                '28',
                '30',
              ].includes(px),
            `Unindexed text-[${px}px] found in ${rel}`
          );
        }
      }
    }
  });
});
