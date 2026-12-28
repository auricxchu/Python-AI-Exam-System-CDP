// Tries a Windows build the way a classroom PC gets it: the released version updates itself to this build,
// then the new version has to start and do everything that depends on the operating system.
// It never starts an exam, so nothing is written to the cloud. GitHub runs it for every release branch.
//
//   node --experimental-websocket scripts/check-windows-app.mjs <installer of the released version>
//   node scripts/check-windows-app.mjs --attach    only checks an app that runs with --remote-debugging-port=9222
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const { name, version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const DEBUG_PORT = 9222;
const FEED = 'http://127.0.0.1:9300';
const screenshots = path.join(root, 'release', 'screenshots');
fs.mkdirSync(screenshots, { recursive: true });

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? '  ok   ' : '  FAIL '} ${label}${ok ? '' : `  ${JSON.stringify(detail)?.slice(0, 600)}`}`);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, seconds, probe) => {
  const end = Date.now() + seconds * 1000;
  let problem = '';
  while (Date.now() < end) {
    try {
      const result = await probe();
      if (result) return result;
    } catch (error) {
      problem = ` (${error.message})`;
    }
    await sleep(250);
  }
  throw new Error(`Waited ${seconds} s for ${what}${problem}`);
};

// ── The page of the running app ──

let page;
const connect = async () => {
  const target = await until('the window', 60, async () =>
    (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json()).find(({ type }) => type === 'page'));
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('The window refused the connection'));
  });
  const waiting = new Map();
  const errors = [];
  socket.onmessage = ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (id) {
      const { resolve, reject } = waiting.get(id);
      waiting.delete(id);
      if (error) reject(new Error(error.message));
      else resolve(result);
    } else if (method === 'Runtime.exceptionThrown') {
      errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      errors.push(params.args.map((arg) => arg.value ?? arg.description).join(' '));
    }
  };
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = crypto.randomInt(1, 2 ** 31);
    waiting.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  page = {
    errors,
    /** Runs a function of this file inside the page. */
    run: async (fn, ...args) => {
      const expression = `(${fn})(...${JSON.stringify(args)})`;
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
    screenshot: async (file) => {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(screenshots, `${file}.png`), Buffer.from(data, 'base64'));
    }
  };
};

/* Everything from here to "end of page code" runs inside the app. */
const pageText = () => document.body.innerText;
const findButton = (text) => [...document.querySelectorAll('button')].some((button) => button.textContent.includes(text));
const clickButton = (text) => [...document.querySelectorAll('button')].find((button) => button.textContent.includes(text)).click();
const examTitle = () => document.querySelector('[data-testid=exam-title]')?.textContent;
const sharedMemory = () => globalThis.crossOriginIsolated && typeof SharedArrayBuffer === 'function';
const invoke = (channel, ...args) => globalThis.electronRequire('electron').ipcRenderer.invoke(channel, ...args);
const leaveApp = () => globalThis.electronRequire('electron').ipcRenderer.send('app-exit');

const askForUpdate = () => new Promise((resolve) => {
  const { ipcRenderer } = globalThis.electronRequire('electron');
  for (const channel of ['update-not-available', 'update-available', 'update-error']) {
    ipcRenderer.once(channel, (_event, info) => resolve({ channel, ...info }));
  }
  ipcRenderer.send('check-for-update');
});

// As fast as a student types. Virus scanners like to hold a file that was just written.
const saveDrafts = async (sessionId) => {
  const { ipcRenderer } = globalThis.electronRequire('electron');
  const listMine = async () => (await ipcRenderer.invoke('exam-draft-list')).map((text) => JSON.parse(text)).filter((draft) => draft.sessionId === sessionId);
  const saves = Array.from({ length: 50 }, (_, index) => JSON.stringify({ sessionId, save: index + 1, answer: 'print("你好")' }));
  await Promise.all(saves.map((draft) => ipcRenderer.invoke('exam-draft-save', sessionId, draft)));
  const saved = await listMine();
  await ipcRenderer.invoke('exam-draft-remove', sessionId);
  return { saved, left: (await listMine()).length };
};

const showPicture = async (url) => {
  const picture = new Image();
  picture.src = await globalThis.electronRequire('electron').ipcRenderer.invoke('appimg-cache', url);
  await picture.decode();
  return { from: new URL(picture.src).protocol, width: picture.naturalWidth };
};

const openEditor = () => new Promise((resolve) => {
  const vs = new URL('monaco/vs', window.location.href).href;
  const script = document.createElement('script');
  script.src = `${vs}/loader.js`;
  script.onerror = () => resolve('The loader is missing');
  script.onload = () => {
    window.require.config({ paths: { vs } });
    window.require(['vs/editor/editor.main'], () => {
      const box = document.body.appendChild(document.createElement('div'));
      const editor = window.monaco.editor.create(box, { value: 'print(1)', language: 'python' });
      const value = editor.getValue();
      editor.dispose();
      box.remove();
      resolve(value);
    }, (error) => resolve(String(error)));
  };
  document.head.append(script);
});

const runPython = (source) => new Promise((resolve) => {
  const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'application/javascript' })));
  const state = new Int32Array(new SharedArrayBuffer(4));
  const input = new Uint8Array(new SharedArrayBuffer(64));
  let output = '';
  worker.onerror = (event) => resolve(`Worker error: ${event.message}`);
  worker.onmessage = ({ data }) => {
    if (data.type === 'ready') {
      worker.postMessage({ type: 'run', id: 1, code: 'print("OK", input("name:").upper())', interrupt: new Uint8Array(new SharedArrayBuffer(1)), state, input });
    } else if (data.type === 'input') {
      const line = new TextEncoder().encode('abc\n');
      input.set(line);
      Atomics.store(state, 0, line.length);
      Atomics.notify(state, 0);
    } else if (data.type === 'output') {
      output += data.text;
    } else {
      worker.terminate();
      resolve(data.type === 'done' ? output : data.message);
    }
  };
  worker.postMessage({ type: 'init', indexURL: new URL('pyodide/', window.location.href).href });
});
/* end of page code */

const checkApp = async () => {
  // The button only appears when the opening animation is over.
  await until('the start page', 60, () => page.run(findButton, '检查更新'));
  check(`the start page shows v${version}`, (await page.run(pageText)).includes(`v${version}`), await page.run(pageText));
  check('shared memory is available', await page.run(sharedMemory));
  await sleep(1500);
  await page.screenshot('start-page');
  await page.run(clickButton, '我是学生');
  check('the exam is read from the cloud', await until('the exam title', 30, () => page.run(examTitle)).catch(() => false), await page.run(pageText));

  const device = await page.run(invoke, 'device-info');
  check('computer name and LAN address', device.deviceName === os.hostname() && device.lanIps.some((ip) => /^\d+(\.\d+){3}$/.test(ip)), device);

  const { saved, left } = await page.run(saveDrafts, crypto.randomUUID());
  check('of 50 quick saves the last one is on disk', saved.length === 1 && saved[0].save === 50 && saved[0].answer.includes('你好'), saved);
  check('a removed draft is gone', left === 0, left);

  const picture = await page.run(showPicture, `${FEED}/picture.png`);
  check('a picture comes from the copy on this PC', picture.from === 'appimg:' && picture.width > 0, picture);

  const report = '姓名：检查\r\n得分：100';
  const exported = await page.run(invoke, 'export-report-to-desktop', { filename: '00000000000_检查_成绩单.txt', content: report });
  check('a report is stored on the desktop', exported.success && fs.readFileSync(exported.path, 'utf8') === report, exported);
  if (exported.success) fs.rmSync(exported.path);

  const editor = await page.run(openEditor);
  check('the code editor opens', editor === 'print(1)', editor);
  const output = await page.run(runPython, fs.readFileSync(path.join(root, 'services/pythonWorker.js'), 'utf8'));
  check('a Python program with input() runs', output === 'name:abc\nOK ABC\n', output);

  for (const locked of [true, false]) {
    const answer = await page.run(invoke, 'exam-security-set', locked);
    await sleep(500);
    check(`the exam window can be ${locked ? 'locked' : 'released'}`, answer.success && await page.run(findButton, '检查更新'), answer);
  }
  const update = await page.run(askForUpdate);
  check('the search for updates works', update.channel === 'update-not-available', update);
  check('no errors on the page', page.errors.length === 0, page.errors);
};

// ── Installation on Windows ──

const folder = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', name);
const findProgram = () => {
  const file = fs.readdirSync(folder).find((entry) => entry.endsWith('.exe') && !entry.startsWith('Uninstall'));
  return file && path.join(folder, file);
};
const start = () => spawn(findProgram(), [`--remote-debugging-port=${DEBUG_PORT}`], { detached: true, stdio: 'ignore' }).unref();
const powershell = (command) => execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim();
const processes = `Get-Process | Where-Object { $_.Path -like '*\\Programs\\${name}\\*' }`;
const isRunning = () => powershell(`@(${processes}).Count`) !== '0';

const installedVersion = () => {
  const file = fs.readFileSync(path.join(folder, 'resources', 'app.asar'));
  const { files } = JSON.parse(file.toString('utf8', 16, 16 + file.readUInt32LE(12)));
  const begin = 8 + file.readUInt32LE(4) + Number(files['package.json'].offset);
  return JSON.parse(file.toString('utf8', begin, begin + files['package.json'].size)).version;
};

const updateReleasedVersion = async (installer) => {
  execFileSync(path.resolve(installer), ['/S']);
  await until('the released version', 60, findProgram);
  const released = installedVersion();
  console.log(`Version ${released} is installed. It asks this script for updates instead of GitHub.`);
  fs.writeFileSync(path.join(folder, 'resources', 'app-update.yml'), `provider: generic\nurl: ${FEED}\nupdaterCacheDirName: ${name}-updater\n`);

  start();
  await connect();
  await until('the update dialog', 60, () => page.run(findButton, '立即更新'));
  await page.screenshot('update-dialog');
  await page.run(clickButton, '立即更新');
  await until('the download', 120, () => page.run(findButton, '立即重启'));
  await page.run(clickButton, '立即重启');
  await until('the released version to close', 30, () => !isRunning());
  check('after the installation the app starts by itself', await until('the restart', 120, isRunning).catch(() => false));
  check(`${released} has updated itself to ${version}`, installedVersion() === version, installedVersion());
  await sleep(5000);
  check('the new version keeps running', isRunning());
  powershell(`${processes} | Stop-Process -Force`);
  await until('the app to stop', 20, () => !isRunning());
};

const feed = http.createServer((request, response) => {
  const { pathname } = new URL(request.url, FEED);
  const file = pathname === '/picture.png' ? 'external-sources/app_icon.png' : path.join('release', path.basename(pathname));
  if (!fs.existsSync(path.join(root, file))) return response.writeHead(404).end();
  response.writeHead(200, { 'content-length': fs.statSync(path.join(root, file)).size });
  fs.createReadStream(path.join(root, file)).pipe(response);
}).listen(9300, '127.0.0.1');

try {
  const attach = process.argv[2] === '--attach';
  if (!attach) {
    await updateReleasedVersion(process.argv[2]);
    start();
  }
  await connect();
  await checkApp();
  if (!attach) {
    await page.run(leaveApp);
    check('the exit button closes the app', await until('the app to close', 20, () => !isRunning()).catch(() => false));
  }
} catch (error) {
  check('the check runs to its end', false, error.message);
  console.log('Text on the page:', await page?.run(pageText).catch(() => 'no answer'), '\nErrors:', page?.errors);
  await page?.screenshot('failure').catch(() => {});
}
feed.close();
console.log(failures ? `${failures} checks failed` : 'Everything works');
process.exit(failures ? 1 : 0);
