const { execFile } = require('node:child_process');
const { access } = require('node:fs/promises');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const folder = '/Library/Displays/Contents/Resources/Overrides/DisplayVendorID-3ed2';
const destination = folder + '/DisplayProductID-4';
const backup = folder + '/.macrift-cv1-original';
const marker = folder + '/.macrift-cv1-override';
const stock = '/System' + destination;

async function displayStatus() {
  const enabled = await exec('/usr/libexec/PlistBuddy', ['-c', 'Print :is-hmd', destination])
    .then(({ stdout }) => stdout.trim() === 'false', () => false);
  return { enabled, owned: await access(marker).then(() => true, () => false) };
}

async function setDisplay(enabled) {
  const command = enabled ? [
    'set -eu',
    'umask 022',
    'mkdir -p ' + folder,
    'f=' + destination,
    'b=' + backup,
    'm=' + marker,
    'if [ "$( /usr/libexec/PlistBuddy -c "Print :is-hmd" "$f" 2>/dev/null || true )" = false ]; then exit 0; fi',
    'tmp=$(mktemp ' + folder + '/.macrift-cv1.XXXXXX)',
    'trap \'rm -f "$tmp"\' EXIT',
    // Copy plist contents without inheriting the stock file's SIP-restricted flag.
    'if [ -f "$f" ]; then cat "$f" > "$tmp"; elif [ -f ' + stock + ' ]; then cat ' + stock + ' > "$tmp";',
    'else printf "%s\n" \'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict/></plist>\' > "$tmp"; fi',
    'buddy=/usr/libexec/PlistBuddy',
    '"$buddy" -c "Set :is-hmd false" "$tmp" || "$buddy" -c "Add :is-hmd bool false" "$tmp"',
    '"$buddy" -c "Print :DisplayVendorID" "$tmp" >/dev/null || "$buddy" -c "Add :DisplayVendorID integer 16082" "$tmp"',
    '"$buddy" -c "Print :DisplayProductID" "$tmp" >/dev/null || "$buddy" -c "Add :DisplayProductID integer 4" "$tmp"',
    'if [ -f "$f" ] && [ ! -e "$m" ]; then cp -p "$f" "$b"; fi',
    'chmod 644 "$tmp"',
    'cp "$tmp" "$m"',
    'mv -f "$tmp" "$f"',
  ].join('\n') : [
    'set -eu',
    'f=' + destination,
    'b=' + backup,
    'm=' + marker,
    'if [ ! -f "$m" ]; then exit 0; fi',
    'if ! cmp -s "$m" "$f"; then echo "The display override changed outside MacRiftVR." >&2; exit 1; fi',
    'if [ -f "$b" ]; then mv -f "$b" "$f"; else rm -f "$f"; fi',
    'rm -f "$m"',
  ].join('\n');
  await exec('/usr/bin/osascript', ['-e', 'on run argv', '-e',
    'do shell script (item 1 of argv) with administrator privileges', '-e', 'end run', command]);
}

async function usbDevices() {
  const { stdout } = await exec('/usr/sbin/ioreg', ['-p', 'IOUSB', '-l', '-w0'], { timeout: 3000 });
  const devices = stdout.split(/\+-o /).map(entry => ({
    vendor: Number(entry.match(/"idVendor" = (\d+)/)?.[1]),
    product: Number(entry.match(/"idProduct" = (\d+)/)?.[1]),
  })).filter(device => device.vendor === 0x2833);
  return {
    headset: devices.some(device => device.product === 0x31),
    sensors: devices.filter(device => device.product === 0x211).length,
  };
}

async function adapterRequired() {
  const { stdout } = await exec('/usr/sbin/system_profiler', ['SPHardwareDataType', '-json'], { timeout: 5000 });
  const model = JSON.parse(stdout).SPHardwareDataType[0];
  return model.machine_name === 'MacBook Air' || model.machine_name === 'MacBook Neo' ||
    ['MacBookPro17,1', 'Mac14,7'].includes(model.machine_model);
}

module.exports = { adapterRequired, displayStatus, setDisplay, usbDevices };
