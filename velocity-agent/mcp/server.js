#!/usr/bin/env node
'use strict';

/**
 * Zero-dependency stdio MCP server that exposes the Adobe Velocity Agent unified RAG
 * pipeline as a single tool: `ask_velocity_agent`.
 *
 * Auth (Path 1 — tenant JWT handshake, matches every other Velocity surface):
 *   1. POST {clientId, clientSecret, userEmail} -> `tenant-sign-in`  => short-lived tenant JWT
 *   2. POST {question, user, bot_key} -> `unifiedAnswer-secured` with `Authorization: Bearer <jwt>`
 *
 * The JWT is cached in-process for its lifetime and re-minted shortly before expiry.
 * No secrets live in this file — everything comes from env (supplied by coworker at install):
 *   VELOCITY_BASE_URL             e.g. https://<ns>.adobeioruntime.net/api/v1/web/projectCBUI
 *   VELOCITY_BOT_KEY              defaults to "coworker"
 *   VELOCITY_TENANT_CLIENT_ID
 *   VELOCITY_TENANT_CLIENT_SECRET
 *   VELOCITY_SERVICE_EMAIL
 *
 * Transport: newline-delimited JSON-RPC 2.0 over stdin/stdout (MCP stdio).
 */

const PROTOCOL_VERSION = '2024-11-05';
const EXPIRY_BUFFER_SECONDS = 120;

const BASE_URL = (process.env.VELOCITY_BASE_URL || '').replace(/\/$/, '');
const BOT_KEY = process.env.VELOCITY_BOT_KEY || 'coworker';
const CLIENT_ID = process.env.VELOCITY_TENANT_CLIENT_ID;
const CLIENT_SECRET = process.env.VELOCITY_TENANT_CLIENT_SECRET;
const SERVICE_EMAIL = process.env.VELOCITY_SERVICE_EMAIL;

let cachedToken = null; // { token, expiresAtMs }

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function missingConfig() {
  const missing = [];
  if (!BASE_URL) missing.push('VELOCITY_BASE_URL');
  if (!CLIENT_ID) missing.push('VELOCITY_TENANT_CLIENT_ID');
  if (!CLIENT_SECRET) missing.push('VELOCITY_TENANT_CLIENT_SECRET');
  if (!SERVICE_EMAIL) missing.push('VELOCITY_SERVICE_EMAIL');
  return missing;
}

async function mintTenantToken() {
  const res = await fetch(`${BASE_URL}/tenant-sign-in`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      userEmail: SERVICE_EMAIL,
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`tenant-sign-in failed (${res.status}): ${text.slice(0, 500)}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (_e) {
    throw new Error(`tenant-sign-in returned non-JSON: ${text.slice(0, 500)}`);
  }
  if (!data.token) {
    throw new Error(`tenant-sign-in returned no token: ${text.slice(0, 500)}`);
  }
  const ttl = Number(data.expiresIn) || 3600;
  cachedToken = {token: data.token, expiresAtMs: (nowSeconds() + ttl) * 1000};
  return cachedToken.token;
}

async function getToken() {
  if (
    cachedToken &&
    cachedToken.expiresAtMs - Date.now() > EXPIRY_BUFFER_SECONDS * 1000
  ) {
    return cachedToken.token;
  }
  return mintTenantToken();
}

async function askVelocityAgent(question) {
  const missing = missingConfig();
  if (missing.length) {
    throw new Error(`Missing required env: ${missing.join(', ')}`);
  }

  const doCall = async (token) =>
    fetch(`${BASE_URL}/unifiedAnswer-secured`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({question, user: SERVICE_EMAIL, bot_key: BOT_KEY}),
    });

  let res = await doCall(await getToken());
  // One retry on 401 in case the cached JWT was rejected (expired/rotated secret).
  if (res.status === 401) {
    cachedToken = null;
    res = await doCall(await getToken());
  }

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`unifiedAnswer-secured failed (${res.status}): ${text.slice(0, 800)}`);
  }
  return extractAnswer(text);
}

/**
 * The secured sequence returns `{statusCode, headers, body:"<stringified JSON>"}`, and that
 * inner JSON is the answerService result `{answer, sources, meta, ...}`. Unwrap both layers and
 * return a clean answer string with any source links appended.
 * @param {string} text raw HTTP response body
 * @returns {string}
 */
function extractAnswer(text) {
  let outer;
  try {
    outer = JSON.parse(text);
  } catch (_e) {
    return text;
  }

  let payload = outer;
  if (typeof outer.body === 'string') {
    try {
      payload = JSON.parse(outer.body);
    } catch (_e) {
      return outer.body;
    }
  } else if (outer.body && typeof outer.body === 'object') {
    payload = outer.body;
  }

  let answer = payload.answer;
  if (answer && typeof answer === 'object') {
    answer = answer.text || answer.content || JSON.stringify(answer);
  }
  if (typeof answer !== 'string' || !answer.trim()) {
    return JSON.stringify(payload, null, 2);
  }

  const links = [];
  const sources = Array.isArray(payload.sources) ? payload.sources : [];
  for (const s of sources) {
    const url = typeof s === 'string' ? s : s && (s.url || s.sourcelink || s.link);
    if (url && !links.includes(url)) links.push(url);
    if (links.length >= 5) break;
  }

  return links.length ? `${answer.trim()}\n\nSources:\n${links.map((u) => `- ${u}`).join('\n')}` : answer.trim();
}

// --- MCP tool definition ---------------------------------------------------

const TOOLS = [
  {
    name: 'ask_velocity_agent',
    description:
      'Ask the Adobe Velocity Agent (unified RAG over Demo Hub / demo enablement content). ' +
      'Returns a synthesized answer for the given question.',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'The natural-language question to send to Velocity Agent.',
        },
      },
      required: ['question'],
    },
  },
];

// --- JSON-RPC / stdio plumbing --------------------------------------------

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function sendResult(id, result) {
  send({jsonrpc: '2.0', id, result});
}

function sendError(id, code, message) {
  send({jsonrpc: '2.0', id, error: {code, message}});
}

async function handleMessage(msg) {
  const {id, method, params} = msg;

  // Notifications (no id) require no response.
  if (id === undefined || id === null) {
    return;
  }

  switch (method) {
    case 'initialize':
      sendResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {tools: {}},
        serverInfo: {name: 'velocity-agent', version: '0.1.0'},
      });
      return;

    case 'ping':
      sendResult(id, {});
      return;

    case 'tools/list':
      sendResult(id, {tools: TOOLS});
      return;

    case 'tools/call': {
      const name = params?.name;
      const args = params?.arguments || {};
      if (name !== 'ask_velocity_agent') {
        sendError(id, -32602, `Unknown tool: ${name}`);
        return;
      }
      const question = String(args.question || '').trim();
      if (!question) {
        sendResult(id, {
          content: [{type: 'text', text: 'Error: `question` is required.'}],
          isError: true,
        });
        return;
      }
      try {
        const answer = await askVelocityAgent(question);
        sendResult(id, {content: [{type: 'text', text: answer}]});
      } catch (err) {
        sendResult(id, {
          content: [{type: 'text', text: `Velocity Agent error: ${err.message}`}],
          isError: true,
        });
      }
      return;
    }

    default:
      sendError(id, -32601, `Method not found: ${method}`);
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (_e) {
      continue; // ignore malformed lines
    }
    handleMessage(msg).catch((err) => {
      if (msg && msg.id != null) sendError(msg.id, -32603, `Internal error: ${err.message}`);
    });
  }
});

process.stdin.on('end', () => process.exit(0));
