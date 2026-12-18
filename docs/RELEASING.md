# Release MacRiftVR

The source repository is [Cocoanix/MacRiftVR](https://github.com/Cocoanix/MacRiftVR). The app ZIP and its checksum are GitHub Release assets. They live under the ignored `dist/release/` directory locally.

## Publish the source

For an empty `Cocoanix/MacRiftVR` repository, run this from the prepared source branch to push its commits to `main`.

```sh
git push -u origin HEAD:main
```

Here `origin` is `https://github.com/Cocoanix/MacRiftVR.git`. Review any existing remote history before pushing to a repository that already has commits.

## Build and attach the app

Run these commands on Apple silicon with the [required build tools](../README.md#build-from-source).

```sh
npm ci
npm run release
```

The build downloads and verifies the upstream Windows SteamVR and OpenXR binaries. It creates `MacRiftVR-<version>-macos-arm64.zip` and `MacRiftVR-<version>-macos-arm64.zip.sha256` in `dist/release/`. You can also run **Build MacRiftVR release** from **Actions** and extract the two files from the workflow artifact.

Create a draft in [GitHub Releases](https://github.com/Cocoanix/MacRiftVR/releases/new). Choose a tag matching `package.json`, for example `macriftvr-v0.1.0`, target the source commit used for the build, and attach the ZIP and checksum. Pushing a tag with that prefix also triggers the build workflow.

Release builds are ad-hoc signed and unnotarized. To preserve macOS privacy grants across local development builds, use `security find-identity -v -p codesigning` to find an Apple Development identity, then set it with `git config --local macrift.codesignIdentity <fingerprint>`. You can override it for one local package build with `MACRIFT_CODESIGN_IDENTITY`.

## Windows components

The bundled Windows payload comes from [MetalVR v0.2.5](https://github.com/metalsharp/MetalVR/releases/tag/v0.2.5). Its standalone OpenComposite DLL ships with the GPL-3.0 license. Include links to the [pinned OpenComposite source](https://gitlab.com/znixian/OpenOVR/-/tree/cff07db75c4823afe93ed7027b03d5f7bc86f164), [MetalVR’s patches](https://github.com/metalsharp/MetalVR/tree/v0.2.5/patches/opencomposite), and [build recipe](https://github.com/metalsharp/MetalVR/blob/v0.2.5/scripts/build-opencomposite.sh) in the release notes.
