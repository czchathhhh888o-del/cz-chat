import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { buildProjectZipBuffer } from './server/exportZip';
import { pushProjectToGitHub } from './server/githubPush';
import { getOrCreateSigningInfo } from './server/keystoreManager';

const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '512kb' }));

const ANDROID_PACKAGE_NAME =
  (process.env.ANDROID_PACKAGE_NAME || 'com.czchat.app').trim() || 'com.czchat.app';

function getAndroidFingerprints(): string[] {
  const raw = (process.env.ANDROID_SHA256_FINGERPRINT || '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim().toUpperCase())
    .filter((item) => /^[A-F0-9]{2}(:[A-F0-9]{2}){31}$/.test(item));
}

app.get('/.well-known/assetlinks.json', (_req: Request, res: Response) => {
  const fingerprints = getAndroidFingerprints();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  res.json([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: ANDROID_PACKAGE_NAME,
        sha256_cert_fingerprints:
          fingerprints.length > 0
            ? fingerprints
            : ['REPLACE_WITH_YOUR_PLAY_CONSOLE_OR_KEYSTORE_SHA256_FINGERPRINT'],
      },
    },
  ]);
});

app.get('/api/health', (_req: Request, res: Response) => {
  const fingerprints = getAndroidFingerprints();
  res.json({
    ok: true,
    backend: 'firebase-firestore',
    twa: {
      packageName: ANDROID_PACKAGE_NAME,
      assetLinksConfigured: fingerprints.length > 0,
      fingerprintCount: fingerprints.length,
    },
  });
});

app.get('/api/android-signing-info', (_req: Request, res: Response) => {
  try {
    const info = getOrCreateSigningInfo(process.cwd());
    res.json({
      packageName: ANDROID_PACKAGE_NAME,
      sha1: info.sha1,
      sha256: info.sha256,
    });
  } catch (err) {
    res.status(500).json({
      error:
        err instanceof Error ? err.message : 'Unable to read signing info.',
    });
  }
});

app.get('/api/export-project-zip', (_req: Request, res: Response) => {
  try {
    const zipBuffer = buildProjectZipBuffer(process.cwd());
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="CZ-Chat-GitHub-Ready.zip"'
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.send(zipBuffer);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to package project ZIP.',
    });
  }
});

app.post('/api/push-to-github', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as {
      token?: unknown;
      repoName?: unknown;
      isPrivate?: unknown;
    };
    const token = typeof body.token === 'string' ? body.token : '';
    const repoName = typeof body.repoName === 'string' ? body.repoName : 'cz-chat';
    const isPrivate = Boolean(body.isPrivate);

    if (!token.trim()) {
      res.status(400).json({ error: 'GitHub token is required.' });
      return;
    }

    const result = await pushProjectToGitHub({
      token,
      repoName,
      isPrivate,
      rootDir: process.cwd(),
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error:
        err instanceof Error
          ? err.message
          : 'Failed to push project to GitHub.',
    });
  }
});

app.post('/api/translate', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as {
      text?: unknown;
      targetLang?: unknown;
    };
    const rawText = typeof body.text === 'string' ? body.text.trim() : '';
    const rawLang = typeof body.targetLang === 'string' ? body.targetLang.trim() : 'en';

    if (!rawText) {
      res.status(400).json({ error: 'Text is required.' });
      return;
    }
    if (!/^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(rawLang)) {
      res.status(400).json({ error: 'Invalid target language code.' });
      return;
    }

    const clipped = rawText.slice(0, 3000);
    let translatedText = '';
    let detectedLang = 'auto';

    // 1. Try Google GTX endpoint
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(rawLang)}&dt=t&q=${encodeURIComponent(clipped)}`;
      const upstream = await fetch(url, {
        method: 'GET',
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(6000),
      });
      if (upstream.ok) {
        const data = (await upstream.json()) as unknown;
        if (Array.isArray(data)) {
          if (Array.isArray(data[0])) {
            const parts: string[] = [];
            for (const chunk of data[0]) {
              if (Array.isArray(chunk) && typeof chunk[0] === 'string') {
                parts.push(chunk[0]);
              }
            }
            if (parts.length > 0) translatedText = parts.join('');
          }
          if (typeof data[2] === 'string') {
            detectedLang = data[2];
          }
        }
      }
    } catch {
      // Fall through to secondary translation provider
    }

    // 2. Automatic fallback via MyMemory API (when GTX is rate-limited or unreachable)
    if (!translatedText) {
      const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clipped.slice(0, 500))}&langpair=${encodeURIComponent(`Autodetect|${rawLang}`)}`;
      const mmRes = await fetch(mmUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(7000),
      });
      if (mmRes.ok) {
        const mmData = (await mmRes.json()) as {
          responseData?: { translatedText?: string; detectedLanguage?: string };
        };
        if (mmData.responseData?.translatedText) {
          translatedText = mmData.responseData.translatedText;
          if (mmData.responseData.detectedLanguage) {
            detectedLang = mmData.responseData.detectedLanguage;
          }
        }
      }
    }

    if (!translatedText) {
      res.status(502).json({ error: 'Translation service unavailable.' });
      return;
    }

    res.json({
      translatedText,
      detectedLang,
      targetLang: rawLang,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Translation failed.',
    });
  }
});

app.use((req: Request, res: Response, next) => {
  if (req.path === '/dev-sw.js' || req.path === '/sw.js') {
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (req.path === '/manifest.webmanifest') {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  next();
});

const server = http.createServer(app);

async function startServer(): Promise<void> {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (
            filePath.endsWith('sw.js') ||
            filePath.endsWith('manifest.webmanifest') ||
            filePath.endsWith('index.html')
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('/{*splat}', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`CZ Chat server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
