# Demo recordings

How the media in the main README is made. The Claude Code session is real (waiting is cut, one stretch sped up 2.5x); the admin panel runs on demo data; the IM chat in the video is an illustration.

## Launch video (`docs/media/orgchat-launch.mp4`)

`video/` is a tiny deterministic motion-graphics renderer: `scenes.js` draws every frame as a pure function of time, `render.mjs` steps through it with puppeteer and screenshots each frame, `soundtrack.mjs` synthesizes the 120 BPM music and sound effects from the scene cues (nothing to license), and ffmpeg muxes it all, loudness-normalized to -14 LUFS.

```bash
brew install vhs tmux ffmpeg
# 1. raw recordings
(cd relay && ORGCHAT_TOKEN=demo ORGCHAT_ORG=acme ORGCHAT_DB=:memory: PORT=18800 HOST=127.0.0.1 node index.mjs &)
vhs docs/demo/beat1-ask.tape                       # real Claude Code + orgchat chat, side by side (see start-panes.sh)
PUPPETEER_CORE=/path/to/puppeteer-core node docs/demo/beat2-panel.mjs
# 2. the video (about a minute)
PUPPETEER_CORE=/path/to/puppeteer-core node docs/demo/video/render.mjs            # -> docs/demo/out/orgchat-launch.mp4
PUPPETEER_CORE=/path/to/puppeteer-core node docs/demo/video/render.mjs --stills 3,10,25   # a few frames to check
```

`start-panes.sh` expects `docs/demo/workspace/{alice,bob,common}.env` and a `bin/orgchat` wrapper (gitignored).

## Traces launch video, 0.4 (`docs/media/orgchat-traces-launch.mp4`)

Same renderer, its own scenes in `video-traces/`. The Claude Code session is real (one run, unedited apart from speed-ups and a cut of the ~40 s spent waiting for Alice's reply); the panel runs on demo data.

```bash
# 1. raw recordings (demo relay on :18800 as above, plus ORGCHAT_PANEL_TOKENS=acme=panel)
docs/demo/setup-traces.sh                          # two clones of acme/api + the traces Alice's and Carol's agents left
vhs docs/demo/beat3-traces.tape                    # Bob's Claude Code (left) asks Alice's terminal (right); see start-panes-traces.sh
PUPPETEER_CORE=/path/to/puppeteer-core node docs/demo/beat4-traces-panel.mjs
# 2. the video (51 s); delete docs/demo/out/video-src/beat3 after re-recording
PUPPETEER_CORE=/path/to/puppeteer-core node docs/demo/video/render.mjs --video docs/demo/video-traces
```

If the real session takes a different path or different timing, retime `b3Src`, the camera keyframes and the rings in `video-traces/scenes.js` (the recording timestamps are noted next to `b3Src`).

## Panel GIF (`docs/media/beat2-panel.gif`)

`edit.mjs` cuts a raw recording into captioned beats: `node docs/demo/edit.mjs docs/demo/beat2-panel.json`.
