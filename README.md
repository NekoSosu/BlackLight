# BlackLight for CardputerZero

**BlackLight** turns your phone or PC into a companion for the M5Stack **CardputerZero**.
It runs in any browser, with nothing to install on the phone or PC.
Open BlackLight on the CPZ, scan the QR code, done.

![Store](screenshots/01-store.png) ![Remote screen](screenshots/02-screen.png)
![Chat](screenshots/03-chat.png) ![Dashboard](screenshots/04-dashboard.png)

## Features
- **Store**: the official CardputerZero catalogue with screenshots, categories, search,
  *Trending* and *Most installed* (real download counts from GitHub), one-tap install and updates
- **Remote screen**: the CPZ screen live in the browser with sharp upscaling, sound from the
  CPZ speaker, and a full replica of the CPZ keyboard (Fn / Sym / Shift, double tap to lock).
  On a PC you can just type on your own keyboard
  **Paste text** sends text or code from your phone to the CPZ, typed key by key at a speed you choose
- **Terminal**: a real shell on the CPZ, like SSH, with copyable output, a key row for Esc / Tab /
  Ctrl / arrows, and sessions that survive your phone going to sleep. **Off until you turn it on**
- **Chat**: URC rooms and private messages in a Discord-style view, with `/msg`, `/r`, `/profile`
  and `/clear`. If URC isn't installed, the tab installs it for you (it also shows up in the CPZ
  menu as a standalone app)
- **Files**: upload and download files to and from the CPZ
- **Device**: battery, CPU, memory, storage, Wi-Fi networks, live logs, reboot and power off
- **9 languages** (English, Português PT/BR, Español, Français, Deutsch, Italiano, 中文, 日本語),
  picked from your phone or PC language; light and dark themes

## How it works
The CPZ runs `cpzd`, a small server written with the Python standard library only
(its own HTTP + WebSocket code). It serves the web app and talks to it over a WebSocket.
Everything stays on your local network and access needs the pairing code shown in the QR.

- The service runs as the CPZ user (uid 1000), **never as root**.
- Root is only needed to install or remove apps, change Wi-Fi and power off. For that
  BlackLight uses the system's normal `sudo` and, if it asks for a password, the browser
  asks you for it. The password is kept **in memory for 10 minutes** and never written to disk.
  The package adds no sudoers rules.
- The **terminal** gives full access to the CPZ as that same user, to anyone who has the pairing
  code. For that reason it is disabled by default; turn it on in *More > Terminal* (and off again
  there, which also closes the open sessions).
- The remote keyboard writes key events straight into the CPZ keyboard device, so it
  works in every app, with or without a text box.

## Install
From the CardputerZero Store (search for **BlackLight** or code **BLKL**), or build it:

```bash
git clone https://github.com/rwr0N1N/blacklight && cd blacklight
packaging/build-deb.sh
sudo dpkg -i build/blacklight_*_arm64.deb
```

Then open **BlackLight** in the CPZ menu and scan the QR with your phone,
or run `blacklight-url` in a terminal to get the address and a QR code.

Depends on `python3 (>= 3.11)` and `python3-pil` (only for the QR screen on the LCD).

## Project layout
- `cpzd/` — server on the CPZ (`cpzd.py`, `httpd.py`), root helper (`cpzd-helper`), LCD pairing screen
- `web/` — the web app (plain ES modules, no build step), served by `cpzd`; `web/vendor/` holds xterm.js (MIT) for the terminal
- `packaging/` — `build-deb.sh`, systemd unit, maintainer scripts, store icon
- `screenshots/` — store screenshots (320×170); `tools/make_store_shots.py` builds them
- `app-builder.json` — store listing
- `CHANGELOG.md` — what changed in each version

## Develop without a CPZ
```bash
python3 cpzd/cpzd.py --dev --dev-registry registry.json --dev-pool path/to/packages/pool/main --port 8765
```
Open `http://localhost:8765/#t=dev`. Dev mode fakes the screen, apps, Wi-Fi, chat and stats.

## Translations
All texts live in `web/i18n/source.tsv` (one column per language, the key is the pt-PT text).
After editing run `python3 tools/build_i18n.py`. pt-BR is kept by hand in `web/i18n/pt-BR.json`.
Corrections from native speakers are very welcome.

## Support
BlackLight is free and open source. It is designed, tested and maintained by **rwr0n1n**
on real CardputerZero hardware, and built with the help of AI coding tools.
If it's useful to you, you can help cover hardware, hosting and AI costs:

[![ko-fi](https://img.shields.io/badge/Ko--fi-buy%20me%20a%20coffee-ff5c8a?logo=ko-fi&logoColor=white)](https://ko-fi.com/rwr0n1n)

A star on GitHub, bug reports and translations help just as much.

## Credits
- QR codes: [QR Code generator library](https://www.nayuki.io/page/qr-code-generator-library) by Project Nayuki (MIT), in `cpzd/qrcodegen.py`
- Terminal: [xterm.js](https://github.com/xtermjs/xterm.js) by the xterm.js authors (MIT), in `web/vendor/`
- Chat: [URC](https://github.com/rwr0N1N/urc-cpz), by rwr0n1n

## License
MIT © 2026 rwr0n1n
