/**
 * Shared localStorage persistence adapter wrapped in try/catch
 * with an in-memory fallback for Node unit tests / private browsing.
 */

const memoryStore = new Map();

export function readStore(key, fallback) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    }
  } catch {
    // Fallback to in-memory store
  }
  return memoryStore.has(key) ? JSON.parse(memoryStore.get(key)) : fallback;
}

export function writeStore(key, value) {
  const serialized = JSON.stringify(value);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, serialized);
      return;
    }
  } catch {
    // Fallback to in-memory store
  }
  memoryStore.set(key, serialized);
}
