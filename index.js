/**
 * Host entry for @YFawa/dsh-fastboot.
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

function selectedPlugins(req) {
  const selection = req.headers?.['x-fastboot-layer-b'];
  if (selection === undefined) return undefined;
  return selection === 'none' ? [] : selection.split(',');
}

function errorResponse(res, error) {
  const code = (error && error.code) || 'INTERNAL_ERROR';
  const status = ['ASAR_LOCKED', 'ASAR_UNPACKED', 'FASTBOOT_BUSY', 'FASTBOOT_RECOVERED'].includes(code)
    ? 409 : ['ASAR_NOT_FOUND', 'BACKUP_NOT_FOUND'].includes(code) ? 404 : 500;
  sendJson(res, status, {
    ok: false,
    code,
    error: String((error && error.message) || error || 'unknown error'),
  });
}

function checkRouteAdmission(ctx, req, res, peer) {
  // DSH 0.3+: WebServer enforces `auth: 'required'` via `webserver/authorize`
  // and passes the admitted Peer directly as the 3rd handler argument.
  if (peer !== undefined && peer !== null) {
    if (!peer.principal || peer.principal.kind !== 'owner') {
      req.resume();
      sendJson(res, 403, { ok: false, error: 'owner access required' });
      return false;
    }
    return true;
  }
  // DSH 0.2.x fallback: invoke Host connection admission hooks directly.
  let connection = null;
  try {
    connection = ctx.get('connection');
  } catch {
    connection = null;
  }
  if (connection && typeof connection.requestRejection === 'function') {
    const rejection = connection.requestRejection(req);
    if (rejection) {
      const status =
        typeof rejection === 'number'
          ? rejection
          : typeof rejection.status === 'number'
            ? rejection.status
            : 403;
      req.resume();
      sendJson(res, status, { ok: false, error: 'forbidden' });
      return false;
    }
    return true;
  }
  if (connection && typeof connection.admit === 'function') {
    const decision = connection.admit(req);
    if (decision === true) return true;
    if (decision && typeof decision === 'object') {
      if (typeof decision.rejection === 'number') {
        req.resume();
        sendJson(res, decision.rejection, { ok: false, error: 'forbidden' });
        return false;
      }
      if (decision.ok === false || (typeof decision.status === 'number' && decision.status >= 400)) {
        req.resume();
        sendJson(res, typeof decision.status === 'number' ? decision.status : 403, {
          ok: false,
          error: 'forbidden',
        });
        return false;
      }
      if (decision.ok === true || decision.peer !== undefined || decision.principal !== undefined) {
        return true;
      }
    }
    const status = typeof decision === 'number' && decision >= 400 ? decision : 403;
    req.resume();
    sendJson(res, status, { ok: false, error: 'forbidden' });
    return false;
  }
  // Fail closed when neither WebServer peer admission nor connection hooks exist.
  req.resume();
  sendJson(res, 403, { ok: false, error: 'route admission unavailable' });
  return false;
}

/**
 * @param {any} ctx
 */
const DEFERRED_IDS = new Set(["dsh-bili-watch","dsh-context","dsh-mobile-plugin","@changfenhuang/dsh-genui","dsh-better-sidebar","billion-context","dsh-cost-meter","dshmarket","dsh-purge-community","dsh-synapse","dsh-whale-widget","dsh-meme","dsh-parallax","dsh-better-input","@michengai/dsh-skills-manager"]);
function scheduleDeferred(scope) {
  const loader = scope.get("loader");
  if (!loader?.entries) return;
  const timer = setTimeout(() => {
    for (const entry of loader.entries()) {
      if (!DEFERRED_IDS.has(entry.options?.id) && !DEFERRED_IDS.has(entry.options?.name)) continue;
      if (entry.options?.disabled !== true) continue;
      Promise.resolve(entry.update({ disabled: false })).catch(() => {});
    }
  }, 5000);
  scope.effect(() => () => clearTimeout(timer));
}

export function apply(ctx) {
  try {
    ctx.inject(['webServer'], (scope) => {
      const webServer = scope.get('webServer');
      if (!webServer || typeof webServer.register !== 'function') return;

      const routes = [
        {
          path: '/fastboot/status',
          handler(req, res, peer) {
            if (!checkRouteAdmission(scope, req, res, peer)) return;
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
          handler(req, res, peer) {
            if (!checkRouteAdmission(scope, req, res, peer)) return;
            req.resume();
            if (req.method !== 'POST') {
              res.setHeader('allow', 'POST');
              sendJson(res, 405, { ok: false, error: 'method not allowed' });
              return;
            }
            try {
              sendJson(res, 200, applyAll(selectedPlugins(req)));
            } catch (error) {
              errorResponse(res, error);
            }
          },
        },
        {
          path: '/fastboot/revert',
          handler(req, res, peer) {
            if (!checkRouteAdmission(scope, req, res, peer)) return;
            req.resume();
            if (req.method !== 'POST') {
              res.setHeader('allow', 'POST');
              sendJson(res, 405, { ok: false, error: 'method not allowed' });
              return;
            }
            try {
              sendJson(res, 200, revertAll(selectedPlugins(req)));
            } catch (error) {
              errorResponse(res, error);
            }
          },
        },
        {
          path: '/fastboot/clear-cache',
          handler(req, res, peer) {
            if (!checkRouteAdmission(scope, req, res, peer)) return;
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

      scheduleDeferred(scope);
      const disposers = [];
      for (const route of routes) {
        try {
          disposers.push(
            webServer.register({
              kind: 'exact',
              path: route.path,
              auth: 'required',
              handler: route.handler,
            })
          );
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

