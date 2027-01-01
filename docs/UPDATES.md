# App Updates (no app store)

VitaRx updates both apps with your own resources only: the GitHub repo and the
pharmacy Wi-Fi. No Play Store, App Store or other store is used.

## How it works

1. You build the new app file (Windows installer, macOS disk image, Linux package or Android APK).
2. You publish it with `npm run release:update`. The script writes `releases/manifest.json`
   and can upload the file to a GitHub Release and push the manifest.
3. Every desktop and phone reads `releases/manifest.json`:
   - first from GitHub (online),
   - then from a desktop on the pharmacy Wi-Fi (when the phone or desktop has no internet),
   - then from its last saved copy.
4. When the manifest has a newer version, the app shows the update box on every screen
   (sign in screen, lock screen and inside the app).
5. For the first 3 days (`force_after_days`), the user can close the box with "Later".
   The box comes back on the next check.
6. After 3 days from `published_at`, the box cannot be closed. There is no X, no Later,
   no backdrop close and no Android back close. The device must update.
   The 3-day time comes from the saved manifest, so this works offline too.
7. The desktop update file is downloaded once (from GitHub or from a desktop on the Wi-Fi),
   checked with SHA-256, and shared with other devices over the Wi-Fi (`/update/manifest`
   and `/update/file/<platform>/<version>`).
8. On Android, "Update now" opens the APK link in the browser (the Wi-Fi desktop link is
   used when it has the file). The user opens the file to install the new version.

## Publish an update

Desktop:

```bash
npm run release:update -- --platform desktop --version 0.1.1 \
  --file win32=dist/VitaRx-Pharmacy-Setup-0.1.1.exe \
  --file linux=dist/VitaRx-Pharmacy-0.1.1.AppImage \
  --notes "Faster sales screen. Fixed shift report." \
  --upload --push
```

Mobile:

```bash
npm run release:update -- --platform mobile --version 0.1.1 \
  --file android=dist/vitarx-staff-0.1.1.apk \
  --notes "New shift view." \
  --upload --push
```

Notes:

- Change the app version in `apps/desktop/package.json` and `apps/mobile/app.json` before
  you build the new file. The device compares this version with the manifest version.
- `--upload` needs the GitHub CLI (`gh`) signed in on your computer.
- `--push` commits and pushes `releases/manifest.json` to `main`.
- `--file key=path` can be repeated. Desktop keys: `win32`, `darwin`, `linux`. Mobile keys:
  `android`, `ios`.
- `--url key=url` uses your own direct link instead of the GitHub Release link.
- `--force-after-days N` changes the 3-day rule.
- If you re-run the same version, `published_at` stays the same, so the 3-day timer does not reset.

## Add a file later

A channel can be live before every platform file exists. Run the script again for the same
version with the new `--file`. `published_at` does not change.

## Files

- `packages/core/src/updates.ts` — manifest check, version compare, 3-day rule.
- `apps/desktop/src/main/updates.ts` — desktop check, download, verify, install, Wi-Fi share.
- `apps/desktop/src/renderer/components/UpdateModal.tsx` — desktop update box.
- `apps/mobile/src/lib/updates.ts` — phone check and install link.
- `apps/mobile/src/screens/UpdateModal.tsx` — phone update box.
- `apps/desktop/src/main/lan-chat.ts` — `/update/manifest` and `/update/file/...` endpoints.
- `scripts/publish-update.ts` — publish script.

## Optional env values

- Desktop: `VRX_UPDATE_MANIFEST_URL` (default `https://raw.githubusercontent.com/Ramson1/vitarx/main/releases/manifest.json`)
- Mobile: `EXPO_PUBLIC_UPDATE_MANIFEST_URL` (same default)
- Desktop test only: `VRX_UPDATE_ALLOW_DEV=1` lets a development build start the installer file.
