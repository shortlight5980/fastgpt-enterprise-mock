'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_PORT = 3045;
const MAX_BODY_BYTES = 1024 * 1024;
const BANK_DATA_PATH = process.env.BANK_DATA_PATH || path.join(__dirname, 'bank.json');
const AUTH_SUCCESS_ENABLED_ENV = 'AUTH_SUCCESS_ENABLED';

let bankCache = {
  mtimeMs: 0,
  data: null
};

function formatLogTime(date = new Date()) {
  return date.toISOString();
}

function nowTimestamp() {
  return Date.now();
}

function createRequestContext(req, url) {
  return {
    requestId: crypto.randomUUID(),
    startAt: process.hrtime.bigint(),
    method: req.method,
    path: url.pathname
  };
}

function maskSecret(value) {
  if (!value) {
    return '<empty>';
  }

  if (value.length <= 8) {
    return `${value.slice(0, 2)}***`;
  }

  return `${value.slice(0, 4)}***${value.slice(-4)}`;
}

function maskAccountNo(value) {
  if (!value) {
    return '';
  }

  return value.length <= 4 ? value : `****${value.slice(-4)}`;
}

function logRequestStart(req, context) {
  console.log(
    `[${formatLogTime()}] [${context.requestId}] --> ${context.method} ${context.path} x-api-key=${maskSecret(
      getHeader(req, 'x-api-key') || ''
    )}`
  );
}

function bindRequestFinishLog(res, context) {
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - context.startAt) / 1e6;

    console.log(
      `[${formatLogTime()}] [${context.requestId}] <-- ${context.method} ${context.path} status=${res.statusCode} duration=${durationMs.toFixed(
        1
      )}ms`
    );
  });
}

function logEnterpriseAuthResult(context, body, data) {
  console.log(
    [
      `[${formatLogTime()}] [${context.requestId}] enterprise-auth`,
      `result=${data.isTransactionSuccess ? 'success' : 'failed'}`,
      `respCode=${data.respCode}`,
      `orderId=${data.orderId}`,
      `transAmt=${data.transAmt}`,
      `isCharged=${data.isCharged}`,
      `key=${body.key}`,
      `enterpriseName=${body.keyName}`,
      `legalPersonName=${body.usrName}`,
      `accountBank=${body.accountBank || ''}`,
      `accountNo=${maskAccountNo(body.accountNo)}`
    ].join(' ')
  );
}

function createError(code, message) {
  return {
    code,
    message,
    errorId: crypto.randomUUID(),
    timestamp: nowTimestamp()
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);

  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-API-Key'
  });
  res.end(body);
}

function sendError(res, statusCode, code, message) {
  sendJson(res, statusCode, {
    success: false,
    error: createError(code, message)
  });
}

function getHeader(req, name) {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * 校验 FastGPT 调用侧传入的 API Key。
 * mock 服务保持与真实服务一致的边界行为：服务端密钥缺失或长度不足时，
 * 所有业务接口都返回 401，避免本地调试时误以为认证已经生效。
 */
function verifyApiKey(req) {
  const expectedApiKey = process.env.FASTGPT_API_KEY;
  const actualApiKey = getHeader(req, 'x-api-key');

  if (!expectedApiKey || expectedApiKey.length < 32) {
    return 'FastGPT API key is not configured';
  }

  if (!actualApiKey || !actualApiKey.trim()) {
    return 'Invalid FastGPT API key';
  }

  if (actualApiKey !== expectedApiKey) {
    return 'Invalid FastGPT API key';
  }

  return null;
}

/**
 * 按文档描述读取银行映射文件，并根据 mtime 自动刷新缓存。
 * 这样调试时直接改 src/bank.json 或 BANK_DATA_PATH 指向的文件即可生效。
 */
function loadBanks() {
  const stat = fs.statSync(BANK_DATA_PATH);

  if (bankCache.data && bankCache.mtimeMs === stat.mtimeMs) {
    return bankCache.data;
  }

  const raw = fs.readFileSync(BANK_DATA_PATH, 'utf8');
  const parsed = JSON.parse(raw);

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('bank.json must be an object map');
  }

  bankCache = {
    mtimeMs: stat.mtimeMs,
    data: parsed
  };

  return parsed;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body is too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');

      if (!raw.trim()) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Request body must be valid JSON'), { statusCode: 400 }));
      }
    });

    req.on('error', reject);
  });
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateEnterpriseAuthInput(body) {
  const errors = [];

  if (!isNonEmptyString(body.key)) {
    errors.push('key is required');
  } else if (body.key.length < 5 || body.key.length > 20) {
    errors.push('key length must be between 5 and 20');
  }

  if (!isNonEmptyString(body.keyName)) {
    errors.push('keyName is required');
  }

  if (!isNonEmptyString(body.usrName)) {
    errors.push('usrName is required');
  }

  if (!isNonEmptyString(body.accountNo)) {
    errors.push('accountNo is required');
  } else if (body.accountNo.length > 32) {
    errors.push('accountNo length must be between 1 and 32');
  }

  if (body.subBank !== undefined && body.subBank !== null && body.subBank !== '') {
    if (typeof body.subBank !== 'string' || body.subBank.length !== 12) {
      errors.push('subBank length must be 12 when provided');
    }
  }

  return errors;
}

