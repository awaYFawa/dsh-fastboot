/**
 * Host entry for @dsh-user/dsh-fastboot.
 *
 * Strictly read-only on startup: never modifies app.asar or local plugin files
 * automatically. Registers four same-origin HTTP routes on the DSH Host webServer:
 *   - GET  /fastboot/status
 *   - POST /fastboot/apply
 *   - POST /fastboot/revert
 *   - POST /fastboot/clear-cache
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inspectStatus, applyAll, revertAll, clearCache } from './lib/engine.mjs';

const PKG_PATH = fileURLToPath(new URL('./package.json', import.meta.url));
let VERSION = '1.0.0';
try {
  VERSION = JSON.parse(readFileSync(PKG_PATH, 'utf8')).version || VERSION;
} catch {
  /* fallback */
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  try {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
    });
    res.end(body);
  } catch {
    /* client disconnected */
  }
}

function errorResponse(res, error) {
  const code = (error && error.code) || 'INTERNAL_ERROR';
  const status = code === 'ASAR_LOCKED' ? 409 : code === 'ASAR_NOT_FOUND' || code === 'BACKUP_NOT_FOUND' ? 404 : 500;
  sendJson(res, status, {
    ok: false,
    code,
    error: String((error && error.message) || error || 'unknown error'),
  });
}

/**
 * @param {any} ctx
 */
export function apply(ctx) {
  try {
    ctx.inject(['webServer'], (scope) => {
      const webServer = scope.get('webServer');
      if (!webServer || typeof webServer.register !== 'function') return;

      const routes = [
        {
          path: '/fastboot/status',
          handler(req, res) {
            req.resume();
            if (req.method !== 'GET') {
              res.setHeader('allow', 'GET');
              sendJson(res, 405, { ok: false, error: 'method not allowed' });
              return;
            }
            try {
              sendJson(res, 200, { ok: true, version: VERSION, ...inspectStatus() });
            } catch (error) {
              errorResponse(res, error);
            }
          },
        },
        {
          path: '/fastboot/apply',
          handler(req, res) {
            req.resume();
            if (req.method !== 'POST') {
              res.setHeader('allow', 'POST');
              sendJson(res, 405, { ok: false, error: 'method not allowed' });
              return;
            }
            try {
              sendJson(res, 200, applyAll());
            } catch (error) {
              errorResponse(res, error);
            }
          },
        },
        {
          path: '/fastboot/revert',
          handler(req, res) {
            req.resume();
            if (req.method !== 'POST') {
              res.setHeader('allow', 'POST');
              sendJson(res, 405, { ok: false, error: 'method not allowed' });
              return;
            }
            try {
              sendJson(res, 200, revertAll());
            } catch (error) {
              errorResponse(res, error);
            }
          },
        },
        {
          path: '/fastboot/clear-cache',
          handler(req, res) {
            req.resume();
            if (req.method !== 'POST') {
              res.setHeader('allow', 'POST');
              sendJson(res, 405, { ok: false, error: 'method not allowed' });
              return;
            }
            try {
              sendJson(res, 200, clearCache());
            } catch (error) {
              errorResponse(res, error);
            }
          },
        },
      ];

      const disposers = [];
      for (const route of routes) {
        try {
          disposers.push(webServer.register({ kind: 'exact', path: route.path, handler: route.handler }));
        } catch {
          /* isolate individual route registration failures */
        }
      }

      scope.effect(
        () => () => {
          for (const dispose of disposers) {
            try {
              if (typeof dispose === 'function') dispose();
            } catch {
              /* ignore teardown errors */
            }
          }
        },
        'dsh-fastboot: routes'
      );
    });
  } catch {
    /* never block host startup */
  }
}
