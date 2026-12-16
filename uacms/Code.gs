// UACMS - USER ACTIVITY & CONNECTIVITY MONITORING SYSTEM
// Google Apps Script backend
// Sign-in uses each person's Google Workspace account.
// No passwords, access keys or PINs are collected or stored.
// Deploy as a web app with:
// Execute as:     Me
// Who has access: Anyone within flipside.ai
// Who is monitored: rows in the "Users" sheet
// (email, name, Enabled = TRUE).
// Who can see the dashboard: Project Settings >
// Script Properties > ADMIN_EMAILS (comma-separated).

const CONFIG = {
  DOMAIN: 'flipside.ai',

  USERS: 'Users',
  MONITORING: 'Monitoring',
  DISCONNECTIONS: 'Outage History',
  LOGS: 'Activity Logs',

  HEARTBEAT_MS: 30000,   // the page sends a signal every 30 seconds
  OFFLINE_MS: 180000,    // no signal for 3 minutes = disconnected
  RETENTION_DAYS: 90     // history older than this is deleted daily
};

const STATUS = {
  ONLINE: 'ONLINE',
  DISCONNECTED: 'DISCONNECTED',
  ON_BREAK: 'ON BREAK',
  SIGNED_OUT: 'SIGNED OUT',
  NOT_STARTED: 'NOT STARTED'
};

const GAP_CLASSIFICATION =
  'No signal - cause unknown (network, computer asleep, page closed or power)';

// OWNER-ONLY: run once from the Apps Script editor.
// Safe to run again; it also upgrades the old version's
// sheets and removes the stored access-key hashes.
function setupMonitoring() {
  requireOwner_(false);

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Run this from the Apps Script project attached to the spreadsheet.');
  }

  const headers = {};
  headers[CONFIG.USERS] = ['User ID (email)', 'Name', 'Enabled', 'Created'];
  headers[CONFIG.MONITORING] = [
    'User ID', 'Last Seen', 'Status', 'Connection', 'First Seen'
  ];
  headers[CONFIG.DISCONNECTIONS] = [
    'User ID', 'Disconnection Time', 'Reconnection Time',
    'Duration (Seconds)', 'Classification'
  ];
  headers[CONFIG.LOGS] = ['Timestamp', 'User ID', 'Event', 'Details'];

  Object.keys(headers).forEach(name => {
    const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sheet.getLastRow() === 0) sheet.appendRow(headers[name]);
  });

  // Remove data the previous version kept and this one doesn't need.
  removeColumn_(ss.getSheetByName(CONFIG.USERS), 'Access Key Hash');
  removeColumn_(ss.getSheetByName(CONFIG.USERS), 'Password');
  removeColumn_(ss.getSheetByName(CONFIG.MONITORING), 'Last Active');

  const props = PropertiesService.getScriptProperties();
  props.deleteProperty('ADMIN_PIN_HASH');
  props.setProperty('DATABASE_ID', ss.getId());

  if (!props.getProperty('ADMIN_EMAILS')) {
    props.setProperty('ADMIN_EMAILS',
      Session.getEffectiveUser().getEmail().toLowerCase());
  }

  // Daily deletion of old history.
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'purgeOldRecords')
    .forEach(t => ScriptApp.deleteTrigger(t));

  ScriptApp.newTrigger('purgeOldRecords')
    .timeBased().everyDays(1).atHour(2).create();

  purgeOldRecords();

  return 'UACMS set up. Admins: ' + props.getProperty('ADMIN_EMAILS');
}

// OWNER-ONLY / daily trigger: delete history past the retention period.
function purgeOldRecords() {
  requireOwner_(true);

  const cutoff = Date.now() - CONFIG.RETENTION_DAYS * 86400000;
  const ss = db_();

  withLock_(() => {
    // [sheet, column holding the time the row was written]
    [[CONFIG.DISCONNECTIONS, 2], [CONFIG.LOGS, 0]].forEach(([name, col]) => {
      const sheet = ss.getSheetByName(name);
      const data = sheet.getDataRange().getValues();

      let count = 0;
      for (let i = 1; i < data.length; i++) {
        const t = toTime_(data[i][col]);
        if (t !== null && t < cutoff) count++;
        else break; // rows are appended in time order
      }

      if (count) sheet.deleteRows(2, count);
    });
  });
}

// Called from the web page.

