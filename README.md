# MacRiftVR

MacRiftVR is an Apple silicon macOS app for the Oculus Rift CV1. It bundles a CV1-focused build of [MetalVR](https://github.com/metalsharp/MetalVR) with headset controls, calibration, diagnostics, Chrome WebXR, and SteamVR setup.

## Download

Open **Releases** on this repository’s GitHub page and download the latest `MacRiftVR-<version>-macos-arm64.zip`. Unzip it and move **MacRiftVR.app** to **Applications**. MacRiftVR requires Apple silicon and macOS 15 or later.

The GitHub build is ad-hoc signed and unnotarized. macOS may block it on first launch. If you trust the download, follow [Apple’s instructions for opening an unnotarized app](https://support.apple.com/en-us/102445).

## Set up the CV1

1. On macOS 15 or later, connect the Rift to built-in HDMI and USB 3. Connect the original USB Rift Sensors for positional tracking of the headset and Touch controllers. MacBook Air requires a USB-C HDMI adapter, which may detect the headset while leaving its panel dark. MacRiftVR shows the resolution and refresh rate reported by macOS when the display comes online.
2. Open MacRiftVR. Use **Enable display** to apply the CV1 display override, then reconnect HDMI. macOS requests administrator approval for this change. **Restore macOS default** in Settings reverses MacRiftVR’s override.
3. Choose **Start headset**. Wait for **Headset ready**. The home menu stays in one place against the galaxy sky. If the headset USB cable was removed during use, reconnect it and restart the service.

## Headset home

Point with a paired Touch controller and squeeze the index trigger. Use the floating dock to switch between **Home**, **Desktop**, **Lens**, and **Tracking**. **Lens** shows the CV1’s measured slider position and render spacing. Move the physical slider and toggle the lens grid while still wearing the headset. **Tracking** shows headset tracking and controller readiness, and offers vibration tests for each connected Touch.

**Quick start** opens the WebXR demo or the 3D video sample in Chrome on the Mac. Use the site’s **Enter VR** button or the MacRiftVR video controls in Chrome to start viewing. In MacRiftVR’s **Settings**, choose **Original Rift Touch** or **Virtual hands** under **Controller appearance in headset home**. Both appearances use physical Touch controllers. The original controller models ship with the MIT-licensed [WebXR Input Profiles assets](https://immersive-web.github.io/webxr-input-profiles/packages/assets/).

**Desktop** shows your main Mac display in a fixed panel. In MacRiftVR’s **Settings → Desktop access**, allow **Screen Recording** for the picture and **Accessibility** for controller input. Restart MacRiftVR if macOS asks. Aim at the desktop, squeeze the index trigger to click or hold it to drag, move the thumbstick to scroll, and press **A/X** to right-click. **Back to home** closes the stream. Taking off the headset or entering another VR experience also closes the desktop.

Open **View options** to zoom the desktop content (100–200%), change the panel’s size (75–150%), or hide the surrounding frame. When zoomed, aim at the screen, hold the Touch grip, and move the thumbstick to pan. **Reset view** restores the default layout. MacRiftVR remembers your zoom, size, and frame settings.

If Desktop reports a Screen Recording block while the switch in System Settings is already on, the listed grant may belong to an older build. Re-enable MacRiftVR under **Privacy & Security → Screen & System Audio Recording**, then fully quit and reopen the app. You may also need to re-enable Accessibility when switching signing identities.

## Calibration

Open **Calibration** to check camera visibility and placements. Use **Recalibrate sensors** after moving the cameras. The driver rediscovers them and estimates their poses as they see the headset. Use **Room setup** to capture your floor and forward direction from the center of the play area. MacRiftVR saves your measurements and captures the room origin for the current headset session. The lens grid and Touch checks help verify fit and paired controller input.

## Chrome VR

Install Google Chrome 148 or later in Applications. In MacRiftVR, open **Chrome VR → Open extension setup**. On Chrome’s Extensions page, turn on **Developer mode**, choose **Load unpacked**, and select the highlighted `chrome-extension` folder. MacRiftVR also copies the folder path to the clipboard.

Start the headset, open a page in your regular Chrome profile, and choose **Enable Rift on this site** from the MacRiftVR extension. Chrome reloads the page. For an embedded WebXR game hosted on another domain, enable the extension on that domain too. The embedding page must allow `xr-spatial-tracking`.

Use **Open separate Chrome window** below the extension setup for the isolated Chrome profile or to play a local video file.
- **Website’s Enter VR button** uses the site’s own immersive player or experience. The bridge supports WebGL 1, WebGL 2, `XRWebGLLayer`, `XRWebGLBinding`, and WebXR Layers (`XRProjectionLayer`, `XRQuadLayer`, and `XRCylinderLayer`) with headset and Touch tracking. Immersive AR, media/equirect/cube layers, WebGPU, and legacy WebVR are unsupported.
- **MacRiftVR video player** uses playable HTML video from the page or a direct video link. Start the website’s video, open **MacRiftVR Video** in Chrome, then choose **Watch in Rift**. Use **Flat screen** for regular or rectangular 3D video. For panoramic video, match the source’s projection with **180° equirectangular**, **180° circular fisheye**, **360° equirectangular**, or **360° cubemap (EAC)**. Pick mono, side-by-side, or top-and-bottom eye layout. The website’s controls still handle play, seek, and volume. Audio uses Chrome’s macOS output.

The extension streams binary frames from its Chrome service worker to MacRiftVR on loopback. A site’s connection policy still applies to the site’s own scripts. Standard Chrome restrictions apply to protected videos and cross-origin `<video>` frames. Browser frames target up to 90 Hz on the Rift’s 90 Hz display.

## SteamVR

Install [MetalSharp](https://metalsharpmac.com/metalvr) with Windows Steam and its Mullion runtime. Install SteamVR, run it once, and quit it. In MacRiftVR choose **Configure SteamVR**, restart Windows Steam, then use **Launch SteamVR** or enter a game’s Steam app ID. Game support depends on MetalSharp and Mullion.

## Build and verify

With Xcode, CMake 3.24 or newer, and Node.js 22.12 or newer:

```sh
npm ci
npm run package
```

Open `dist/MacRiftVR-darwin-arm64/MacRiftVR.app`. The build downloads and verifies the upstream Windows SteamVR and OpenXR binaries. MacRiftVR’s source uses the upstream [MIT license](LICENSE). Third-party licenses ship with the relevant components.

To keep macOS privacy grants across local rebuilds, configure the same Apple Development identity for each build. Use `security find-identity -v -p codesigning` to find its fingerprint, then run `git config --local macrift.codesignIdentity <fingerprint>`. You can override it with `MACRIFT_CODESIGN_IDENTITY` for one build. Without an identity the package uses ad-hoc signing, and macOS can require new grants after a rebuild. The first build with a different identity needs its own grants.

After building, `npm run test:web` starts the simulated CV1 and exercises stereo rendering in the isolated Chrome launcher and the extension, including a page that blocks WebSockets in site scripts. The upstream OpenXR smoke test is `scripts/test-native.sh`. MetalVR’s upstream build and driver notes remain available in [docs](docs/BUILDING.md).

## Prepare a GitHub Release

Run `npm ci` and `npm run release`. The app ZIP and its `.zip.sha256` checksum appear in `dist/release/`. You can also run **Build MacRiftVR release** from the repository’s **Actions** tab and download the two files from the workflow artifact.

Create a draft under **Releases** and choose a tag in the form `macriftvr-v<version>` that matches `package.json`, such as `macriftvr-v0.1.0`. Attach the ZIP and checksum. The same tag pattern triggers the build workflow for future releases.

The Windows payload comes from [MetalVR v0.2.5](https://github.com/metalsharp/MetalVR/releases/tag/v0.2.5). Its standalone OpenComposite DLL ships with the GPL-3.0 license. Include the [pinned OpenComposite source](https://gitlab.com/znixian/OpenOVR/-/tree/cff07db75c4823afe93ed7027b03d5f7bc86f164), [MetalVR’s patches](https://github.com/metalsharp/MetalVR/tree/v0.2.5/patches/opencomposite), and [build recipe](https://github.com/metalsharp/MetalVR/blob/v0.2.5/scripts/build-opencomposite.sh) in the release notes.
