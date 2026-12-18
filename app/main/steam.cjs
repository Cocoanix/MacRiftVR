const { access, readFile, readdir } = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join } = require('node:path');
const { homedir } = require('node:os');

const exec = promisify(execFile);
const prefix = join(homedir(), '.metalsharp', 'prefix-steam');

async function steamStatus() {
  const available = await access(join(prefix, 'system.reg')).then(() => true, () => false);
  if (!available) return { available, installed: false, initialized: false };
  const installed = await access(join(prefix, 'drive_c/Program Files (x86)/Steam/steamapps/appmanifest_250820.acf'))
    .then(() => true, () => false);
  const root = join(prefix, 'drive_c/users');
  const users = await readdir(root).catch(() => []);
  const paths = await Promise.all(users.map(user => readFile(join(root, user, 'AppData/Local/openvr/openvrpaths.vrpath'), 'utf8')
    .catch(() => '')));
  return { available, installed, initialized: paths.some(Boolean) };
}

async function steamAction(action, pcDirectory, supportDirectory) {
  const helper = join(pcDirectory, 'bin', 'metalvr');
  const env = { ...process.env, MACRIFT_PC_CONFIG: join(supportDirectory, 'PC VR') };
  if (action === 'setup') {
    const status = await steamStatus();
    if (!status.initialized) throw new Error('Start SteamVR once in MetalSharp’s Windows Steam and quit it before setting up MacRiftVR.');
    if (await exec('/usr/bin/pgrep', ['-f', 'vrserver\\.exe']).then(() => true, () => false)) {
      throw new Error('Quit SteamVR before changing its configuration.');
    }
    const runtime = await exec(helper, ['prefix'], { env, timeout: 60000 });
    const driver = await exec(helper, ['steamvr'], { env, timeout: 60000 });
    return runtime.stdout + driver.stdout + driver.stderr;
  }
  if (action !== 'steamvr' && !/^\d{1,10}$/.test(action)) throw new Error('Enter a numeric Steam app ID.');
  const result = await exec(helper, ['launch', action], { env, timeout: 180000 });
  return result.stdout + result.stderr;
}

module.exports = { steamStatus, steamAction };
