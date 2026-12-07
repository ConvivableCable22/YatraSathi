/**
 * YatraSathi — Local-Only Realistic Volume Seed Script for Phase 4 Load Testing
 * Seeds: 2,000 users, 500 agents, 5,000 trips, 20,000 feed posts, 10,000 notifications.
 * NEVER run against remote D1.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const SQL_PATH = '.wrangler/load-seed.sql';
fs.mkdirSync('.wrangler', { recursive: true });

const nowIso = new Date().toISOString();
const nowMs = Date.now();
const out = ['PRAGMA foreign_keys = OFF;'];

// 1. 2,000 users (role-auth `users` + Better Auth `user` so all FKs pass)
for (let batch = 0; batch < 20; batch++) {
  const vals = [];
  const baVals = [];
  for (let j = 0; j < 100; j++) {
    const i = batch * 100 + j + 1;
    const role = i <= 500 ? 'agent' : 'user';
    vals.push(`('load-u-${i}', 'loadu${i}@example.test', 'Load User ${i}', '${role}', 'active', '00', '00', 1, '${nowIso}')`);
    baVals.push(`('load-u-${i}', 'Load User ${i}', 'loadu${i}@example.test', 1, ${nowMs}, ${nowMs})`);
  }
  out.push(`INSERT OR IGNORE INTO users (id, email, name, role, status, password_hash, salt, email_verified, created_at) VALUES ${vals.join(',')};`);
  out.push(`INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ${baVals.join(',')};`);
}

// 2. 500 agent_profiles
for (let batch = 0; batch < 5; batch++) {
  const vals = [];
  for (let j = 0; j < 100; j++) {
    const i = batch * 100 + j + 1;
    vals.push(`('load-ap-${i}', 'load-u-${i}', 'Expert Guide ${i}', '["Jaipur","Udaipur"]', 'Guided Tours', 'Experienced local expert', '["English","Hindi"]', '["Heritage Walk"]', 1500, 5, 1, 1, 4.8, 12, '${nowIso}', '${nowIso}')`);
  }
  out.push(`INSERT OR IGNORE INTO agent_profiles (id, user_id, business_name, cities_json, category, bio, languages_json, services_json, starting_price_inr, experience_years, available, verified, rating, review_count, created_at, updated_at) VALUES ${vals.join(',')};`);
}

// 3. 5,000 trips
for (let batch = 0; batch < 50; batch++) {
  const vals = [];
  for (let j = 0; j < 100; j++) {
    const i = batch * 100 + j + 1;
    const owner = `load-u-${((i - 1) % 2000) + 1}`;
    vals.push(`('load-trip-${i}', '${owner}', 'Load Trip ${i}', 'Jaipur', '2026-12-10', '2026-12-12', 2, 2500000, 'INR', 'jaipur', 'upcoming', '[]', ${nowMs}, ${nowMs - i * 1000})`);
  }
  out.push(`INSERT OR IGNORE INTO trips (id, owner_id, name, destination, start_date, end_date, travelers, budget_paise, currency, theme, status, selected_places_json, created_at, updated_at) VALUES ${vals.join(',')};`);
}

// 4. 20,000 feed posts
for (let batch = 0; batch < 200; batch++) {
  const vals = [];
  for (let j = 0; j < 100; j++) {
    const i = batch * 100 + j + 1;
    const uid = `load-u-${((i - 1) % 2000) + 1}`;
    const ts = new Date(nowMs - i * 1000).toISOString();
    vals.push(`('load-post-${i}', '${uid}', 'post', 'Load test travel story #${i} in Jaipur', 'Jaipur', 'visible', '${ts}', '${ts}')`);
  }
  out.push(`INSERT OR IGNORE INTO posts (id, user_id, type, caption, location_tag, status, created_at, updated_at) VALUES ${vals.join(',')};`);
}

// 5. 10,000 notifications
for (let batch = 0; batch < 100; batch++) {
  const vals = [];
  for (let j = 0; j < 100; j++) {
    const i = batch * 100 + j + 1;
    const uid = `load-u-${((i - 1) % 2000) + 1}`;
    vals.push(`('load-notif-${i}', '${uid}', 'system', 'Load Notice ${i}', 'Test notification ${i}', 0, '${nowIso}')`);
  }
  out.push(`INSERT OR IGNORE INTO notifications (id, user_id, type, title, message, is_read, created_at) VALUES ${vals.join(',')};`);
}

fs.writeFileSync(SQL_PATH, out.join('\n'));
console.log('Generated local seed SQL:', SQL_PATH, 'statements:', out.length);
execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'yatrasathi-db', '--local', '--file', SQL_PATH], { stdio: 'inherit' });
console.log('Local D1 seeded successfully.');
