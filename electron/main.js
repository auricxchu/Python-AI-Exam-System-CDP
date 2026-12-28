
const { app, BrowserWindow, ipcMain, protocol, screen } = require('electron');
const os = require('os');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const { autoUpdater } = require('electron-updater');
const imageCacheDir = path.join(app.getPath('userData'), 'image-cache');
const draftDir = path.join(app.getPath('userData'), 'exam-drafts');
let secureExamMode = false;
let secureExamRefocusPending = false;

// ── Auto-updater config ──
autoUpdater.logger = console;
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = true;
autoUpdater.allowDowngrade = false;

const SQUIRREL_EVENT_ARGS = new Set([
  '--squirrel-install',
  '--squirrel-updated',
  '--squirrel-uninstall',
  '--squirrel-obsolete',
  '--squirrel-firstrun'
]);

let downloadedUpdateInfo = null;
let downloadedUpdateFiles = null;
let downloadedUpdateReadyForInstall = false;
let updateQuitInProgress = false;
let updateQuitFallbackTimer = null;

const ghToken = process.env.GH_TOKEN;
if (ghToken) {
  autoUpdater.requestHeaders = {
    ...(autoUpdater.requestHeaders || {}),
    Authorization: `token ${ghToken}`
  };
}

const PRIVATE_REPO_UPDATE_MESSAGE = '更新服务暂未配置（仓库可能为私有），请联系管理员。';

const isPrivateRepoUpdateError = (error) => {
  const statusCode = error?.statusCode || error?.status || error?.response?.statusCode || error?.response?.status;
  const message = String(error?.message || error || '');

  return statusCode === 404
    || /(^|[^0-9])404([^0-9]|$)/.test(message)
    || (/releases\.atom/i.test(message) && /(not found|private)/i.test(message));
};

const getUpdateErrorMessage = (error, fallback = '检查更新失败') => {
  console.error('[autoUpdater] error:', error);
  if (!error) return fallback;
  if (isPrivateRepoUpdateError(error)) {
    return PRIVATE_REPO_UPDATE_MESSAGE;
  }
  const msg = error?.message || error?.toString?.() || '';
  return msg || fallback;
};

const sendToRenderer = (channel, data) => {
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, data);
    }
  });
};

const prepareWindowsForUpdateQuit = () => {
  secureExamMode = false;
  secureExamRefocusPending = false;

  BrowserWindow.getAllWindows().forEach((win) => {
    if (win.isDestroyed()) return;
    try {
      win.setClosable(true);
    } catch (error) {
      console.warn('[autoUpdater] Failed to mark window closable before update quit:', error);
    }
    try {
      win.setAlwaysOnTop(false);
      win.setVisibleOnAllWorkspaces(false);
    } catch (error) {
      console.warn('[autoUpdater] Failed to relax window policy before update quit:', error);
    }
  });
};

const clearUpdateQuitFallback = () => {
  if (updateQuitFallbackTimer) {
    clearTimeout(updateQuitFallbackTimer);
    updateQuitFallbackTimer = null;
  }
};

const scheduleUpdateQuitFallback = () => {
  clearUpdateQuitFallback();
  updateQuitFallbackTimer = setTimeout(() => {
    if (!updateQuitInProgress) return;
    console.warn('[autoUpdater] quitAndInstall did not restart within fallback window; falling back to app.relaunch().');
    try {
      app.relaunch();
    } finally {
      app.exit(0);
    }
  }, 3000);
};

const handleSquirrelStartupEvent = () => {
  const squirrelEvent = process.argv.find((arg) => SQUIRREL_EVENT_ARGS.has(arg));
  if (!squirrelEvent) return false;

  console.log('[autoUpdater] Squirrel startup event detected; exiting without creating window:', squirrelEvent);
  return true;
};

