const PIN_KEY = 'vexzha_pin_state_v1';

function readPinState() {
  try {
    const raw = globalThis.localStorage?.getItem(PIN_KEY);
    return raw ? JSON.parse(raw) : { hash: '', salt: '', fails: 0, lockedUntil: 0 };
  } catch {
    return { hash: '', salt: '', fails: 0, lockedUntil: 0 };
  }
}

function writePinState(state) {
  try {
    globalThis.localStorage?.setItem(PIN_KEY, JSON.stringify(state));
  } catch {}
}

export async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text));
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Fallback for restricted Node/non-TLS test contexts
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(data).digest('hex');
}

export function hasPinConfigured() {
  return Boolean(readPinState().hash);
}

export async function setPinCode(pin) {
  if (!/^\d{4,8}$/.test(String(pin))) {
    throw new Error('PIN must be 4 to 8 digits.');
  }
  const salt = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const hash = await sha256Hex(`${salt}:${pin}`);
  writePinState({ hash, salt, fails: 0, lockedUntil: 0 });
}

export function clearPinCode() {
  writePinState({ hash: '', salt: '', fails: 0, lockedUntil: 0 });
}

export function getLockoutRemainingMs(now = Date.now()) {
  const state = readPinState();
  return Math.max(0, (state.lockedUntil || 0) - now);
}

export async function verifyPinCode(pin, now = Date.now()) {
  const state = readPinState();
  if (!state.hash) return { ok: true };
  if (state.lockedUntil && now < state.lockedUntil) {
    return { ok: false, locked: true, remainingMs: state.lockedUntil - now };
  }

  const candidate = await sha256Hex(`${state.salt}:${pin}`);
  if (candidate === state.hash) {
    writePinState({ ...state, fails: 0, lockedUntil: 0 });
    return { ok: true };
  }

  const fails = (state.fails || 0) + 1;
  let lockedUntil = 0;
  if (fails >= 5) {
    const backoffSec = 30 * Math.pow(2, Math.min(fails - 5, 4));
    lockedUntil = now + backoffSec * 1000;
  }
  writePinState({ ...state, fails, lockedUntil });
  return {
    ok: false,
    locked: lockedUntil > now,
    fails,
    remainingMs: Math.max(0, lockedUntil - now)
  };
}
