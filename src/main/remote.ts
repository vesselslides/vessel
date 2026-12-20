// Electron glue for the remote control: settings, network addresses, and
// passing commands and state between the server and the operator window.
import { ipcMain, type BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import { hostname, networkInterfaces } from 'node:os';
import type { ExportJob } from '../shared/exports';
import { rankAddresses, type FirewallState, type PresenterState, type RemoteLink, type RemoteRole, type RemoteState, type RemoteStatus } from '../shared/remote';
import { closePicturesPage, pictureCount, slidePictures } from './exports';
import { allowThroughFirewall, checkFirewall } from './firewall';
import { describe, log } from './log';
import { PRESENTER_ASSETS } from './presenterPage';
import { REMOTE_ASSETS } from './remotePage';
import { newPin, RemoteServer } from './remoteServer';
import { getSettings, updateSettings } from './settings';

const DEFAULT_PORT = 4040;

let server: RemoteServer | null = null;
let lastError: string | undefined;
let operator: () => BrowserWindow | null = () => null;
let loadPrint: (w: BrowserWindow) => void = () => undefined;

// ---- The presenter view: its state, and pictures of its slides

let presenter: PresenterState | null = null;
/** The slides to draw for the presenter view, and the key their pictures are kept under. */
let pictureJob: { key: string; job: ExportJob } | null = null;
/** Pictures by key, newest last; a few are kept so going back to a song needn't draw it again. */
const pictures = new Map<string, Buffer[]>();
let drawing: string | null = null;

function pushPresenter(): void {
  if (!server || !presenter) return;
  const drawn = pictureJob && pictures.get(pictureJob.key);
  let shown: PresenterState['pictures'];
  if (drawn) {
    // Still drawing: say which are there, so phones show those and wait for the rest.
    const ready = drawing === pictureJob!.key ? [...drawn.keys()].filter((i) => drawn[i]) : null;
    shown = { key: pictureJob!.key, count: drawn.length, ...(ready ? { ready } : {}) };
  }
  server.setPresenterState({ ...presenter, ...(shown ? { pictures: shown } : {}) });
}

/** Remotes waiting for a picture still being drawn. */
const waiting = new Set<() => void>();

/** A picture that's being drawn, once it's there (null if drawing stops first, or after a minute). */
function pictureLater(key: string, index: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const check = (): void => {
      const jpeg = pictures.get(key)?.[index];
      if (!jpeg && drawing === key) return;
      done(jpeg ?? null);
    };
    const done = (jpeg: Buffer | null): void => {
      waiting.delete(check);
      clearTimeout(timer);
      resolve(jpeg);
    };
    const timer = setTimeout(() => done(null), 60_000);
    waiting.add(check);
  });
}

/** Which picture the live slide is (slideshows have one per click), to draw it first. */
function livePicture(): number {
  const p = presenter?.presentation;
  if (!p || p.liveIndex === null) return 0;
  return p.frames ? (p.frames[p.liveIndex] ?? 0) + (p.build ?? 0) : p.liveIndex;
}

/** Draw the current slides' pictures, if a presenter is watching and they aren't drawn yet. */
async function drawPictures(): Promise<void> {
  const want = pictureJob;
  if (!want || !server?.presenterCount || pictures.has(want.key) || drawing) return;
  drawing = want.key;
  const drawn: Buffer[] = new Array(pictureCount(want.job));
  pictures.set(want.key, drawn);
  let sent = 0;
  try {
    await slidePictures(want.job, loadPrint, {
      first: livePicture(),
      onPicture: (i, jpeg) => {
        drawn[i] = jpeg;
        for (const check of [...waiting]) check();
        // The first picture straight away, then a few at a time, not a message per picture.
        const now = Date.now();
        if (pictureJob?.key === want.key && now - sent > 400) {
          sent = now;
          pushPresenter();
        }
      }
    });
    while (pictures.size > 4) pictures.delete(pictures.keys().next().value!);
  } catch (err) {
    pictures.delete(want.key);
    log.warn(`Drawing the presenter's slides failed: ${describe(err)}`);
  } finally {
    drawing = null;
    for (const check of [...waiting]) check();
  }
  pushPresenter();
  // The slides may have changed while drawing.
  if (pictureJob && pictureJob.key !== want.key) void drawPictures();
}

/** Addresses a phone on the same network can open, the likeliest first. */
function links(port: number): RemoteLink[] {
  const out = rankAddresses(networkInterfaces()).map(({ address, network }) => ({ url: `http://${address}:${port}`, network }));
  const host = hostname();
  if (host.endsWith('.local')) out.push({ url: `http://${host}:${port}`, network: 'Bonjour name' });
  return out;
}