function formatOrderId(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');

  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('');
}

function randomTransAmt() {
  return String(crypto.randomInt(1, 101));
}

function isAuthSuccessEnabled() {
  const value = process.env[AUTH_SUCCESS_ENABLED_ENV];

  if (value === undefined || value === '') {
    return true;
  }

  return !['0', 'false', 'off', 'no'].includes(value.toLowerCase());
}

/**
 * 生成企业认证 mock 结果。
 * 该 mock 服务不扩展接口契约：只读取接口文档声明的字段。
 * 认证开关来自服务端环境变量，关闭时返回文档里的业务认证失败形态。
 */
function createEnterpriseAuthData(body) {
  const authSuccessEnabled = isAuthSuccessEnabled();

  return {
    respCode: authSuccessEnabled ? '00000000' : '30600001',
    respMsg: authSuccessEnabled ? '认证/查询成功' : '企业认证开关已关闭',
    isTransactionSuccess: authSuccessEnabled,
    key: body.key,
    accountBank: body.accountBank || '',
    accountNo: body.accountNo,
    enterpriseName: body.keyName,
    legalPersonName: body.usrName,
    orderId: formatOrderId(),
    isCharged: authSuccessEnabled,
    transAmt: authSuccessEnabled ? randomTransAmt() : '0'
  };
}

async function handleEnterpriseAuth(req, res, context) {
  const body = await readJsonBody(req);
  const errors = validateEnterpriseAuthInput(body);

  if (errors.length > 0) {
    sendError(res, 400, 'BAD_REQUEST', errors.join('; '));
    return;
  }

  const data = createEnterpriseAuthData(body);

  logEnterpriseAuthResult(context, body, data);

  sendJson(res, 200, {
    success: true,
    data,
    error: null
  });
}

function handleBanks(_req, res) {
  try {
    sendJson(res, 200, {
      success: true,
      data: loadBanks(),
      error: null
    });
  } catch (error) {
    sendError(res, 500, 'BANK_DATA_ERROR', error.message);
  }
}

async function requestListener(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const context = createRequestContext(req, url);

  bindRequestFinishLog(res, context);
  logRequestStart(req, context);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,X-API-Key'
    });
    res.end();
    return;
  }

  if (url.pathname === '/v1/enterprise-auth' || url.pathname === '/v1/banks') {
    const authError = verifyApiKey(req);
    if (authError) {
      sendError(res, 401, 'UNAUTHORIZED', authError);
      return;
    }
  }

  try {
    if (url.pathname === '/v1/enterprise-auth') {
      if (req.method !== 'POST') {
        sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Use POST /v1/enterprise-auth');
        return;
      }
      await handleEnterpriseAuth(req, res, context);
      return;
    }

    if (url.pathname === '/v1/banks') {
      if (req.method !== 'GET') {
        sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Use GET /v1/banks');
        return;
      }
      handleBanks(req, res);
      return;
    }

    sendError(res, 404, 'NOT_FOUND', 'Route not found');
  } catch (error) {
    const statusCode = error.statusCode || 500;
    const code = statusCode === 400 ? 'BAD_REQUEST' : statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : 'INTERNAL_ERROR';
    sendError(res, statusCode, code, error.message || 'Internal server error');
  }
}

const port = Number(process.env.PORT || DEFAULT_PORT);
const server = http.createServer(requestListener);

server.listen(port, () => {
  console.log(`FastGPT API Key auth mock service is listening on http://localhost:${port}`);
  console.log(`Business APIs: POST /v1/enterprise-auth, GET /v1/banks`);
  console.log(`Enterprise auth success switch: ${isAuthSuccessEnabled() ? 'on' : 'off'} (${AUTH_SUCCESS_ENABLED_ENV})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => {
      console.log('Mock service stopped.');
      process.exit(0);
    });
  });
}
