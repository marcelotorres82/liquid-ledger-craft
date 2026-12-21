import test from 'node:test';
import assert from 'node:assert/strict';
import { createOAuthState, verifyOAuthState, clearOAuthStateCookie } from '../lib/auth.js';
import authHandler from '../api/auth.js';

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    getHeader(name) {
      return this.headers[name];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.ended = true;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
  return res;
}

test('createOAuthState and verifyOAuthState validate matching signed state cookie', () => {
  const { stateToken, stateCookie } = createOAuthState();
  assert.ok(stateToken);
  assert.match(stateCookie, /oauth_state=/);

  const req = {
    headers: {
      cookie: stateCookie.split(';')[0],
    },
  };

  assert.equal(verifyOAuthState(req, stateToken), true);
  assert.equal(verifyOAuthState(req, 'tampered.token'), false);
  assert.match(clearOAuthStateCookie(), /Max-Age=0/);
});

test('GET /api/auth?action=google-config reports Google OAuth status and mode', async () => {
  const prevId = process.env.GOOGLE_CLIENT_ID;
  const prevSecret = process.env.GOOGLE_CLIENT_SECRET;

  try {
    process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';

    const req = {
      method: 'GET',
      url: '/api/auth?action=google-config',
      query: { action: 'google-config' },
      headers: { host: 'localhost:3000' },
    };
    const res = createMockRes();

    await authHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.enabled, true);
    assert.equal(res.body.mode, 'redirect');
    assert.equal(res.body.clientId, 'test-client-id.apps.googleusercontent.com');
  } finally {
    if (prevId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevId;
    if (prevSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = prevSecret;
  }
});

test('GET /api/auth?action=google redirects to accounts.google.com with signed state cookie', async () => {
  const prevId = process.env.GOOGLE_CLIENT_ID;
  const prevSecret = process.env.GOOGLE_CLIENT_SECRET;

  try {
    process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';

    const req = {
      method: 'GET',
      url: '/api/auth?action=google',
      query: { action: 'google' },
      headers: { host: 'localhost:3000' },
    };
    const res = createMockRes();

    await authHandler(req, res);

    assert.equal(res.statusCode, 302);
    assert.match(res.headers.Location, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
    assert.match(res.headers.Location, /client_id=test-client-id\.apps\.googleusercontent\.com/);
    assert.ok(res.headers['Set-Cookie']);
  } finally {
    if (prevId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevId;
    if (prevSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = prevSecret;
  }
});

test('GET /api/auth?action=google-callback rejects invalid OAuth CSRF state', async () => {
  const req = {
    method: 'GET',
    url: '/api/auth?action=google-callback&code=abc&state=invalid',
    query: { action: 'google-callback', code: 'abc', state: 'invalid' },
    headers: { host: 'localhost:3000', cookie: '' },
  };
  const res = createMockRes();

  await authHandler(req, res);

  assert.equal(res.statusCode, 302);
  assert.match(res.headers.Location, /auth_error=invalid_state/);
});
