import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectPython } from '../plugins/mtg-card-viewer/core/vault_client.mjs';
import { validateMarketplaceDir } from './validate.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MARKET_NAME = 'magetechstudio-mtg-plugins';
const PLUGIN_NAME = 'mtg-card-viewer';
const DEFAULT_VALIDATOR = '/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/resources/plugins/workbuddy-builtin/skills/plugin-creator/scripts/validate_plugin.py';

function parseArgs(argv) {
  const opts = {
    workbuddyDir: process.env.WORKBUDDY_CONFIG_DIR || join(homedir(), '.workbuddy'),
    source: join(ROOT, 'dist', 'marketplace'),
    validator: DEFAULT_VALIDATOR,
    force: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--workbuddy-dir') opts.workbuddyDir = argv[++i];
    else if (arg === '--source') opts.source = argv[++i];
    else if (arg === '--validator') opts.validator = argv[++i];
    else if (arg === '--force') opts.force = true;
    else throw new Error('不支持的参数：' + arg);
  }
  return opts;
}

function readJson(path, fallback = {}) {
  if (!existsSync(path)) return fallback;
  if (lstatSync(path).isSymbolicLink()) throw new Error(`禁止写入符号链接：${path}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeAtomic(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.tmp-${process.pid}-${randomUUID()}.json`);
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
}

function checkZipConflict(workbuddyDir, force) {
  if (force) return;
  const known = readJson(join(workbuddyDir, 'plugins/known_marketplaces.json'), {});
  const existing = known[MARKET_NAME];
  if (existing && (existing.type === 'zip' || existing.source?.source === 'zip')) {
    throw new Error(`市场 ${MARKET_NAME} 当前通过在线 zip 订阅安装；如需改用本地目录安装，请先移除在线订阅或加 --force`);
  }
  const settings = readJson(join(workbuddyDir, 'settings.json'), {});
  const settingSource = settings.extraKnownMarketplaces?.[MARKET_NAME]?.source?.source;
  if (settingSource === 'zip') {
    throw new Error(`settings.json 中市场 ${MARKET_NAME} 已配置为 zip 订阅；如需覆盖为本地目录，请加 --force`);
  }
}

export async function installLocal(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const workbuddyDir = resolve(opts.workbuddyDir);
  const source = resolve(opts.source);
  if (!existsSync(source) || !lstatSync(source).isDirectory()) {
    throw new Error(`缺少构建产物 ${source}，请先运行 npm run build`);
  }
  const { manifest } = validateMarketplaceDir(source);
  checkZipConflict(workbuddyDir, opts.force);

  const targetMarket = join(workbuddyDir, 'plugins', 'marketplaces', MARKET_NAME);
  const targetPlugin = join(targetMarket, 'plugins', PLUGIN_NAME);
  const settingsPath = join(workbuddyDir, 'settings.json');
  const hadSettings = existsSync(settingsPath);
  const prevSettingsRaw = hadSettings ? readFileSync(settingsPath, 'utf8') : null;
  const backupMarket = existsSync(targetMarket) ? join(dirname(targetMarket), `.backup-${MARKET_NAME}-${randomUUID()}`) : null;
  const stagedMarket = join(dirname(targetMarket), `.staging-${MARKET_NAME}-${randomUUID()}`);
  let backedUpMarket = false;
  let movedMarket = false;

  try {
    mkdirSync(dirname(targetMarket), { recursive: true });
    cpSync(source, stagedMarket, { recursive: true, verbatimSymlinks: true });

    if (opts.validator && existsSync(opts.validator)) {
      const python = await detectPython();
      if (python) {
        execFileSync(python.cmd, [...python.prefixArgs, opts.validator, join(stagedMarket, 'plugins', PLUGIN_NAME)], { stdio: 'inherit' });
      }
    }

    if (backupMarket) {
      renameSync(targetMarket, backupMarket);
      backedUpMarket = true;
    }
    renameSync(stagedMarket, targetMarket);
    movedMarket = true;

    const settings = readJson(settingsPath, {});
    if (!settings.extraKnownMarketplaces || typeof settings.extraKnownMarketplaces !== 'object') {
      settings.extraKnownMarketplaces = {};
    }
    if (!settings.enabledPlugins || typeof settings.enabledPlugins !== 'object') {
      settings.enabledPlugins = {};
    }
    settings.extraKnownMarketplaces[MARKET_NAME] = {
      source: { source: 'directory', path: targetMarket },
    };
    settings.enabledPlugins[`${PLUGIN_NAME}@${MARKET_NAME}`] = true;
    writeAtomic(settingsPath, settings);

    if (backupMarket) rmSync(backupMarket, { recursive: true, force: true });
    console.log(`安装完成：${PLUGIN_NAME}@${MARKET_NAME} v${manifest.version} -> ${targetPlugin}`);
    return { targetMarket, targetPlugin, version: manifest.version };
  } catch (error) {
    rmSync(stagedMarket, { recursive: true, force: true });
    if (movedMarket) rmSync(targetMarket, { recursive: true, force: true });
    if (backedUpMarket && backupMarket && existsSync(backupMarket) && !existsSync(targetMarket)) {
      renameSync(backupMarket, targetMarket);
    }
    if (hadSettings) writeFileSync(settingsPath, prevSettingsRaw, 'utf8');
    else rmSync(settingsPath, { force: true });
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await installLocal();
}
