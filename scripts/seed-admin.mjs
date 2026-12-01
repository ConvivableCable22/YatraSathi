/**
 * Local Admin Seed Script
 * Reads ADMIN_SEED_PASSWORD (and optional ADMIN_SEED_EMAIL) from .dev.vars
 * and seeds one admin account into LOCAL D1 (`--local`) with force_password_change = 1.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { generateSaltHex, hashPasswordPBKDF2, validatePasswordStrength } from '../src/role-auth.mjs';

function loadDevVars(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

function sqlQuote(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
}

async function main() {
  const devVars = loadDevVars(path.resolve('.dev.vars'));
  const password = process.env.ADMIN_SEED_PASSWORD || devVars.ADMIN_SEED_PASSWORD || '';
  const email = (process.env.ADMIN_SEED_EMAIL || devVars.ADMIN_SEED_EMAIL || 'admin@yatrasathi.local').trim().toLowerCase();

  if (!password) {
    console.error('Missing ADMIN_SEED_PASSWORD in .dev.vars (or environment). Add ADMIN_SEED_PASSWORD=<strong-password> to .dev.vars and re-run.');
    process.exit(1);
  }
  const pwErr = validatePasswordStrength(password);
  if (pwErr) {
    console.error(`ADMIN_SEED_PASSWORD does not meet strength rules: ${pwErr}`);
    process.exit(1);
  }

  const salt = generateSaltHex(16);
  const hash = await hashPasswordPBKDF2(password, salt);
  const adminId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  const sql = `
INSERT INTO users (id, email, name, password_hash, salt, role, status, email_verified, force_password_change, created_at)
VALUES (${sqlQuote(adminId)}, ${sqlQuote(email)}, 'YatraSathi Admin', ${sqlQuote(hash)}, ${sqlQuote(salt)}, 'admin', 'active', 1, 1, ${sqlQuote(nowIso)})
ON CONFLICT(email) DO UPDATE SET
  password_hash = excluded.password_hash,
  salt = excluded.salt,
  role = 'admin',
  status = 'active',
  email_verified = 1,
  force_password_change = 1;

INSERT INTO audit_log (id, actor_id, action, target, details_json, created_at)
VALUES (${sqlQuote(crypto.randomUUID())}, NULL, 'admin.seed', ${sqlQuote(email)}, '{"forcePasswordChange":true}', ${sqlQuote(nowIso)});
`;

  const tmpSql = path.join(os.tmpdir(), `ys-seed-admin-${Date.now()}.sql`);
  fs.writeFileSync(tmpSql, sql, 'utf8');
  try {
    execFileSync(
      'npx',
      ['wrangler', 'd1', 'migrations', 'apply', 'yatrasathi-db', '--local'],
      { stdio: 'inherit', shell: true }
    );
    execFileSync(
      'npx',
      ['wrangler', 'd1', 'execute', 'yatrasathi-db', '--local', '--file', tmpSql],
      { stdio: 'inherit', shell: true }
    );
    console.log(`Seeded local admin user (${email}) with force_password_change=1.`);
  } finally {
    try { fs.unlinkSync(tmpSql); } catch {}
  }
}

main().catch(err => {
  console.error('Seed failed:', err);
  process.exit(1);
});
