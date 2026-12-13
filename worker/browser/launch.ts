import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PlaywrightBlocker } from "@ghostery/adblocker-playwright";
import { chromium, type Browser, type BrowserContext } from "playwright";

export const STEALTH_ARGS = [
  "--disable-blink-features=AutomationControlled",
  "--disable-client-side-phishing-detection",
  "--no-first-run",
];

const STEALTH_SCRIPT = `
Object.defineProperty(navigator, "webdriver", { get: () => undefined });
Object.defineProperty(navigator, "languages", { get: () => ["en-US", "en"] });
Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3, 4, 5] });
window.chrome = window.chrome || { runtime: {} };
`;

export type BrowserSession = {
  browser: Browser | undefined;
  context: BrowserContext;
  close: () => Promise<void>;
};

export type OpenBrowserOptions = {
  headless: boolean;
  profileKey?: string;
  viewport?: { width: number; height: number } | null;
  userAgent?: string;
  locale?: string;
  timezone?: string;
  extraArgs?: string[];
  /**
   * Reuse one Chromium process for every run, with an isolated context per run.
   * Login state is preserved via a per-profile `storageState` file. Defaults to
   * false so the original persistent-profile behaviour is unchanged.
   */
  shared?: boolean;
  /** Block images/fonts/media/trackers (headless API runs). */
  blockAssets?: boolean;
  /**
   * Persist cookies/localStorage to disk. Defaults to false (env BROWSER_PERSIST):
   * every run is ephemeral and its profile is wiped when it ends.
   */
  keepSession?: boolean;
};

function profileRoot(): string {
  return process.env.BROWSER_PROFILE_DIR?.trim() || resolve("data", "profiles");
}

function safeKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "default";
}

/** Opt-in persistence. Off unless BROWSER_PERSIST=true. */
export function persistEnabled(): boolean {
  return process.env.BROWSER_PERSIST === "true";
}

/** Deletes one automation/session profile directory. No-op when persistence is on. */
export async function wipeProfile(profileKey?: string): Promise<void> {
  if (!profileKey || persistEnabled()) return;
  await rm(join(profileRoot(), safeKey(profileKey)), { recursive: true, force: true }).catch(() => undefined);
}

/** Deletes every stored profile. Used at worker boot so nothing survives a crash. */
export async function wipeAllProfiles(): Promise<void> {
  if (persistEnabled()) return;
  await rm(profileRoot(), { recursive: true, force: true }).catch(() => undefined);
}

let blockerPromise: Promise<PlaywrightBlocker | null> | undefined;

function loadBlocker(): Promise<PlaywrightBlocker | null> {
  if (blockerPromise) return blockerPromise;
  blockerPromise = (async () => {
    if (process.env.ADBLOCK_DISABLED === "true") return null;
    const path = process.env.ADBLOCK_LIST_PATH?.trim() || resolve("data", "adblock", "list.txt");
    try {
      const text = await readFile(path, "utf8");
      if (!text.trim()) return null;
      return PlaywrightBlocker.parse(text);
    } catch {
      return null;
    }
  })();
  return blockerPromise;
}

async function enableBlocking(context: BrowserContext): Promise<void> {
  const blocker = await loadBlocker().catch(() => null);
  if (!blocker) return;
  const enable = (page: import("playwright").Page) => {
    void blocker.enableBlockingInPage(page).catch(() => undefined);
  };
  for (const page of context.pages()) enable(page);
  context.on("page", enable);
}

/** Blocks images/fonts/media on API runs unless a step later needs them. */
async function enableAssetBlocking(context: BrowserContext): Promise<void> {
  await context.route("**/*", (route) => {
    const type = route.request().resourceType();
    if (type === "image" || type === "font" || type === "media") {
      void route.abort().catch(() => undefined);
      return;
    }
    void route.continue().catch(() => undefined);
  });
}

let sharedBrowserPromise: Promise<Browser> | undefined;

async function getSharedBrowser(headless: boolean, args: string[]): Promise<Browser> {
  if (!sharedBrowserPromise) {
    sharedBrowserPromise = chromium.launch({ headless, args }).catch((error) => {
      sharedBrowserPromise = undefined;
      throw error;
    });
  }
  const browser = await sharedBrowserPromise;
  if (!browser.isConnected()) {
    sharedBrowserPromise = undefined;
    return getSharedBrowser(headless, args);
  }
  return browser;
}

export async function closeSharedBrowser(): Promise<void> {
  const pending = sharedBrowserPromise;
  sharedBrowserPromise = undefined;
  if (!pending) return;
  await pending
    .then((browser) => browser.close())
    .catch(() => undefined);
}

async function readStorageState(path: string): Promise<string | undefined> {
  try {
    const text = await readFile(path, "utf8");
    return text.trim() ? path : undefined;
  } catch {
    return undefined;
  }
}

async function openSharedContext(options: OpenBrowserOptions, args: string[]): Promise<BrowserSession> {
  const browser = await getSharedBrowser(options.headless, args);
  const keepSession = options.keepSession ?? persistEnabled();
  const statePath = options.profileKey && keepSession
    ? join(profileRoot(), safeKey(options.profileKey), "state.json")
    : undefined;
  if (statePath) await mkdir(join(profileRoot(), safeKey(options.profileKey!)), { recursive: true });

  const context = await browser.newContext({
    viewport: options.viewport === undefined ? undefined : options.viewport,
    userAgent: options.userAgent,
    locale: options.locale,
    timezoneId: options.timezone,
    storageState: statePath ? await readStorageState(statePath) : undefined,
  });
  await context.addInitScript({ content: STEALTH_SCRIPT });
  if (options.blockAssets) await enableAssetBlocking(context);
  await enableBlocking(context);

  return {
    browser,
    context,
    close: async () => {
      try {
        if (statePath) {
          const state = await context.storageState();
          await writeFile(statePath, JSON.stringify(state));
        }
      } catch {
        // Persisting login state is best-effort.
      }
      await context.close().catch(() => undefined);
    },
  };
}

export async function openBrowser(options: OpenBrowserOptions): Promise<BrowserSession> {
  const args = [...STEALTH_ARGS, ...(options.extraArgs ?? [])];
  if (options.shared) return openSharedContext(options, args);

  const keepSession = options.keepSession ?? persistEnabled();
  if (options.profileKey && keepSession) {
    const dir = join(profileRoot(), safeKey(options.profileKey));
    await mkdir(dir, { recursive: true });
    const context = await chromium.launchPersistentContext(dir, {
      headless: options.headless,
      viewport: options.viewport === undefined ? undefined : options.viewport,
      userAgent: options.userAgent,
      locale: options.locale,
      timezoneId: options.timezone,
      args,
    });
    await context.addInitScript({ content: STEALTH_SCRIPT });
    if (options.blockAssets) await enableAssetBlocking(context);
    await enableBlocking(context);
    return {
      browser: context.browser() ?? undefined,
      context,
      close: async () => {
        await context.close().catch(() => undefined);
      },
    };
  }

  const browser = await chromium.launch({ headless: options.headless, args });
  const context = await browser.newContext({
    viewport: options.viewport === undefined ? undefined : options.viewport,
    userAgent: options.userAgent,
    locale: options.locale,
    timezoneId: options.timezone,
  });
  await context.addInitScript({ content: STEALTH_SCRIPT });
  if (options.blockAssets) await enableAssetBlocking(context);
  await enableBlocking(context);
  return {
    browser,
    context,
    close: async () => {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
}