const quitAndInstallUpdate = (source = 'ipc') => {
  console.log('[autoUpdater] quit-and-install requested:', {
    source,
    appIsPackaged: app.isPackaged,
    platform: process.platform,
    updateDownloadedEventReceived: !!downloadedUpdateInfo,
    updateReadyForInstall: downloadedUpdateReadyForInstall,
    downloadedUpdateFiles,
    windowCount: BrowserWindow.getAllWindows().length
  });

  if (updateQuitInProgress) {
    console.log('[autoUpdater] quit-and-install already in progress.');
    return { success: true, alreadyInProgress: true };
  }

  updateQuitInProgress = true;
  autoUpdater.autoInstallOnAppQuit = true;
  prepareWindowsForUpdateQuit();

  try {
    if (process.platform === 'darwin') {
      autoUpdater.quitAndInstall();
    } else {
      autoUpdater.quitAndInstall(true, true);
    }
    console.log('[autoUpdater] quitAndInstall invoked.');
    scheduleUpdateQuitFallback();
    return { success: true };
  } catch (error) {
    updateQuitInProgress = false;
    clearUpdateQuitFallback();
    console.error('[autoUpdater] quitAndInstall threw:', error);
    sendToRenderer('update-error', { message: getUpdateErrorMessage(error, '重启安装失败') });
    return { success: false, error: error?.message || String(error) };
  }
};

// `leftWindow` marks the events that count as "left the exam window" in the teacher's list.
const notifyExamSecurityWarning = (reason, leftWindow = false) => {
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) {
      window.webContents.send('exam-security-warning', {
        reason,
        leftWindow,
        occurredAt: new Date().toISOString()
      });
    }
  });
};

const refocusSecureWindow = (win) => {
  if (!secureExamMode || !win || win.isDestroyed() || secureExamRefocusPending) return;
  secureExamRefocusPending = true;

  setTimeout(() => {
    try {
      if (win.isMinimized()) {
        win.restore();
      }
      if (!win.isVisible()) {
        win.show();
      }
      if (!win.isFocused()) {
        win.focus();
      }
      win.moveTop();
    } finally {
      secureExamRefocusPending = false;
    }
  }, 80);
};

const applyExamWindowPolicy = (win) => {
  if (!win || win.isDestroyed()) return;
  secureExamMode = true;
  win.setAutoHideMenuBar(false);
  win.setMenuBarVisibility(false);
  if (typeof win.removeMenu === 'function') {
    win.removeMenu();
  }
  win.setMinimizable(false);
  win.setMaximizable(false);
  win.setResizable(false);
  win.setClosable(false);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // Maximize borderless instead of fullscreen — taskbar with IME toolbar stays visible
  win.setBounds(screen.getPrimaryDisplay().workArea);
  win.center();
  refocusSecureWindow(win);
};

const clearExamWindowPolicy = (win) => {
  if (!win || win.isDestroyed()) return;
  secureExamMode = false;
  secureExamRefocusPending = false;
  win.setAlwaysOnTop(false);
  win.setVisibleOnAllWorkspaces(false);
  // Keep closable/minimizable/maximizable disabled — frameless window
  // must not show traffic-light buttons after exam ends.
  win.setResizable(false);
  win.setMenuBarVisibility(false);
  win.setAutoHideMenuBar(true);
  // Restore borderless maximized state
  win.setBounds(screen.getPrimaryDisplay().workArea);
  win.center();
};

const shouldBlockExamShortcut = (input) => {
  const key = String(input.key || '').toLowerCase();
  return (
    key === 'alt' ||
    key === 'meta' ||
    key === 'f11' ||
    (key === 'r' && input.control) ||
    (key === 'tab' && input.alt) ||
    (key === 'f4' && input.alt) ||
    (key === 'escape' && input.control) ||
    input.meta
  );
};

const sanitizeFileName = (value) => {
  const normalized = String(value || '').trim();
  const safe = normalized.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
  return safe || 'ExamReport.txt';
};

const getUniqueFilePath = async (dirPath, fileName) => {
  const parsed = path.parse(fileName);
  let attempt = 0;

  while (true) {
    const suffix = attempt === 0 ? '' : ` (${attempt})`;
    const candidate = path.join(dirPath, `${parsed.name}${suffix}${parsed.ext || '.txt'}`);
    try {
      await fsp.access(candidate, fs.constants.F_OK);
      attempt += 1;
    } catch {
      return candidate;
    }
  }
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'appimg',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  }
]);

const ensureImageCacheDir = async () => {
  await fsp.mkdir(imageCacheDir, { recursive: true });
};

