const crypto = require('crypto');
const fs = require('fs/promises');
const https = require('https');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO = 'commandprompt/Audax-Data-Manager';
const ASSET_NAME = /^audaxdm-[\w.-]+\.AppImage$/;

function parseVersion(text) {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?(?:-release)?$/.exec(text || '');
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] || 0)] : null;
}

function isNewer(candidate, current) {
  for (let i = 0; i < 3; i++) {
    if (candidate[i] !== current[i]) return candidate[i] > current[i];
  }
  return false;
}

function currentAppImage(appDir) {
  const { APPIMAGE, APPDIR } = process.env;
  if (!APPIMAGE || !APPDIR || !path.resolve(appDir).startsWith(path.resolve(APPDIR))) return null;
  return APPIMAGE;
}

function partFilePath(appImage) {
  return path.join(path.dirname(appImage), `.${path.basename(appImage)}.part`);
}

function get(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': 'audaxdm-app', Accept: 'application/vnd.github+json' };
    const req = https.get(url, { headers }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        get(new URL(res.headers.location, url).toString(), redirects - 1).then(resolve, reject);
      } else if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} from ${new URL(url).host}`));
      } else {
        resolve(res);
      }
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('Connection timed out')));
  });
}

async function checkForUpdate(currentVersion, appImage) {
  const current = parseVersion(currentVersion);
  if (!current) return null;

  await fs.rm(partFilePath(appImage), { force: true });

  const res = await get(`https://api.github.com/repos/${REPO}/releases/latest`);
  let body = '';
  res.setEncoding('utf8');
  for await (const chunk of res) body += chunk;
  const release = JSON.parse(body);

  const latest = parseVersion(release.tag_name);
  if (!latest || !isNewer(latest, current)) return null;

  const asset = release.assets?.find((a) => ASSET_NAME.test(a.name));
  if (!asset || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) return null;

  return {
    version: release.tag_name.replace(/-release$/, ''),
    releaseUrl: release.html_url,
    url: asset.browser_download_url,
    size: asset.size,
    sha256: asset.digest.slice('sha256:'.length),
  };
}

async function downloadUpdate(update, appImage, onProgress) {
  const partFile = partFilePath(appImage);
  try {
    const file = await fs.open(partFile, 'w');
    try {
      const res = await get(update.url);
      const hash = crypto.createHash('sha256');
      let received = 0;
      let lastProgress = -1;
      for await (const chunk of res) {
        hash.update(chunk);
        await file.writeFile(chunk);
        received += chunk.length;
        const progress = Math.floor((received * 100) / update.size);
        if (progress !== lastProgress) {
          lastProgress = progress;
          onProgress(progress);
        }
      }

      if (received !== update.size || hash.digest('hex') !== update.sha256) {
        throw new Error('The downloaded file is damaged.');
      }
      await file.chmod(0o755);
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(partFile, appImage);
  } catch (err) {
    await fs.rm(partFile, { force: true }).catch(() => {});
    if (['EACCES', 'EPERM', 'EROFS'].includes(err.code)) {
      throw new Error(`No permission to replace the file in ${path.dirname(appImage)}.`);
    }
    throw err;
  }
}

function relaunch(appImage, backendPid, args) {
  const script = `
    app_image="$1"
    backend_pid="$2"
    app_dir="$3"
    shift 3

    SECONDS=0
    while kill -0 "$backend_pid" 2>/dev/null ||
          [ -e "$app_dir/AppRun" ]; do
      ((SECONDS >= 30)) && exit 1
      sleep 0.2
    done

    exec "$app_image" "$@"
    `;
  spawn(
    '/bin/bash',
    ['-c', script, 'audaxdm-relaunch', appImage, String(backendPid), process.env.APPDIR, ...args],
    { detached: true, stdio: 'ignore', cwd: os.homedir() }
  ).unref();
}

module.exports = { parseVersion, isNewer, currentAppImage, checkForUpdate, downloadUpdate, relaunch };