// Who is viewing the page, and what they may see.
function getSession() {
  const email = currentEmail_();
  const user = findUser_(email);

  return {
    email: email,
    name: user ? user.name : email,
    isUser: !!user,
    isAdmin: isAdmin_(email),
    heartbeatMs: CONFIG.HEARTBEAT_MS,
    offlineMinutes: Math.round(CONFIG.OFFLINE_MS / 60000),
    retentionDays: CONFIG.RETENTION_DAYS
  };
}

// Signal from a running session.
function heartbeat(connection) {
  const user = requireUser_();
  const connectionType = String(connection || 'Unknown').slice(0, 20);

  return withLock_(() => {
    const ss = db_();
    const sheet = ss.getSheetByName(CONFIG.MONITORING);
    const found = findMonitoringRow_(sheet, user.email);
    const now = new Date();

    if (!found) {
      sheet.appendRow([user.email, now, STATUS.ONLINE, connectionType, now]);
      log_(user.email, 'STARTED', 'First session');

    } else {
      const lastSeen = toTime_(found.values[1]);
      const oldStatus = String(found.values[2]);

      if (oldStatus === STATUS.SIGNED_OUT || oldStatus === STATUS.ON_BREAK) {
        log_(user.email, 'STARTED', 'Session started');

      } else if (lastSeen !== null &&
                 now.getTime() - lastSeen > CONFIG.OFFLINE_MS) {
        const seconds = Math.round((now.getTime() - lastSeen) / 1000);

        ss.getSheetByName(CONFIG.DISCONNECTIONS).appendRow([
          user.email, new Date(lastSeen), now, seconds, GAP_CLASSIFICATION
        ]);

        log_(user.email, 'RECONNECTED',
          'No signal for ' + seconds + ' seconds');
      }

      sheet.getRange(found.row, 2, 1, 3)
        .setValues([[now, STATUS.ONLINE, connectionType]]);
    }

    return { status: STATUS.ONLINE, serverTime: now.getTime() };
  });
}

// The user ended their session (not counted as a disconnection).
function endSession() {
  const user = requireUser_();

  return withLock_(() => {
    const sheet = db_().getSheetByName(CONFIG.MONITORING);
    const found = findMonitoringRow_(sheet, user.email);

    if (found) {
      sheet.getRange(found.row, 2, 1, 2)
        .setValues([[new Date(), STATUS.SIGNED_OUT]]);
    }

    log_(user.email, 'SIGNED OUT', 'Session ended by user');
    return { status: STATUS.SIGNED_OUT };
  });
}

// The user starts a break. The page stops sending signals until the
// break ends, so time on break is never recorded as a disconnection.
function startBreak() {
  const user = requireUser_();

  return withLock_(() => {
    const sheet = db_().getSheetByName(CONFIG.MONITORING);
    const found = findMonitoringRow_(sheet, user.email);

    if (!found) throw new Error('Start a session first.');

    // Last Seen holds the break start time while on break.
    sheet.getRange(found.row, 2, 1, 2)
      .setValues([[new Date(), STATUS.ON_BREAK]]);

    log_(user.email, 'BREAK STARTED', '');
    return { status: STATUS.ON_BREAK };
  });
}

// The user ends a break and goes back online.
function endBreak() {
  const user = requireUser_();

  return withLock_(() => {
    const sheet = db_().getSheetByName(CONFIG.MONITORING);
    const found = findMonitoringRow_(sheet, user.email);
    const now = new Date();

    if (!found) throw new Error('Start a session first.');

    let details = '';
    if (String(found.values[2]) === STATUS.ON_BREAK) {
      const started = toTime_(found.values[1]);
      if (started !== null) {
        details = 'Break lasted ' +
          Math.round((now.getTime() - started) / 60000) + ' minutes';
      }
    }

    sheet.getRange(found.row, 2, 1, 2).setValues([[now, STATUS.ONLINE]]);

    log_(user.email, 'BREAK ENDED', details);
    return { status: STATUS.ONLINE };
  });
}