/** Windows only: whether Windows Firewall lets phones in, checked when the remote starts. */
let firewall: FirewallState | undefined;

async function refreshFirewall(): Promise<void> {
  const port = server?.port;
  if (process.platform !== 'win32' || !port) return;
  firewall = 'checking';
  void pushStatus();
  firewall = await checkFirewall(port);
  void pushStatus();
}

async function status(): Promise<RemoteStatus> {
  const s = await getSettings();
  const port = server?.port ?? null;
  const found = port ? links(port) : [];
  return {
    enabled: !!server,
    pin: s.remotePin ?? '',
    presenterPin: s.remotePresenterPin ?? '',
    port,
    urls: found.map((l) => l.url),
    links: found,
    ...(process.platform === 'win32' && server ? { firewall: firewall ?? 'checking' } : {}),
    clients: server?.clientCount ?? 0,
    presenters: server?.presenterCount ?? 0,
    error: lastError
  };
}

async function pushStatus(): Promise<void> {
  operator()?.webContents.send('remote:status', await status());
}

async function start(): Promise<void> {
  if (server) return;
  const s = await getSettings();
  const pin = s.remotePin || newPin();
  let presenterPin = s.remotePresenterPin || newPin();
  while (presenterPin === pin) presenterPin = newPin();
  if (pin !== s.remotePin || presenterPin !== s.remotePresenterPin) await updateSettings({ remotePin: pin, remotePresenterPin: presenterPin });
  const next = new RemoteServer({
    assets: REMOTE_ASSETS,
    presenterAssets: PRESENTER_ASSETS,
    // Read each time, so a new presenter PIN works without restarting.
    pin: () => pin,
    presenterPin: () => presenterPinNow,
    onCommand: (command, role: RemoteRole) => operator()?.webContents.send('remote:command', command, role),
    onClientsChanged: () => {
      void pushStatus();
      void drawPictures();
    },
    picture: (key, index) => pictures.get(key)?.[index] ?? (drawing === key && index < (pictures.get(key)?.length ?? 0) ? pictureLater(key, index) : null)
  });
  presenterPinNow = presenterPin;
  try {
    await next.start(s.remotePort ?? DEFAULT_PORT);
    server = next;
    lastError = undefined;
    void refreshFirewall();
    // Phones want the current picture straight away.
    operator()?.webContents.send('remote:request-state');
  } catch (err) {
    lastError = (err as Error).message;
  }
}

let presenterPinNow = '';

async function stop(): Promise<void> {
  const current = server;
  server = null;
  closePicturesPage();
  await current?.stop();
}

export function setupRemote(getOperator: () => BrowserWindow | null, loadPrintPage: (w: BrowserWindow) => void): void {
  operator = getOperator;
  loadPrint = loadPrintPage;

  ipcMain.handle('remote:status', () => status());
  ipcMain.handle('remote:set-enabled', async (_e, enabled: boolean) => {
    if (enabled) await start();
    else await stop();
    await updateSettings({ remoteEnabled: enabled && !!server });
    return status();
  });
  ipcMain.handle('remote:new-pin', async () => {
    const pin = newPin();
    await updateSettings({ remotePin: pin });
    // Restart so the server checks the new PIN and every phone has to sign in again.
    if (server) {
      await stop();
      await start();
    }
    return status();
  });
  ipcMain.handle('remote:new-presenter-pin', async () => {
    const s = await getSettings();
    let pin = newPin();
    while (pin === s.remotePin) pin = newPin();
    await updateSettings({ remotePresenterPin: pin });
    presenterPinNow = pin;
    // Only the presenters have to sign in again.
    server?.signOutRole('presenter');
    return status();
  });
  ipcMain.handle('remote:allow-firewall', async () => {
    const s = await getSettings();
    const from = s.remotePort ?? DEFAULT_PORT;
    // The server tries ten ports from the chosen one, so allow them all.
    await allowThroughFirewall([from, from + 9]);
    await refreshFirewall();
    return status();
  });
  ipcMain.on('remote:state',(_e, state: RemoteState) => server?.setState(state));
  ipcMain.on('remote:presenter-state', (_e, state: PresenterState) => {
    presenter = state;
    pushPresenter();
  });
  ipcMain.on('remote:presenter-slides', (_e, job: ExportJob | null) => {
    pictureJob = job ? { key: createHash('sha1').update(JSON.stringify(job)).digest('hex').slice(0, 20), job } : null;
    pushPresenter();
    void drawPictures();
  });

  void getSettings().then((s) => (s.remoteEnabled ? start().then(pushStatus) : undefined));
}

export async function shutdownRemote(): Promise<void> {
  await stop();
}
