// Shared message broadcast layer for the Arc Guestbook community feed.
//
// Why this exists: the guestbook UI sends every message as a real on-chain
// transaction (wallet pays gas, XP is tracked on-chain) — but *reading*
// that history back via eth_getLogs from a public RPC is not something we
// can guarantee will always work (range limits, indexing delays, RPC
// hiccups). If the on-chain read is the only way visitors see each
// other's messages, one flaky RPC call means B never sees A's "Alo".
//
// This function is the fix: a tiny, always-on, same-origin (no CORS)
// key-value store backed by Netlify Blobs, built into Netlify itself —
// no external account or API key needed once this site is deployed on
// Netlify. Every visitor's browser polls GET /api/messages and every send
// calls POST /api/messages right after the transaction is broadcast, so
// the feed updates for everyone within one poll cycle regardless of
// on-chain read reliability. The blockchain read still runs in parallel
// in the client and remains the authoritative source for XP/messageId —
// this store is purely the "make sure everyone actually sees it" layer.

import { getStore } from '@netlify/blobs';

const STORE_NAME = 'arc-guestbook';
const KEY = 'messages-v1';
const MAX_MESSAGES = 200;
const MAX_TEXT_LEN = 280;

function messageKey(m) {
  return m.txHash ? ('tx:' + m.txHash) : (m.addr + '|' + m.ts + '|' + m.text);
}

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

export default async (req) => {
  const store = getStore(STORE_NAME);

  if (req.method === 'GET') {
    const data = (await store.get(KEY, { type: 'json' })) || { messages: [], xp: {} };
    return jsonResponse(data);
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = await req.json();
    } catch (e) {
      return jsonResponse({ error: 'invalid JSON body' }, 400);
    }
    const incoming = body && body.message;
    if (!incoming || typeof incoming.addr !== 'string' || typeof incoming.text !== 'string' || !incoming.text.trim()) {
      return jsonResponse({ error: 'message.addr and message.text are required' }, 400);
    }
    if (!/^0x[0-9a-fA-F]{40}$/.test(incoming.addr)) {
      return jsonResponse({ error: 'message.addr must be a valid address' }, 400);
    }

    const addr = incoming.addr.toLowerCase();
    const text = String(incoming.text).slice(0, MAX_TEXT_LEN);
    const ts = Number.isFinite(incoming.ts) ? incoming.ts : Date.now();
    const xpAtSend = Number.isFinite(incoming.xpAtSend) ? incoming.xpAtSend : 0;
    const txHash = typeof incoming.txHash === 'string' ? incoming.txHash : '';

    const current = (await store.get(KEY, { type: 'json' })) || { messages: [], xp: {} };
    const clean = { addr, text, ts, xpAtSend, txHash };

    const byKey = {};
    (current.messages || []).forEach((m) => { byKey[messageKey(m)] = m; });
    const k = messageKey(clean);
    // Don't let a later duplicate POST regress an already-confirmed entry.
    if (!byKey[k]) byKey[k] = clean;

    let merged = Object.values(byKey).sort((a, b) => (a.ts || 0) - (b.ts || 0));
    if (merged.length > MAX_MESSAGES) merged = merged.slice(-MAX_MESSAGES);

    const xp = { ...(current.xp || {}) };
    xp[addr] = Math.max(xp[addr] || 0, xpAtSend);

    const next = { messages: merged, xp };
    await store.setJSON(KEY, next);
    return jsonResponse(next);
  }

  return jsonResponse({ error: 'method not allowed' }, 405);
};

export const config = { path: '/api/messages' };
