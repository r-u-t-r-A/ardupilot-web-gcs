# CLAUDE.md

Guidance for Claude Code (and people) working in this repository.

## What this is

A browser-based ground control station for **ArduPilot**, in the style of Betaflight
Configurator. It is a rewrite of Mission Planner (C# / WinForms). Mission Planner lags,
renders badly under Mono on Linux and doesn't scale on HiDPI screens.

- **Stack:** Vue 3 + TypeScript + Vite + Pinia + vue-i18n, packaged as an installable PWA.
- **Hardware access:** WebSerial (and later WebUSB) in Chromium browsers. A small WebSocket
  bridge (`tools/ws-bridge`) serves SITL, UDP/TCP links and browsers without WebSerial.
- **Desktop:** a Tauri desktop build is planned (it lifts the browser's CORS/serial limits)
  but not started.
- **Reference implementation:** Mission Planner's C# source
  (https://github.com/ArduPilot/MissionPlanner). Many features are deliberate ports of a
  specific MP file, named in the code comments. When behaviour is unclear, read the MP file
  first.
- **Licence:** GPLv3, because logic is ported from Mission Planner.
- **Scope of v1:** setup/configuration plus enough flight data to verify the setup.
  Mission planning, sensors and DroneCAN were added on request.

## Commands

```sh
npm install                 # npm workspaces (no pnpm). Node >= 20.
npm run dev                 # web app on http://localhost:5173 (use Chrome/Edge for WebSerial)
npm test                    # Vitest unit/integration tests (packages/*/test)
npm run typecheck           # tsc for packages + vue-tsc for the app
npm run build               # production PWA build -> apps/web/dist (static, base './', hash routing)
npm run e2e                 # Playwright, uses the *system Chrome* (channel: 'chrome'); starts mock + bridge + dev server
npm run mock -- 5760        # fake ArduCopter on TCP 5760 (like SITL); add --esp32 5770 for a fake ESP32 ROM loader,
                            # --plane 5790 for a fake ArduPlane already in cruise
npm run bridge -- --tcp 127.0.0.1:5760          # WebSocket ws://127.0.0.1:8765 <-> TCP
npm run bridge -- --udp 14550                   # <-> UDP (MAVProxy/SITL --out)
npm run bridge -- --serial /dev/ttyACM0         # <-> serial port (Linux/macOS); reopens it after reboots
HW_SERIAL=/dev/ttyACM0 npx playwright test -c playwright.hw.config.ts   # opt-in real-hardware tests
```

Run a single unit test file with `npx vitest run packages/vehicle/test/params.test.ts`, or a
single e2e spec with `npx playwright test e2e/plan.spec.ts --project desktop`.

Install with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`: e2e tests use the installed Chrome.

### Generated / derived files (committed; regenerate, don't hand-edit)

| File | Regenerate with |
|---|---|
| `packages/mavlink/src/generated/*` | `npm run gen` (TS generator `packages/mavlink/scripts/generate.ts` from `packages/mavlink/definitions/*.xml`) |
| `packages/flasher/catalog.json`, `boards.json` | `npm run catalog -w @gcs/flasher [-- manifest.json.gz]` (from firmware.ardupilot.org manifest) |
| `packages/mission/src/mavcmd.json` | `npx tsx packages/mission/scripts/mavcmd.ts /path/to/MissionPlanner/mavcmd.xml` |
| `packages/vehicle/src/motor-layout.json` | build ArduPilot's `examples/AP_Motors_test` (`./waf configure --board linux && ./waf build --target examples/AP_Motors_test`), run it with `p` into a file, then `npx tsx packages/vehicle/scripts/motor-layout.ts <file>` (same data as MP's `APMotorLayout.json`) |
| `packages/dronecan/test/golden.json` | `venv/bin/python packages/dronecan/scripts/golden.py > packages/dronecan/test/golden.json` (venv with `pip install dronecan`) |
| `packages/vehicle/test/fixtures/initial-params-golden.json` | `python3 packages/vehicle/scripts/initial-params-golden.py /path/to/MissionPlanner > packages/vehicle/test/fixtures/initial-params-golden.json` (needs mono + mcs) |
| `packages/dflog/test/fixtures/copter-sitl.*` | copied from Mission Planner's `MissionPlannerTests/TestData` (pymavlink-decoded golden data; see its README) |
| `e2e/fixtures/copter-4.6.0-mock.pdef.xml` | `npx tsx packages/param-meta/scripts/excerpt.ts apm.pdef.xml > e2e/fixtures/copter-4.6.0-mock.pdef.xml` (stable-4.6.0 docs cut to the mock's params) |

## Architecture

Data flows **transport → worker (MAVLink + vehicle logic) → snapshot → Pinia stores → Vue**.

```
packages/
  mavlink/     generated message types/enums + streaming v1/v2 parser, serializer, CRC
  transport/   Transport interface (like MP's ICommsSerial): WebSerial, WebSocket
  vehicle/     GcsLink (one connection): vehicle state, heartbeat, command queue, params
               (MAVFTP param.pck + PARAM_REQUEST_LIST fallback), MAVFTP client, calibrations,
               missions, alerts (abnormal flight detectors), voice callouts, joystick mapping and sender, CAN forwarding, initial-tuning calculator, .param files
  param-meta/  apm.pdef.xml parser + version-matched doc URLs (autotest.ardupilot.org)
  flasher/     .apj parser, ArduPilot serial bootloader (port of MP Uploader.cs), firmware catalogue
  mission/     mission items, command labels (from MP mavcmd.xml), .waypoints/.plan files, geo
  dronecan/    DroneCAN (UAVCAN v0) bit codec, transfers, node + GCS tools (params, update)
  dflog/       DataFlash .bin log reader (offset index + on-demand decoding, min/max decimation, summary)
apps/web/      Vue app: views/, components/, stores/, worker/link.worker.ts, i18n/en.json
tools/
  ws-bridge/     WebSocket <-> UDP/TCP/serial relay
  mock-vehicle/  simulated ArduCopter (+ ArduPilot bootloader, CAN bus, STM32 DFU device, ESP32 ROM loader) for tests and UI work
e2e/, e2e-hw/    Playwright specs (mock vehicle / real hardware)
```

Key design rules. Most were learned from bugs; keep them:

- **All MAVLink parsing and vehicle logic runs in the Web Worker** (`apps/web/src/worker/link.worker.ts`).
  The UI gets at most one state snapshot per animation frame (`LinkSnapshot`). Packages under
  `packages/` must not touch the DOM: they run in the worker and in Node tests.
- **Transports live on the main thread** (WebSerial/WebUSB aren't reliably available in
  workers). Received bytes are transferred to the worker; outgoing bytes come back as
  `{t:'tx'}` messages. The worker RPC protocol is in `worker/protocol.ts`.
- **Store snapshots in `shallowRef`, never deep `ref`.** Snapshots are replaced wholesale.
  Anything sent to the worker with `postMessage` must be a plain object: Vue reactive proxies
  can't be structured-cloned. This bug happened once, with DroneCAN parameter edits.
- **Don't deep-watch the vehicle snapshot.** It is a new object every frame. Watch a
  value-compared key instead (e.g. a `JSON.stringify` computed). The plan map once rebuilt
  every marker 60×/s and broke dragging this way.
- **Never bind `<input :value>` in a component that redraws with telemetry:** every redraw writes the
  old value back over what the user is typing. Use `components/EditInput.vue`
  (`e2e/typing.spec.ts` types at human speed to catch this).
- **Parameter writes are staged** in `useParamsStore().pending` and written by the shared
  pending bar (`components/setup/PendingBar.vue`). Each write is verified by the echoed
  PARAM_VALUE (`ParamManager.set`). Setup and tuning screens use `ParamCell` / `ParamList`,
  which stage into that store.
- **Be vehicle-aware by checking which parameters exist, not version numbers.** Names change
  between ArduPilot versions (e.g. 4.7: `ATC_ACC_*_MAX`, `RNGFND1_MIN/MAX` in metres,
  `PSC_D_ACC_*`, `MAV_SYSID`). `ParamList` silently skips names the vehicle lacks, so pass
  every known variant.
- **ArduPilot hides parameter groups until enabled and rebooted** (e.g. `BATT_MONITOR=0`
  hides `BATT_*`, `ARSPD_ENABLE=0` hides `ARSPD_TYPE`). Screens must show the gate
  parameter and explain enable → write → reboot → refresh.
- **UI strings go in `apps/web/src/i18n/en.json` and `pl.json`** (`test/i18n.test.ts` checks that they match:
  keys, placeholders, parameter names, plural forms). Polish has three plural forms, or four with a
  separate one for zero. Texts must not be hardcoded in components.
  - Polish terms chosen by the user: roll/pitch/yaw stay in English, throttle = przepustnica (not gaz),
    airspeed = prędkość powietrzna, RC transmitter = aparatura RC.
  - Errors thrown in packages are English; `i18n/errors.ts` translates the ones seen while operating a vehicle.
  - Speak texts with `spoken()` from `speech.ts`: it falls back to English when the device has no voice for
    the app's language. ArduPilot's own messages are always spoken as English.
- Size everything in
  `rem` so OS/browser scaling works; e2e tests run at 1× and 2× device scale.
- **Safety:** arming asks for confirmation (force arm is a separate opt-in). Motor test and
  ESC calibration require a "propellers removed" checkbox. Disarm is immediate. Flashing
  refuses firmware for a different board before erasing anything.

## Testing conventions

- **Unit/integration (Vitest):** most logic is tested end to end against `tools/mock-vehicle`
  (`SimVehicle`), wired to `GcsLink` through `queueMicrotask` "wires". Lossy links are
  simulated with the mock's `drop*Every` options.
- **Golden vectors from reference implementations** guard protocols and formulas:
  - MAVLink CRC_EXTRA/lengths were cross-checked against MP's `Mavlink.cs`;
  - DroneCAN frames come from pydronecan;
  - the initial tuning calculator is checked against MP's own C# compiled with Mono;
  - `.waypoints` files must round-trip byte-identical to MP's output.
- **E2E (Playwright):** `e2e/helpers.ts` stubs the network (param docs from the fixture,
  blank map tiles). `otherGcsSetsParams()` plays a second GCS writing parameters through the
  bridge.
  - **All specs share one mock vehicle through the bridge** (`workers: 1`). A spec that changes
    vehicle state must restore it in `afterEach`, and tests must not assume another test's
    leftovers.
  - Specs run in two projects (desktop and hidpi) against the same vehicle, so make edits
    relative to the current state (e.g. flip a checkbox rather than "check").
  - The firmware specs reboot the mock, which resets it to defaults.
  - WebUSB can't be scripted, so `e2e/flash-first-install.spec.ts` gives the page a stand-in
    `navigator.usb` whose control transfers reach a `SimDfuDevice` in the test process
    (`page.exposeFunction`). ESP32 tests go through a second bridge (ws 8797) to the mock's
    ESP32 ROM loader, which stays in download mode because DTR/RTS can't travel over TCP.
  - `e2e/alerts.spec.ts` uses the plane mock through its own bridge (`PLANE_BRIDGE`, ws 8796); the
    `SIM_ENGINE_MUL` parameter reduces its thrust, as in SITL. `e2e/voice.spec.ts` uses it too, with
    the mock-only `MOCK_AIRSPEED` and `MOCK_SILENT`.
  - `e2e/joystick.spec.ts` scripts `navigator.getGamepads` (tests set `window.pad`, null = unplugged)
    and `document.visibilityState`. The mock applies `RC_CHANNELS_OVERRIDE` like ArduPilot, including
    the GCS id check and the `RC_OVERRIDE_TIME` timeout.
- **Real hardware (`e2e-hw/`, opt-in):** must stay **read-only**: never arm, change mode,
  calibrate or spin motors. The single exception is writing `DISARM_DELAY` + 1 and
  restoring it.
  - Make sure no browser tab holds the serial port first (`fuser /dev/ttyACM0`).
  - A slow telemetry radio link (about 2 KB/s) makes parameter loads take about 10 s, and
    links can drop briefly.
  - Never call `innerText()` on an optional element without checking `count()` first: it
    waits for the element until the test times out.
- Before pushing, run `npm test`, `npm run typecheck`, `npm run e2e` and `npm run build`
  locally. CI (`.github/workflows/ci.yml`) runs the same steps.
- **`main` is deployed:** every push to `main` is built by Cloudflare Pages (`npm run build`,
  output `apps/web/dist`).
  - The GitHub runner is slower than a desktop, so code that waits on timers can fail there
    even when it passes locally.
  - To reproduce that, run the suite on a fresh copy after `npm ci`, pinned to two cores
    (`taskset -c 0,1 npm test`).

## Status: what exists

- **Link:** MAVLink v1/v2 with resync; connection bar with WebSerial port picker and
  auto-reconnect; WebSocket link; link-lost detection.
- **Overview:** vehicle and firmware, board name (boot banner, else board id via `boards.json`),
  state, attitude, GPS, battery, unhealthy sensors with names, messages.
- **Parameters:** MAVFTP `@PARAM/param.pck?withdefaults=1`, with `PARAM_REQUEST_LIST`
  fallback and re-requests of missing values.
  - Docs matched to the firmware version, cached with the Cache API.
  - Virtualised editor: dropdowns for strict value lists, suggestions where values are only
    hints, bitmask dialog, range warnings, verified writes, reboot prompt.
  - `.param` save, and load with a compare dialog (MP/MAVProxy/QGC formats).
- **Flight Data:** canvas HUD (device-pixel sharp), MapLibre map (Esri satellite / OSM, tiles
  cached by the service worker), arm/disarm and mode, pre-arm status with "check now", quick
  values (EKF/vibration thresholds), RC/servo bars labelled from parameters.
  - Actions card under the quick values (`components/flight/ActionsPanel.vue`): MP's Actions tab, but the user picks which
    actions are shown (saved in the settings store). The catalogue is data in
    `packages/vehicle/src/actions.ts`; add an action there plus its `flight.action.*` text.
    Every `danger` action must have `confirm` and stay out of the defaults.
- **Alerts:** warns about abnormal flight behaviour (issue #4). `packages/vehicle/src/alerts/`:
  - A detector is a pure function over recent samples and a baseline; `AlertEngine` does the
    timing (hold, hysteresis, cooldown, reset on mode change/disarm) using sample time only. It
    runs in the link worker, so it works with any view open.
  - The baseline is frozen while a deviation lasts, or the fault would become the new normal and
    the alert would clear by itself. After a recovery the pre-fault baseline is reused.
  - First detector: throttle vs airspeed (plane only). "Same airspeed/throttle" is matched
    one-sided, because a severe thrust loss raises throttle *and* lowers airspeed. Level flight is
    judged on 5 s averages, or gusts would blind it. Both were found in SITL.
  - To add one: write a `Detector`, add it to `DETECTORS`, and add its `alerts.*` texts
    (`detector.<id>`, and `title`, `text`, `voice` per code).
- **Voice (issue #3):** spoken airspeed and other values in chosen flight modes, low-airspeed
  warning, announcements.
  - What to say and when: `Callouts` in `packages/vehicle/src/callouts.ts`, pure, run in the link
    worker. Wording: `stores/callouts.ts`. Speech: `speech.ts`.
  - `speech-queue.ts` decides what may interrupt what. Values are never queued, only skipped: a
    late airspeed is worse than none.
  - Lost telemetry is always announced where callouts were active: silence must not sound like
    "all fine".
- **Joystick:** a gamepad or RC transmitter (USB joystick mode) drives RC channels over telemetry with
  `RC_CHANNELS_OVERRIDE`, as in MP. `packages/vehicle/src/joystick.ts`:
  - `JoystickMapper` runs on the page (`stores/joystick.ts`), because only the page can read the
    device. `JoystickSender` runs in the link worker and releases all channels when the page sends no
    stick data for 0.5 s.
  - Control is released when the page is hidden: Chrome then keeps returning the old stick values, so
    the dead-man check can't notice. It never restarts by itself; the user takes control again.
  - Stick frames are `droppable`: skipped while earlier writes are pending, and sent less often when
    `RADIO_STATUS.txbuf` is low. Late stick positions are worse than none. Release frames are never dropped.
  - `GcsLink` sends `TIMESYNC` every second; `delayMs` is the round trip, or the age of an unanswered request.
    Above `SLOW_MS` the sender slows down, as not every radio reports `txbuf`.
  - "Only controller" (there is no RC transmitter) makes a missing RC failsafe block take-over and checks the GCS
    failsafe. `grounded` holds such reasons and never applies to an armed vehicle.
  - Calibration (`joystick-cal.ts`) is part of a device's stored mapping and applied in the store's `read()`, before
    everything else. The resting place is measured twice: the difference becomes the zone that counts as centred.
  - "Ignore" is 65535 on channels 1-8 and 0 on 9-16; "release" is 0 on 1-8 and 65534 on 9-16.
  - Actions (mode, arm, disarm) fire on a change only, never on the positions at take-over. Arming needs
    a 1 s hold and is never forced. Mode actions store their firmware, as mode numbers differ.
  - `takeoverRisks` lists what taking control would change. ArduPilot acts on a switch channel's new
    position at once, even in flight, so an arm/disarm/E-stop channel in another position blocks it.
  - Any override hides the loss of the RC receiver from ArduPilot (seen in SITL): unmapped channels
    freeze without a failsafe. So mapping only some sticks needs the user's consent.
  - `link.arm`/`link.setMode` replace a pending command instead of queueing behind it. ACKs carry only
    the command id, so success then needs a matching heartbeat.
- **Setup:** frame and board orientation, accelerometer (6-position + level), compass
  (onboard calibration, device ids decoded), radio calibration, servo outputs, flight modes,
  failsafes, battery (with a calibration helper), serial ports, rangefinder, airspeed, optical
  flow, ESC calibration, motor test. The step list shows what still needs doing.
  - Frame and motor test show a motor diagram (`components/setup/MotorDiagram.vue`) drawn from
    ArduPilot's own layouts (`packages/vehicle/src/motors.ts`), like the wiki's motor order
    diagrams: motor numbers, test letters, spin direction. The frame screen previews staged
    edits. Motor test buttons name both the letter (`MAV_CMD_DO_MOTOR_TEST` param1 is the test
    order, not the output) and the motor number, and the diagram shows which motor spins.
- **Tuning:** MP's initial parameter calculator (exact port), basic sliders, extended PIDs
  with "lock pitch to roll". Multicopter and QuadPlane only.
- **Plan:** map editing (click to add, drag to move), mission table with per-command labels,
  read/write over the mission protocol, `.waypoints` read/write, `.plan` import.
- **Firmware**, three methods, picked from the file type:
  - **ArduPilot serial bootloader (`.apj`):** reboot into the bootloader, identify, erase,
    program, CRC verify, reboot. A port of MP's `Uploader.cs`.
  - **STM32 ROM DFU over WebUSB (`_with_bl.hex`):** first install or recovery.
    - `packages/flasher/src/dfu.ts` implements DfuSe (AN3156, behaves like dfu-util); the
      WebUSB side is `webusb-dfu.ts`.
    - The board id is read from ArduPilot's app descriptor in the image (`appdesc.ts`).
    - It reboots into DFU with `MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN` 6, then 42/24/71/99, as
      Mission Planner does.
    - Every byte is read back to verify.
  - **ESP32 / ESP32-S3 ROM serial loader (`.bin`):** `packages/flasher/src/esp/`, esptool's
    protocol, ROM only (no RAM stub): DTR/RTS reset, compressed writes, MD5 verify.
  - Board detection, and a catalogue of 440 boards with `.apj` and `_with_bl.hex` download links.
- **Logs:**
  - MAVLink log list and download (`packages/vehicle/src/logs.ts`): a whole-log request, a
    bitmap of 90-byte blocks, immediate re-requests of gaps, an adaptive stall timeout, then
    `LOG_REQUEST_END`. Erase is also supported.
  - Review (`components/logs/`): parsing runs in `worker/dflog.worker.ts`. Plots use uPlot,
    stacked one panel per unit, because dual y-axes are deliberately avoided.
  - Series colours come from the dataviz reference palette, validated against this app's
    surfaces (`logs/plotting.ts`), and follow the series rather than its position.
- **DroneCAN:** via MAVLink CAN forwarding. Node list, node parameters (write/save/restart),
  firmware update by serving `file.Read`, node log messages.

## Status: what's missing (roughly by priority)

- **Logs, still missing:** tlog recording and replay, MAVFTP download from `@SYS`/`APM/LOGS`,
  automatic log analysis (MP's "Auto Analysis"), comparing a log's parameters with the
  vehicle's, and tables of raw messages.
- **Planning extras:** geofence and rally editing (the protocol client already supports
  mission types 1 and 2), survey/grid, terrain-height checks, mission shown on the Flight
  Data map.
- **Tauri desktop build:** native serial/UDP/TCP, direct firmware downloads (no CORS).
- **Other MP screens not ported:** OSD, gimbal/mount, ADS-B, RTK/GPS inject (NTRIP),
  SiK radio configuration, MAVLink inspector/terminal, MAVFTP file browser,
  CubeID, compass-motor calibration, FFT setup, helicopter setup, antenna tracker, plane and
  rover tuning screens, user-defined parameter lists.
- **Actions not ported from MP:** resume mission, set loiter radius, mount mode, raw sensor view.
- **Protocol features:** MAVLink 2 signing (signed frames are accepted, but signatures are not
  verified or produced), external-flash (`extf`) images, DroneCAN over CAN FD and SLCAN,
  DroneCAN dynamic node allocation, multiple vehicles on one link.
- **Translations:** other languages than English and Polish. Still English in every language: parameter docs and
  ArduPilot's messages (they come from ArduPilot), mission command names, firmware flashing logs and rarer errors.

## Known limitations

- **WebSerial/WebUSB only work in Chromium browsers** (Chrome, Edge, Opera). Firefox and
  Safari can only connect through `ws-bridge`.
- **firmware.ardupilot.org sends no CORS headers**, so the browser cannot download firmware or
  the manifest. The Firmware screen shows the exact download link and the user opens the file.
  The catalogue is a build-time snapshot, but the "stable/beta/latest" URLs always point to
  the current builds.
- **Parameter docs are version-matched only for official releases** (`versioned/<Vehicle>/stable-x.y.z`).
  Beta/dev firmware falls back to master docs, where renamed parameters show without
  descriptions.
- **Joystick control needs a visible page:** it is released when the tab is hidden or the window
  minimised. It has not been tried with a real device or aircraft. Through `ws-bridge --serial`, the
  app can't see the bridge's own write queue, so only `RADIO_STATUS` shows a busy radio there. A
  wireless gamepad that dies while its USB dongle stays plugged in may keep reporting its last
  position; the browser gives no way to tell.
- **Slow telemetry radios:** parameter loads over MAVFTP take about 10 s at 2 KB/s. DroneCAN
  forwarding needs the autopilot's USB, since a radio link is far too slow.
- **The autopilot's own DroneCAN node** can't answer GetNodeInfo through MAVLink forwarding, so
  it shows "no reply".
- **Real-hardware coverage:** tested read-only against ArduCopter 4.7.1 (Here4FC) over a serial
  radio link: connect, parameters (write + restore of one parameter), flight data, setup
  pages, tuning calculator, firmware detection, DroneCAN listing, mission read.
  **Not yet exercised on real hardware:** alerts and voice callouts (SITL ArduPlane 4.7.3 only), log list/download, any flashing (serial bootloader, STM32 DFU, ESP32), calibrations, motor test, ESC calibration,
  mission upload, DroneCAN parameter writes and updates, live sensor readings. These are
  covered only by the simulators.
- **Bundle size:** MapLibre adds about 285 KB gzipped (lazy-loaded with the map screens). The
  firmware catalogue is about 185 KB gzipped (loaded only on Firmware/DroneCAN).
- **Flashing platform notes:**
  - **STM32 DFU:** on Linux the DFU device needs a udev rule (`TAG+="uaccess"` for 0483:df11;
    the Firmware screen shows it). On Windows it needs the WinUSB driver (Zadig).
  - **ESP32 through `ws-bridge --serial`:** DTR/RTS are set by a small python3 helper (Node has
    no ioctl), and the baud rate is changed with `stty`. Over `--tcp`/`--udp` these control
    messages are ignored.
  - **ESP32 without a RAM stub:** the ROM loader only, so it is slower than esptool's default and
    the flash size is not auto-detected (the ROM is told the next power of two ≥ 4 MB that holds
    the images).
- **Map tiles** (Esri World Imagery, OpenStreetMap) are cached as viewed only. Bulk
  "download area for offline" is deliberately absent (the OSM tile policy forbids it).