// Admin: current status of every enabled user.
function getDashboardData() {
  requireAdmin_();

  const ss = db_();
  const users = ss.getSheetByName(CONFIG.USERS)
    .getDataRange().getValues().slice(1);
  const records = ss.getSheetByName(CONFIG.MONITORING)
    .getDataRange().getValues().slice(1);

  const byEmail = {};
  records.forEach(r => { byEmail[normalize_(r[0])] = r; });

  const now = Date.now();

  return users
    .filter(u => normalize_(u[0]) && isEnabled_(u[2]))
    .map(u => {
      const email = normalize_(u[0]);
      const record = byEmail[email];

      if (!record) {
        return {
          userId: email, name: String(u[1]),
          status: STATUS.NOT_STARTED, lastSeen: null, connection: ''
        };
      }

      const lastSeen = toTime_(record[1]);
      let status = STATUS.ONLINE;

      if (String(record[2]) === STATUS.SIGNED_OUT) {
        status = STATUS.SIGNED_OUT;
      } else if (String(record[2]) === STATUS.ON_BREAK) {
        status = STATUS.ON_BREAK;
      } else if (lastSeen === null || now - lastSeen > CONFIG.OFFLINE_MS) {
        status = STATUS.DISCONNECTED;
      }

      return {
        userId: email,
        name: String(u[1]),
        status: status,
        lastSeen: lastSeen,
        connection: String(record[3] || '')
      };
    });
}

// Admin: recent gaps in signal.
function getDisconnections() {
  requireAdmin_();

  const data = db_().getSheetByName(CONFIG.DISCONNECTIONS)
    .getDataRange().getValues();

  return data.slice(1).reverse().slice(0, 200).map(r => ({
    userId: String(r[0]),
    disconnected: toTime_(r[1]),
    reconnected: toTime_(r[2]),
    duration: Number(r[3]),
    classification: String(r[4])
  }));
}

// Admin: recent events.
function getActivityLogs() {
  requireAdmin_();

  const data = db_().getSheetByName(CONFIG.LOGS)
    .getDataRange().getValues();

  return data.slice(1).reverse().slice(0, 200).map(r => ({
    timestamp: toTime_(r[0]),
    userId: String(r[1]),
    event: String(r[2]),
    details: String(r[3])
  }));
}

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('UACMS - Activity Monitoring');
}

// Private helpers. Names ending in _ can't be called
// from the web page.

// The signed-in Google account of the person viewing the page.
function currentEmail_() {
  const email = normalize_(Session.getActiveUser().getEmail());

  if (!email || !email.endsWith('@' + CONFIG.DOMAIN)) {
    throw new Error('Open this page while signed in to your @' +
      CONFIG.DOMAIN + ' Google account.');
  }

  return email;
}

function requireUser_() {
  const email = currentEmail_();
  const user = findUser_(email);

  if (!user) {
    throw new Error('Your account is not registered for monitoring.');
  }

  return user;
}

function requireAdmin_() {
  const email = currentEmail_();
  if (!isAdmin_(email)) throw new Error('Administrator access denied.');
  return email;
}

// Allows the script owner (running from the editor) and, when
// allowNoUser is true, time-based triggers. Blocks web page visitors.
function requireOwner_(allowNoUser) {
  const active = normalize_(Session.getActiveUser().getEmail());
  const owner = normalize_(Session.getEffectiveUser().getEmail());

  if (owner && active === owner) return;
  if (allowNoUser && !active) return;

  throw new Error('Only the script owner can run this.');
}

function isAdmin_(email) {
  const list = PropertiesService.getScriptProperties()
    .getProperty('ADMIN_EMAILS') || '';

  return list.split(',').map(normalize_).indexOf(email) !== -1;
}

function findUser_(email) {
  const rows = db_().getSheetByName(CONFIG.USERS)
    .getDataRange().getValues().slice(1);

  const row = rows.find(r => normalize_(r[0]) === email && isEnabled_(r[2]));
  return row ? { email: email, name: String(row[1] || email) } : null;
}

function findMonitoringRow_(sheet, email) {
  const data = sheet.getDataRange().getValues();

  for (let i = 1; i < data.length; i++) {
    if (normalize_(data[i][0]) === email) {
      return { row: i + 1, values: data[i] };
    }
  }
  return null;
}

function log_(email, event, details) {
  db_().getSheetByName(CONFIG.LOGS)
    .appendRow([new Date(), email, event, details]);
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function removeColumn_(sheet, header) {
  if (!sheet || sheet.getLastColumn() === 0) return;

  const first = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const index = first.indexOf(header);

  if (index !== -1) sheet.deleteColumn(index + 1);
}

function db_() {
  const id = PropertiesService.getScriptProperties()
    .getProperty('DATABASE_ID');

  if (!id) throw new Error('Run setupMonitoring first.');
  return SpreadsheetApp.openById(id);
}

function normalize_(value) {
  return String(value || '').trim().toLowerCase();
}

function isEnabled_(value) {
  return value === true || String(value).trim().toUpperCase() === 'TRUE';
}

function toTime_(value) {
  if (!value) return null;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}
