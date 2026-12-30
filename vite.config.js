import { defineConfig } from 'vite';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = path.join(__dirname, 'studio');
const STUDIO_CACHE = path.join(__dirname, 'scripts', 'cache', 'studio');
const PROJECT_JSON = path.join(STUDIO_DIR, 'project.json');
const BAKER_SCRIPT = path.join(__dirname, 'scripts', 'apply_studio_edits.py');

function erzurumStudioPlugin() {
  let bakeState = {
    status: 'idle', // idle | running | done | error
    mode: null,
    startedAt: 0,
    finishedAt: 0,
    logs: [],
    error: null,
  };

  function runPython(args, onDone) {
    const proc = spawn('python', ['-u', BAKER_SCRIPT, ...args], {
      cwd: __dirname,
      windowsHide: true,
    });
    proc.stdout.on('data', (d) => {
      const lines = d.toString().split(/\r?\n/).filter(Boolean);
      bakeState.logs.push(...lines);
      if (bakeState.logs.length > 160) bakeState.logs = bakeState.logs.slice(-160);
    });
    proc.stderr.on('data', (d) => {
      const lines = d.toString().split(/\r?\n/).filter(Boolean);
      bakeState.logs.push(...lines.map((l) => `[ERR] ${l}`));
    });
    proc.on('close', (code) => {
      onDone(code === 0, code);
    });
    proc.on('error', (err) => {
      bakeState.logs.push(`[SPAWN ERR] ${err.message}`);
      onDone(false, -1);
    });
  }

  return {
    name: 'erzurum-16k-studio-dev-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.startsWith('/api/studio/')) return next();

        const urlPath = req.url.split('?')[0];

        // 1. Serve cached native 16K Studio assets (raw_q0..q3.jpg, base_q0..q3.webp, mat_preview.png)
        if (req.method === 'GET' && urlPath.startsWith('/api/studio/asset/')) {
          const fname = path.basename(urlPath.slice('/api/studio/asset/'.length));
          const allowed = /^(raw_q[0-3]\.jpg|base_q[0-3]\.webp|mat_preview\.png)$/;
          if (!allowed.test(fname)) {
            res.statusCode = 403;
            res.end('Forbidden asset');
            return;
          }
          const fpath = path.join(STUDIO_CACHE, fname);
          if (!fs.existsSync(fpath)) {
            res.statusCode = 404;
            res.end('Asset not prepared yet');
            return;
          }
          const ext = path.extname(fname).toLowerCase();
          res.setHeader(
            'Content-Type',
            ext === '.jpg' ? 'image/jpeg' : ext === '.png' ? 'image/png' : 'image/webp'
          );
          res.setHeader('Cache-Control', 'no-store');
          fs.createReadStream(fpath).pipe(res);
          return;
        }

        // 1B. GET /api/studio/auto-windows -> list of currently auto-detected rectangular windows (visible & importable!)
        if (req.method === 'GET' && urlPath === '/api/studio/auto-windows') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          const awPath = path.join(STUDIO_CACHE, 'auto_windows.json');
          if (!fs.existsSync(awPath)) {
            res.end('[]');
            return;
          }
          res.end(fs.readFileSync(awPath, 'utf-8'));
          return;
        }

        // 1C. GET /api/studio/auto-lamps -> list of projected auto OSM + Palandöken streetlamps (visible & importable!)
        if (req.method === 'GET' && urlPath === '/api/studio/auto-lamps') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          const alPath = path.join(STUDIO_CACHE, 'auto_lamps.json');
          if (!fs.existsSync(alPath)) {
            res.end('[]');
            return;
          }
          res.end(fs.readFileSync(alPath, 'utf-8'));
          return;
        }

        // 2. GET /api/studio/state -> load studio/project.json
        if (req.method === 'GET' && urlPath === '/api/studio/state') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          if (!fs.existsSync(PROJECT_JSON)) {
            res.statusCode = 404;
            res.end(JSON.stringify({ error: 'Not prepared', needsPrepare: true }));
            return;
          }
          res.end(fs.readFileSync(PROJECT_JSON, 'utf-8'));
          return;
        }

        // 3. POST /api/studio/prepare -> run --prepare if assets aren't ready
        if (req.method === 'POST' && urlPath === '/api/studio/prepare') {
          if (bakeState.status === 'running') {
            res.statusCode = 409;
            res.end(JSON.stringify({ error: 'Already running' }));
            return;
          }
          bakeState = {
            status: 'running',
            mode: 'prepare',
            startedAt: Date.now(),
            finishedAt: 0,
            logs: ['[STUDIO] 16K Stüdyo önizleme katmanları hazırlanıyor...'],
            error: null,
          };
          runPython(['--prepare'], (ok, code) => {
            bakeState.status = ok ? 'done' : 'error';
            bakeState.finishedAt = Date.now();
            if (!ok) bakeState.error = `Prepare failed (exit ${code})`;
          });
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, status: 'running' }));
          return;
        }

        // 4. POST /api/studio/save -> save studio/project.json
        if (req.method === 'POST' && urlPath === '/api/studio/save') {
          let body = '';
          req.on('data', (chunk) => { body += chunk; });
          req.on('end', () => {
            try {
              const parsed = JSON.parse(body);
              fs.mkdirSync(STUDIO_DIR, { recursive: true });
              fs.writeFileSync(PROJECT_JSON, JSON.stringify(parsed, null, 2), 'utf-8');
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ ok: true, savedAt: Date.now() }));
            } catch (err) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: err.message }));
            }
          });
          return;
        }

        // 5. POST /api/studio/bake -> save + run native 16K Python baker (fast or full3d)
        if (req.method === 'POST' && urlPath === '/api/studio/bake') {
          if (bakeState.status === 'running') {
            res.statusCode = 409;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: 'Bake işlemi zaten devam ediyor.' }));
            return;
          }
          let body = '';
          req.on('data', (chunk) => { body += chunk; });
          req.on('end', () => {
            try {
              const payload = JSON.parse(body || '{}');
              const mode = payload.mode === 'full3d' ? 'full3d' : 'fast';
              if (payload.project) {
                fs.mkdirSync(STUDIO_DIR, { recursive: true });
                fs.writeFileSync(PROJECT_JSON, JSON.stringify(payload.project, null, 2), 'utf-8');
              }
              bakeState = {
                status: 'running',
                mode,
                startedAt: Date.now(),
                finishedAt: 0,
                logs: [`[STUDIO] Native 16K Bake başlatıldı (mod: ${mode})...`],
                error: null,
              };
              runPython(['--bake', mode], (ok, code) => {
                bakeState.status = ok ? 'done' : 'error';
                bakeState.finishedAt = Date.now();
                if (!ok) bakeState.error = `Bake başarısız (kod ${code})`;
              });
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ ok: true, status: 'running', mode }));
            } catch (err) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: err.message }));
            }
          });
          return;
        }

        // 6. GET /api/studio/bake-status -> live progress polling
        if (req.method === 'GET' && urlPath === '/api/studio/bake-status') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(bakeState));
          return;
        }

        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [erzurumStudioPlugin()],
  build: {
    rollupOptions: {
      input: path.resolve(__dirname, 'index.html'),
    },
  },
});
