import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, writeFile, readFile } from 'node:fs/promises';
import { buildTouchMeshes } from './build-touch.mjs';

const generated = 'app/generated';
await mkdir(generated, { recursive: true });

const videoIconNames = [
  'head_mounted_device', 'play_arrow', 'pause', 'replay_10', 'forward_10',
  'volume_up', 'volume_off', 'speed', 'my_location', 'visibility_off',
  'logout', 'close', 'zoom_in', 'zoom_out', 'tune',
];
const videoIcons = Object.fromEntries(await Promise.all(videoIconNames.map(async name => {
  const source = await readFile('node_modules/@material-symbols/svg-400/rounded/' + name + '.svg', 'utf8');
  return [name, source.match(/\bd="([^"]+)"/)[1]];
})));
const robotoBoldBase64 = (await readFile('node_modules/@fontsource/roboto/files/roboto-latin-700-normal.woff2')).toString('base64');
await writeFile(generated + '/video-assets.js',
  'export const robotoBoldBase64 = ' + JSON.stringify(robotoBoldBase64) + ';\n' +
  'export const videoIcons = ' + JSON.stringify(videoIcons) + ';\n');

await build({ entryPoints: ['app/web/launcher.js'], outfile: generated + '/chrome-bridge.js', bundle: true,
  minify: true, legalComments: 'eof', target: 'chrome140' });

await copyFile('node_modules/@fontsource/roboto/files/roboto-latin-700-normal.woff2', generated + '/roboto-bold.woff2');
const icons = ['head_mounted_device', 'view_in_ar', 'view_week', 'usb', 'sensors', 'sports_esports', 'cable', 'language',
  'terminal', 'dark_mode', 'light_mode', 'play_arrow', 'stop', 'refresh', 'settings', 'check_circle',
  'open_in_new', 'my_location', 'power_settings_new', 'chevron_right', 'content_copy', 'monitor', 'tune'];
const symbols = await Promise.all(icons.map(async name => {
  const source = await readFile('node_modules/@material-symbols/svg-400/rounded/' + name + '.svg', 'utf8');
  return '<symbol id="' + name + '" viewBox="' + source.match(/viewBox="([^"]+)"/)[1] + '">' +
    source.slice(source.indexOf('<path'), source.indexOf('</svg>')) + '</symbol>';
}));
await writeFile(generated + '/icons.svg', '<svg xmlns="http://www.w3.org/2000/svg">' + symbols.join('') + '</svg>');

const homeIcon = await readFile('node_modules/@material-symbols/svg-400/rounded/head_mounted_device.svg', 'utf8');
const homeIconSource = generated + '/rift-home-icon.svg';
await writeFile(homeIconSource, homeIcon.replace(/<svg\b[^>]*>/,
  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 -960 960 960" fill="#9a72e6">'));
execFileSync('/usr/bin/sips', ['-s', 'format', 'png', homeIconSource, '--out', generated + '/rift-home-icon.png']);
for (const name of ['home', 'monitor', 'tune', 'sensors', 'language']) {
  const source = await readFile('node_modules/@material-symbols/svg-400/rounded/' + name + '.svg', 'utf8');
  const mask = generated + '/rift-home-' + name;
  await writeFile(mask + '.svg', source.replace(/<svg\b[^>]*>/,
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 -960 960 960" fill="#ffffff">'));
  execFileSync('/usr/bin/sips', ['-s', 'format', 'png', mask + '.svg', '--out', mask + '.png']);
}
await copyFile('node_modules/@expo-google-fonts/roboto/700Bold/Roboto_700Bold.ttf', generated + '/rift-home-font.ttf');
await copyFile('app/assets/rift-home-feature.jpg', generated + '/rift-home-feature.jpg');
await buildTouchMeshes(generated);

const licenses = [
  ['IWER.txt', 'node_modules/iwer/LICENSE'],
  ['Roboto headset font.txt', 'node_modules/@expo-google-fonts/roboto/LICENSE_FONT'],
  ['Roboto.txt', 'node_modules/@fontsource/roboto/LICENSE'],
  ['Material Symbols.txt', 'node_modules/@material-symbols/svg-400/LICENSE'],
  ['WebXR Input Profiles assets.txt', 'node_modules/@webxr-input-profiles/assets/LICENSE.md'],
];
await mkdir(generated + '/licenses', { recursive: true });
await Promise.all(licenses.map(([name, path]) => copyFile(path, generated + '/licenses/' + name)));

const extension = generated + '/chrome-extension';
await mkdir(extension, { recursive: true });
await build({
  entryPoints: ['app/extension/page.js', 'app/extension/worker.js'], outdir: extension,
  bundle: true, minify: true, legalComments: 'eof', target: 'chrome148',
});
await Promise.all([
  ...['manifest.json', 'bridge-config.json', 'relay.js', 'popup.html', 'popup.css', 'popup.js'].map(name =>
    copyFile('app/extension/' + name, extension + '/' + name)),
  ...['roboto-bold.woff2', 'rift-home-icon.png'].map(name => copyFile(generated + '/' + name, extension + '/' + name)),
  ...['IWER.txt', 'Roboto.txt', 'Material Symbols.txt'].map(name =>
    copyFile(generated + '/licenses/' + name, extension + '/' + name)),
  copyFile('LICENSE', extension + '/LICENSE'),
]);