const getImageCachePath = async (url, contentType) => {
  const hash = crypto.createHash('sha256').update(url).digest('hex');
  let ext = '';
  if (contentType) {
    if (contentType.includes('png')) ext = '.png';
    else if (contentType.includes('jpeg') || contentType.includes('jpg')) ext = '.jpg';
    else if (contentType.includes('gif')) ext = '.gif';
    else if (contentType.includes('webp')) ext = '.webp';
    else if (contentType.includes('svg')) ext = '.svg';
  }

  if (!ext) {
    const urlExt = path.extname(new URL(url).pathname);
    ext = urlExt || '.img';
  }

  const filename = `${hash}${ext}`;
  return { filename, filePath: path.join(imageCacheDir, filename) };
};

// Uploaded images get a new name every time, so a cached copy never goes stale.
const findCachedImage = (url) => {
  const hash = crypto.createHash('sha256').update(url).digest('hex');
  const extensions = ['.png', '.jpg', '.gif', '.webp', '.svg', '.img', path.extname(new URL(url).pathname)];
  return extensions.map((ext) => `${hash}${ext}`).find((name) => fs.existsSync(path.join(imageCacheDir, name)));
};

const downloadImageToCache = async (url) => {
  await ensureImageCacheDir();
  const cached = findCachedImage(url);
  if (cached) return { filename: cached };
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) {
    throw new Error(`Failed to download image: ${res.status}`);
  }
  const contentType = res.headers.get('content-type') || '';
  const { filename, filePath } = await getImageCachePath(url, contentType);
  if (!fs.existsSync(filePath)) {
    const buffer = Buffer.from(await res.arrayBuffer());
    const temporary = `${filePath}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(temporary, buffer);
    await fsp.rename(temporary, filePath);
  }
  return { filename };
};

// The paper's pictures are all requested at the start of an exam, and again when a question is opened.
const imageDownloads = new Map();
const cacheImage = (url) => {
  if (!imageDownloads.has(url)) {
    imageDownloads.set(url, downloadImageToCache(url).finally(() => imageDownloads.delete(url)));
  }
  return imageDownloads.get(url);
};

// ── Answer drafts ──
// Written on every change during the exam, so that a crash or a power cut costs at most a second of work.

const DRAFT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const draftQueues = new Map();

const getDraftPath = (sessionId) => {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(String(sessionId))) {
    throw new Error('Invalid session id');
  }
  return path.join(draftDir, `${sessionId}.json`);
};

// Virus scanners on Windows can hold a new file open for a moment.
const renameWithRetry = async (from, to) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fsp.rename(from, to);
    } catch (error) {
      if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }
};

const writeDraft = async (filePath, json) => {
  await fsp.mkdir(draftDir, { recursive: true });
  const temporary = `${filePath}.tmp`;
  const file = await fsp.open(temporary, 'w');
  try {
    await file.writeFile(String(json), 'utf8');
    await file.sync();
  } finally {
    await file.close();
  }
  await renameWithRetry(temporary, filePath);
};

// Saves and removals of one exam run one after the other, otherwise an old save could win.
const queueDraftTask = (sessionId, task) => {
  const filePath = getDraftPath(sessionId);
  const next = (draftQueues.get(sessionId) || Promise.resolve()).catch(() => {}).then(() => task(filePath));
  draftQueues.set(sessionId, next);
  return next.finally(() => {
    if (draftQueues.get(sessionId) === next) draftQueues.delete(sessionId);
  });
};

const listDrafts = async () => {
  const names = await fsp.readdir(draftDir).catch(() => []);
  const drafts = [];
  for (const name of names.filter((entry) => entry.endsWith('.json'))) {
    const filePath = path.join(draftDir, name);
    try {
      const { mtimeMs } = await fsp.stat(filePath);
      if (Date.now() - mtimeMs > DRAFT_LIFETIME_MS) {
        await fsp.rm(filePath, { force: true });
      } else {
        drafts.push(await fsp.readFile(filePath, 'utf8'));
      }
    } catch (error) {
      console.error('Draft could not be read:', name, error);
    }
  }
  return drafts;
};

// ── Device info for the exam record ──

const VIRTUAL_ADAPTER = /vmware|virtual|vethernet|hyper-v|docker|wsl|tap|tun|vpn|bridge|loopback/i;

// Real network cards first: classroom PCs often have extra adapters from virtual machines.
const getLanIps = () =>
  Object.entries(os.networkInterfaces())
    .flatMap(([name, addresses]) => (addresses || []).map((address) => ({ name, ...address })))
    .filter(({ family, internal, address }) => family === 'IPv4' && !internal && !address.startsWith('169.254.'))
    .sort((a, b) => Number(VIRTUAL_ADAPTER.test(a.name)) - Number(VIRTUAL_ADAPTER.test(b.name)))
    .map(({ address }) => address);

const getMimeType = (fileName) => {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.svg') return 'image/svg+xml';
  return 'application/octet-stream';
};

function createWindow() {
  const windowIcon = app.isPackaged
    ? path.join(process.resourcesPath, 'external-sources', 'app_icon.ico')
    : path.join(__dirname, '../build/app_icon.ico');

  const primaryDisplay = screen.getPrimaryDisplay();
  const { x, y, width, height } = primaryDisplay.workArea;

  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    frame: false,          // Borderless — taskbar stays visible
    resizable: false,      // Prevent window resize by edge dragging
    autoHideMenuBar: true,
    icon: windowIcon,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webSecurity: false,
      // With the tools open a student could read the paper's grading rules or change the score.
      devTools: !app.isPackaged
    }
  });

  win.on('minimize', (event) => {
    if (!secureExamMode) return;
    event.preventDefault();
    notifyExamSecurityWarning('检测到最小化尝试，系统已阻止并恢复考试窗口。');
    refocusSecureWindow(win);
  });

  win.on('blur', () => {
    if (!secureExamMode) return;
    notifyExamSecurityWarning('检测到切出考试窗口的尝试，系统已重新拉回考试界面。', true);
    refocusSecureWindow(win);
  });

  // DevTools shortcut (F12 or Ctrl+Shift+I), development only
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (event, input) => {
      if ((input.key === 'F12' && input.type === 'keyDown')
        || (input.key === 'I' && input.control && input.shift && input.type === 'keyDown')) {
        win.webContents.toggleDevTools();
      }
    });
  }

  win.webContents.on('before-input-event', (event, input) => {
    if (!secureExamMode || input.type !== 'keyDown') return;
    if (!shouldBlockExamShortcut(input)) return;
    event.preventDefault();
    notifyExamSecurityWarning(`检测到受限快捷键 ${input.key || ''}，系统已阻止。`);
  });

  win.webContents.on('devtools-opened', () => {
    if (!secureExamMode) return;
    win.webContents.closeDevTools();
    notifyExamSecurityWarning('检测到调试工具打开尝试，系统已阻止。');
    refocusSecureWindow(win);
  });

  // CRITICAL: Set headers to enable SharedArrayBuffer (COOP/COEP)
  // This allows the "Advanced Input Mode" to work in the packaged app
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      }
    });
  });

  // In development, load the Vite dev server
  // In production (executable), load the built index.html
  if (!app.isPackaged) {
    win.loadURL('http://localhost:5173');
    win.webContents.openDevTools();
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

// Handle exit event from renderer
ipcMain.on('app-exit', () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win && !win.isDestroyed()) {
    win.setClosable(true);
    clearExamWindowPolicy(win);
  }
  app.quit();
});

app.on('before-quit', () => {
  if (!updateQuitInProgress) return;
  console.log('[autoUpdater] App before-quit received after quit-and-install request.');
});

app.on('will-quit', () => {
  if (!updateQuitInProgress) return;
  console.log('[autoUpdater] App will-quit received after quit-and-install request.');
});

app.whenReady().then(() => {
  if (handleSquirrelStartupEvent()) {
    app.exit(0);
    return;
  }

  // ── Auto-updater event forwarding ──
  autoUpdater.on('checking-for-update', () => {
    sendToRenderer('checking-for-update');
  });

  autoUpdater.on('update-available', (info) => {
    sendToRenderer('update-available', {
      version: info.version,
      releaseDate: info.releaseDate,
      releaseName: info.releaseName,
      releaseNotes: info.releaseNotes
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    sendToRenderer('update-not-available', { version: info.version });
  });

  autoUpdater.on('download-progress', (progress) => {
    sendToRenderer('download-progress', { percent: Math.floor(progress.percent) });
  });

  autoUpdater.on('update-downloaded', (info) => {
    downloadedUpdateInfo = info;
    downloadedUpdateReadyForInstall = false;
    downloadedUpdateFiles = null;
    console.log('[autoUpdater] update-downloaded event received:', {
      version: info.version,
      downloadedFile: info.downloadedFile
    });
    sendToRenderer('update-downloaded', { version: info.version });
  });

  autoUpdater.on('error', (error) => {
    sendToRenderer('update-error', { message: getUpdateErrorMessage(error, '未知错误') });
  });

  // ── Update IPC handlers ──
  ipcMain.on('check-for-update', () => {
    if (!app.isPackaged) {
      // Dev mode: electron-updater skips without emitting events
      sendToRenderer('update-not-available', { version: app.getVersion() });
      return;
    }
    autoUpdater.checkForUpdates().catch((err) => {
      console.error('Update check failed:', err);
      sendToRenderer('update-error', { message: getUpdateErrorMessage(err) });
    });
  });

  ipcMain.on('download-update', () => {
    console.log('[autoUpdater] download-update IPC received.');
    downloadedUpdateReadyForInstall = false;
    downloadedUpdateFiles = null;
    autoUpdater.downloadUpdate().then((files) => {
      downloadedUpdateReadyForInstall = true;
      downloadedUpdateFiles = files;
      console.log('[autoUpdater] downloadUpdate promise resolved; update is ready for install:', files);
    }).catch((err) => {
      console.error('Update download failed:', err);
      sendToRenderer('update-error', { message: getUpdateErrorMessage(err, '下载更新失败') });
    });
  });

  ipcMain.handle('quit-and-install', (event) => {
    return quitAndInstallUpdate(event.sender.getURL());
  });

  ipcMain.on('quit-and-install', (event) => {
    quitAndInstallUpdate(event.sender.getURL());
  });

  ipcMain.on('skip-update', () => {
    console.log('User skipped update');
  });

  ipcMain.handle('get-app-version', () => {
    return app.getVersion();
  });

  protocol.registerBufferProtocol('appimg', async (request, respond) => {
    try {
      // Electron hands over "appimg://<name>/". With that slash macOS and Linux would look for a folder.
      const fileName = path.basename(decodeURIComponent(new URL(request.url).hostname));
      const filePath = path.join(imageCacheDir, fileName);
      const buffer = await fsp.readFile(filePath);
      respond({
        data: buffer,
        mimeType: getMimeType(fileName),
        headers: {
          'Cross-Origin-Resource-Policy': 'cross-origin'
        }
      });
    } catch (e) {
      respond({ statusCode: 404, data: Buffer.from('Not Found') });
    }
  });

  ipcMain.handle('appimg-cache', async (_event, url) => {
    if (typeof url !== 'string' || !url.startsWith('http')) {
      return url;
    }
    const { filename } = await cacheImage(url);
    return `appimg://${encodeURIComponent(filename)}`;
  });

  ipcMain.handle('export-report-to-desktop', async (_event, payload) => {
    try {
      const filename = sanitizeFileName(payload?.filename);
      const content = typeof payload?.content === 'string' ? payload.content : '';
      const desktopDir = app.getPath('desktop');
      const outputPath = await getUniqueFilePath(desktopDir, path.extname(filename) ? filename : `${filename}.txt`);
      await fsp.writeFile(outputPath, content, 'utf8');
      return { success: true, path: outputPath };
    } catch (error) {
      console.error('Export report to desktop failed:', error);
      return { success: false, error: error.message || '导出失败' };
    }
  });

  ipcMain.handle('exam-draft-save', (_event, sessionId, json) =>
    queueDraftTask(sessionId, (filePath) => writeDraft(filePath, json))
  );

  ipcMain.handle('exam-draft-remove', (_event, sessionId) =>
    queueDraftTask(sessionId, (filePath) => fsp.rm(filePath, { force: true }))
  );

  ipcMain.handle('exam-draft-list', () => listDrafts());

  ipcMain.handle('device-info', () => ({ lanIps: getLanIps(), deviceName: os.hostname() }));

  ipcMain.handle('exam-security-set', async (event, enabled) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) {
      return { success: false };
    }

    if (enabled) {
      applyExamWindowPolicy(win);
    } else {
      clearExamWindowPolicy(win);
    }

    return { success: true };
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
