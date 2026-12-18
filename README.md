<p align="center">
  <img src="docs/images/macriftvr-icon.png" width="104" height="104" alt="">
</p>

<h1 align="center">MacRiftVR</h1>

<p align="center"><strong>Oculus Rift CV1 on Apple silicon</strong></p>
<p align="center">Set up your headset, browse WebXR in Chrome, and use your Mac desktop in VR.</p>

<p align="center">
  <a href="https://github.com/Cocoanix/MacRiftVR/releases/latest"><strong>Download for Mac</strong></a>
  · <a href="#quick-start">Quick start</a>
  · <a href="docs/MACRIFTVR.md">User guide</a>
  · <a href="#build-from-source">Build from source</a>
</p>

<p align="center">Requires macOS 15 or later</p>

![The MacRiftVR control center showing the Oculus Rift CV1 setup screen, headset controls, and connection status](docs/images/macriftvr-control-center.png)

## Quick start

1. Download the [latest Mac release](https://github.com/Cocoanix/MacRiftVR/releases/latest), unzip it, and move **MacRiftVR.app** to **Applications**.
2. Connect your Rift to HDMI and USB 3. Connect the original USB Rift Sensors for positional tracking with the headset and Touch controllers.
3. In MacRiftVR, choose **Enable display** if the app offers it, then reconnect HDMI. This applies a reversible macOS display override. Choose **Start headset** and wait for **Headset ready**.

> [!NOTE]
> Built-in HDMI is recommended. A USB-C HDMI adapter may detect the Rift while leaving its panel dark. For setup and troubleshooting, see the [user guide](docs/MACRIFTVR.md#set-up-the-cv1).

GitHub builds are ad-hoc signed and unnotarized. macOS may block the first launch. [Apple’s instructions for opening an unnotarized app](https://support.apple.com/en-us/102445)

## What you can do

- **Set up and calibrate the CV1.** Check HDMI, USB, sensors, and Touch controllers. Set a room origin, check lens spacing, and run haptic tests.
- **Open your Mac desktop in the headset.** Use Touch to click, drag, scroll, and pan. Desktop mode uses macOS Screen Recording and Accessibility permissions. [Desktop controls](docs/MACRIFTVR.md#headset-home)
- **Use WebXR and watch immersive video.** Run Chrome WebXR experiences with head and controller tracking, or play flat, stereo, 180°, and 360° video. Chrome 148 or later is required. [Chrome setup](docs/MACRIFTVR.md#chrome-vr)
- **Set up SteamVR.** Configure the SteamVR driver in MetalSharp’s Windows Steam environment. Game compatibility depends on MetalSharp and Mullion. [SteamVR setup](docs/MACRIFTVR.md#steamvr)

<p align="center">
  <img src="docs/images/macriftvr-headset-home.png" width="420" alt="MacRiftVR Home inside the Rift, with Quick start, the Desktop, Lens, and Tracking dock, and two Touch controllers">
</p>
<p align="center"><em>Home inside the Rift CV1</em></p>

## Build from source

Build on an Apple silicon Mac with Xcode, CMake 3.24 or newer, and Node.js 22.12 or newer.

```sh
npm ci
npm run package
```

Open `dist/MacRiftVR-darwin-arm64/MacRiftVR.app`. To test the Chrome bridge with a simulated CV1, run `npm run test:web`. To produce the GitHub Release ZIP and SHA-256 checksum, run `npm run release`. [Release instructions](docs/RELEASING.md) · [Contributing](CONTRIBUTING.md)

## Credits and license

MacRiftVR is built on [MetalVR](https://github.com/metalsharp/MetalVR) and inherits its [MIT license](LICENSE). Touch controller models come from [WebXR Input Profiles](https://immersive-web.github.io/webxr-input-profiles/packages/assets/). Third-party licenses ship with the relevant components.
