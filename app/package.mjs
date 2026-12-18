import { packager } from '@electron/packager';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const { productName, version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const release = process.argv[2] === '--release';
const localSigningIdentity = release ? '' : spawnSync('/usr/bin/git', ['config', '--local', '--get', 'macrift.codesignIdentity'],
  { cwd: root, encoding: 'utf8' }).stdout?.trim();
const signingIdentity = release ? '-' : (process.env.MACRIFT_CODESIGN_IDENTITY?.trim() || localSigningIdentity || '-');
const nativeBuild = join(root, release ? 'build/macrift-release/native' : 'build/native');
const staging = join(root, release ? 'build/macrift-release/bundle' : 'build/macrift-bundle');
const native = join(staging, 'native');
const iconset = join(staging, productName + '.iconset');
await mkdir(native, { recursive: true });
await mkdir(iconset, { recursive: true });

execFileSync('/bin/sh', [join(root, 'scripts/prepare-macrift-windows.sh')], { cwd: root, stdio: 'inherit' });
await copyFile(join(nativeBuild, 'daemon', 'metalvrd'), join(native, 'metalvrd'));
const homeAssets = join(native, 'home');
await mkdir(homeAssets, { recursive: true });
for (const name of ['rift-home-icon.png', 'rift-home-font.ttf', 'rift-home-feature.jpg', 'rift-home-home.png',
  'rift-home-monitor.png', 'rift-home-tune.png', 'rift-home-sensors.png', 'rift-home-language.png', 'touch-left.mesh', 'touch-left.png',
  'touch-right.mesh', 'touch-right.png']) {
  await copyFile(join(root, 'app/generated', name), join(homeAssets, name));
}
await copyFile(join(root, 'app/generated/licenses/WebXR Input Profiles assets.txt'), join(homeAssets, 'LICENSE.Touch Models'));
for (const name of ['libmetalvr_openxr.dylib', 'metalvr_openxr.json']) {
  await copyFile(join(nativeBuild, 'runtime', name), join(native, name));
}
await copyFile(join(root, 'LICENSE'), join(native, 'LICENSE.MetalVR'));
await copyFile(join(root, 'external/OpenHMD-rift/LICENSE'), join(native, 'LICENSE.OpenHMD'));

const glyph = await readFile(join(root, 'node_modules/@material-symbols/svg-400/rounded/head_mounted_device.svg'), 'utf8');
const path = glyph.slice(glyph.indexOf('<path'), glyph.indexOf('</svg>'));
for (const width of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const size = width * scale;
    const source = join(staging, 'app-icon.svg');
    await writeFile(source,
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 1024 1024">' +
      '<rect x="101" y="101" width="822" height="822" rx="188" fill="#000"/>' +
      '<rect x="104" y="104" width="816" height="816" rx="185" fill="none" stroke="#424242" stroke-width="6"/>' +
      '<g fill="#cbb6ff" transform="translate(224 806) scale(0.6)">' + path + '</g></svg>');
    const target = join(iconset, 'icon_' + width + 'x' + width + (scale === 2 ? '@2x' : '') + '.png');
    execFileSync('/usr/bin/sips', ['-s', 'format', 'png', source, '--out', target]);
  }
}
const icon = join(staging, productName + '.icns');
execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', icon]);

const included = /^\/(?:app(?:\/(?:main|ui|generated)(?:\/|$)|$)|node_modules(?:\/|$)|package\.json$|LICENSE$)/;
const results = await packager({
  dir: root, out: release ? join(staging, 'packaged') : join(root, 'dist'),
  name: productName, platform: 'darwin', arch: 'arm64',
  asar: true, overwrite: true, appBundleId: 'com.cocoanix.macrift', appCategoryType: 'public.app-category.utilities',
  icon, osxSign: false, extendInfo: {
    LSMinimumSystemVersion: '15.0',
    NSScreenCaptureUsageDescription: 'Show your Mac display in the headset when you open Desktop in MacRiftVR.',
  },
  ignore: path => path !== '' && (!included.test(path) || path.startsWith('/app/generated/chrome-extension') ||
    /^\/app\/generated\/touch-(left|right)\.(mesh|png)$/.test(path)),
  extraResource: [native, join(root, 'build/macrift-pc'), join(root, 'app/generated/chrome-extension')],
});
for (const result of results) {
  const bundle = join(result, productName + '.app');
  const helper = join(bundle, 'Contents', 'Resources', 'native', 'metalvrd');
  const sign = ['--force', '--sign', signingIdentity, '--timestamp=none'];
  if (signingIdentity !== '-') {
    execFileSync('/usr/bin/codesign', [...sign, '--identifier', 'com.cocoanix.macrift.headset-service', helper],
      { stdio: 'inherit' });
  } else {
    console.log('Ad-hoc build. macOS may require new Screen Recording and Accessibility grants after a rebuild.');
  }
  execFileSync('/usr/bin/codesign', [...sign, '--deep', '--preserve-metadata=entitlements,flags', bundle], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
  console.log(bundle);
  if (release) await archiveRelease(bundle);
}

async function archiveRelease(bundle) {
  const releaseDir = join(root, 'dist', 'release');
  const archiveName = productName + '-' + version + '-macos-arm64.zip';
  await mkdir(releaseDir, { recursive: true });
  const temporary = await mkdtemp(join(releaseDir, '.package-'));
  try {
    // Keep the .app directory and the framework symlinks inside the ZIP.
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', bundle, join(temporary, archiveName)], { stdio: 'inherit' });
    const checksum = execFileSync('/usr/bin/shasum', ['-a', '256', archiveName], { cwd: temporary, encoding: 'utf8' });
    await writeFile(join(temporary, archiveName + '.sha256'), checksum);
    await rename(join(temporary, archiveName), join(releaseDir, archiveName));
    await rename(join(temporary, archiveName + '.sha256'), join(releaseDir, archiveName + '.sha256'));
    console.log(join(releaseDir, archiveName));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
