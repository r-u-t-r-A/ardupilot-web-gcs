# ArduPilot Web GCS

A browser-based ground control station for ArduPilot, in the style of Betaflight Configurator.
It connects to the flight controller directly from the browser over **WebSerial**, and later
**WebUSB** for DFU flashing. It is built as an installable PWA and, later, as a Tauri desktop app.

It started as a rewrite of [Mission Planner](https://github.com/ArduPilot/MissionPlanner). The
C# sources remain the reference for protocol behaviour. Licence: GPLv3.

## Status

- **Phase 1 (done):** link core.
  - MAVLink v1/v2 codec, generated from the ArduPilot dialect XMLs
  - Transports: WebSerial and WebSocket
  - The MAVLink link runs in a Web Worker
  - Vehicle detection, telemetry, command queue with retries, STATUSTEXT
  - Overview screen
- **Phase 2 (done):** parameters.
  - Parameters load over MAVFTP (`@PARAM/param.pck`, with defaults) and fall back to
    `PARAM_REQUEST_LIST` with re-requests of missing values.
  - Parameter docs come from autotest.ardupilot.org, matched to the firmware version and cached
    for offline use.
  - The editor has a virtualised table, search, dropdowns for value lists, bitmask checkboxes,
    range warnings, write with read-back check, and a reboot prompt.
  - `.param` files: save, and load with a compare dialog. Mission Planner, MAVProxy and QGC formats
    are supported.

- **Phase 3 (done):** flight data.
  - Canvas HUD, drawn at device resolution.
  - MapLibre map with satellite (Esri) or streets (OSM) tiles, the vehicle, home and its track.
    Tiles are cached by the service worker as they are viewed.
  - Arm/disarm with a confirm dialog and optional force arm.
  - Mode selector.
  - Pre-arm status, with failure messages and "check now".
  - Quick values: EKF and vibration with ArduPilot's thresholds, distance to home, and others.
  - RC input and servo output bars, labelled from RCMAP_*, RCn_OPTION and SERVOn_FUNCTION.

- **Phase 4 (done):** setup screens.
  - A step list that shows what still needs doing, worked out from the vehicle's parameters.
  - Frame and board orientation.
  - Accelerometer calibration: guided six-position calibration plus level calibration.
  - Onboard compass calibration: per-compass progress and fitness, accept/cancel, and compass
    chips decoded from their device IDs.
  - Radio calibration: skips channels that never moved, and stages the results for review.
  - Servo outputs, flight modes (the active slot follows the switch), failsafes, battery
    monitor (with a voltage/current calibration helper), serial ports.
  - ESC calibration (not offered for DShot ESCs).
  - Motor test, which requires confirming that the propellers are off.
  - Motor diagrams on the frame and motor test screens, drawn from ArduPilot's own frame layouts
    like the wiki's motor order diagrams: motor numbers, test letters and spin direction. Motor
    test buttons show the letter, motor number and output, and the diagram shows which motor spins.
  - Every form stages its changes in the shared write-with-read-back flow.

- **Phase 5 (in progress):** firmware flashing through the ArduPilot bootloader.
  - The board is detected from its bootloader board id, and the boot banner tells apart builds that
    share an id.
  - A bundled catalogue of 440 boards and every .apj build, generated from the 92 MB manifest
    with `npm run catalog -w @gcs/flasher`.
  - The app reboots the board into its bootloader, then identifies, erases, programs, verifies by
    CRC and reboots. It refuses firmware made for a different board before erasing anything.
  - Flashing works over WebSerial, or through ws-bridge, which reopens the serial port after reboots.
  - **First install / recovery (STM32 DFU over WebUSB):** installs a `_with_bl.hex` (bootloader
    plus firmware) through the chip's ROM DFU bootloader. A board running ArduPilot is rebooted into
    DFU over MAVLink; otherwise hold BOOT while plugging it in. Before erasing, the board id is read
    from the image's ArduPilot app descriptor and checked against the connected board, and images
    without a bootloader are refused. Every byte is read back and verified.
  - **ESP32 / ESP32-S3:** Espressif's ROM serial loader (the protocol esptool uses). It resets the
    chip into download mode with DTR/RTS, detects the chip, refuses images built for another chip,
    writes compressed at 460800 baud, verifies each image by MD5, then resets. It takes ESP-IDF build
    output (bootloader, partition table, app, `flasher_args.json`) or a merged image. ArduPilot
    publishes no ESP32 builds, so the files come from your own build.
  - Not yet: automatic download (firmware.ardupilot.org sends no CORS headers, so it's
    download-then-open in the browser; the Tauri app will fetch directly) and external-flash
    images.

- **DroneCAN tool:** reaches the devices on the autopilot's CAN bus through MAVLink CAN
  forwarding (ArduPilot 4.1+).
  - Device list with health, mode, uptime, and software and hardware versions.
  - Parameter editor with write, save to the device and restart.
  - Firmware update: the GCS serves the image over `uavcan.protocol.file.Read`, and AP_Periph
    download links come from the catalogue.
  - The DroneCAN codec is checked against golden vectors from pydronecan
    (`packages/dronecan/scripts/golden.py`).

- **Tuning (multicopter and QuadPlane):**
  - Initial parameter calculator ported from Mission Planner. It's checked against 156 cases
    produced by Mission Planner's own code compiled with Mono
    (`packages/vehicle/scripts/initial-params-golden.py`).
  - Basic tuning sliders with linked parameters.
  - Extended tuning of every PID group, with "lock pitch to roll".

- **Mission planning (Plan):**
  - Map editing: click to add, drag to move (the route follows live).
  - Mission table like Mission Planner's grid. Parameter labels per vehicle come from Mission
    Planner's `mavcmd.xml` (`packages/mission/scripts/mavcmd.ts`). Shows distances and bearings.
  - Default altitude and frame, set all altitudes.
  - Read and write over the MAVLink mission protocol (`MISSION_ITEM_INT`, item 0 = home,
    resilient to lost messages).
  - `.waypoints` read and written byte-identical to Mission Planner; `.plan` import.

- **Sensors (Setup):**
  - Rangefinder: all instances (1–9, A), live distance against min/max and orientation.
  - Airspeed: live pressure and temperature, offset calibration; handles the `ARSPD_ENABLE`
    gate.
  - Optical flow: live quality and flow, plus the EKF source settings it needs.
  - Supports 4.6 and 4.7 parameter names.

- **Alerts:** warns early about abnormal flight behaviour, on screen and by voice.
  - Throttle vs airspeed (plane): much more throttle for the same airspeed, less airspeed at the
    same throttle, or full throttle while losing height.
  - Thresholds and time windows are configurable. It does not replace ArduPilot's failsafes.

- **Voice (plane, mainly):**
  - Reads out the airspeed, and other values if you like, in the flight modes you choose
    (default: FBWA), with a more urgent warning when the airspeed gets low.
  - Says so when telemetry is lost. Can announce mode changes, arming and vehicle warnings.
  - Voice, speed, volume, units and intervals are configurable; mute is in the status bar.

- **Joystick:** control the vehicle with a gamepad, or an RC transmitter in USB joystick mode, over
  the telemetry link. See [Joystick control](#joystick-control).

- **Logs:**
  - Lists the DataFlash logs on the vehicle and downloads them over MAVLink, re-requesting lost
    blocks, with progress and an ETA. They are saved as `.bin` files.
  - Review works on downloaded or opened `.bin` logs, parsed in a Web Worker: about 50 MB per
    0.2 s, and the parser matches pymavlink on a real ArduCopter log.
  - Pick fields from a tree, or a common graph. Plots are stacked, one per unit, with a shared
    time axis, synced zoom and cursor, and flight-mode bands and events.
  - Also shows the GPS track on a map that follows the cursor, the messages, events and errors
    (each jumps the plots to that moment), and the log's parameters (saveable as `.param`).

Next: the Tauri desktop app; fences, rally points and survey grids for planning.

## Quick start

```sh
npm install
npm run dev            # http://localhost:5173 — open in Chrome or Edge
```

**USB:** plug in the autopilot, choose *Add USB / serial port…*, then *Connect*.

**SITL / network links** go through a small WebSocket bridge, because browsers cannot open
UDP/TCP sockets:

```sh
npm run bridge                              # UDP :14550 (SITL / MAVProxy --out, WiFi telemetry)
npm run bridge -- --tcp 127.0.0.1:5760      # SITL's TCP port
```

To try the alerts in ArduPlane SITL: take off, fly CRUISE or FBWB for at least 2 minutes, then set
`SIM_ENGINE_FAIL` to 4 (the throttle output, SERVO3) and `SIM_ENGINE_MUL` to 0.5. The alert comes
after about 20 seconds. Set `SIM_ENGINE_FAIL` back to 0 to recover.

Then connect to `ws://127.0.0.1:8765`.

### No hardware? Use the simulated vehicle

There is no built-in "virtual mode" like Betaflight Configurator's. Instead, `tools/mock-vehicle`
is a simulated ArduCopter (the one the tests use), and the app connects to it like a real
vehicle. Run each command in its own terminal:

```sh
npm run mock -- 5760                       # fake ArduCopter on TCP port 5760
npm run bridge -- --tcp 127.0.0.1:5760     # WebSocket ws://127.0.0.1:8765 <-> the mock
npm run dev                                # the app on http://localhost:5173
```

Open http://localhost:5173, pick **WebSocket** in the connection bar (the address is already
`ws://127.0.0.1:8765`) and press *Connect*. Every screen works:
- parameters, flight data, setup and calibrations, motor test, mission read/write, log download,
  DroneCAN and firmware flashing;
- the mock simulates the vehicle's responses. Nothing physical moves.

For example, on **Setup → Frame**, pick another frame class or type: the motor diagram previews
it straight away. On **Setup → Motor test**, tick the propellers checkbox and click a motor: the
simulated outputs respond and the diagram shows which motor spins.

The mock starts as a quad X with default parameters. It keeps the parameters you write until you
restart `npm run mock`. Restart it to start from defaults again.

### Joystick control

1. Plug in the device and press a button: browsers hide it until then. An RC transmitter must be in
   USB joystick mode.
2. On **Joystick**, pick a starting preset, or click *Detect* on a channel and move a stick or flip a
   switch. Channels that are not used stay with the RC receiver. Buttons and 2- or 3-position switches
   can also change the flight mode, arm and disarm.
3. Fix the settings the screen warns about:
   - `RC_OVERRIDE_TIME`: how long the vehicle keeps the last stick positions when they stop arriving.
     The default is 3 seconds; 0 disables joystick control and -1 never times out.
   - `FS_THR_ENABLE` (Copter, Rover) or `THR_FAILSAFE` (Plane): the RC failsafe. Without an RC
     receiver, it is what acts when joystick control stops.
4. **Remove the propellers**, press *Take control*, and check every stick direction and switch. Then
   unplug the device and hide the window, and check that the vehicle reacts as you expect.

**Keep the window visible**, ideally as a window of its own. Browsers stop reading the joystick when
the page is hidden or minimised, so the app releases control. It never takes control back by itself.
If a failsafe changed the flight mode meanwhile, select the mode again after taking control.
With an RC receiver on board, map all four sticks: while the joystick controls any channel, ArduPilot
does not notice that its receiver lost signal. A wireless gamepad that switches off may look as if its
sticks were held still, so prefer a cable.
Expect the delay of the telemetry link; for slow radios, set 10 updates per second.

### Linux

WebSerial needs permission to open the port. Add yourself to `dialout` (`uucp` on Arch), then
log out and back in.

## Layout

| Path | What |
|---|---|
| `packages/mavlink` | XML → TS generator (`npm run gen`), streaming parser, serializer, CRC |
| `packages/transport` | `Transport` interface (like MP's `ICommsSerial`): WebSerial, WebSocket |
| `packages/vehicle` | `GcsLink`: vehicle state, heartbeat, commands, parameters, MAVFTP client, `.param` files. No DOM; runs in the worker and in Node tests |
| `packages/param-meta` | `apm.pdef.xml` parser and documentation URLs |
| `packages/flasher` | .apj parser, bootloader protocol (port of Mission Planner's Uploader.cs), firmware catalogue |
| `packages/mission` | Mission items, command labels (from Mission Planner's mavcmd.xml), .waypoints/.plan files, geo helpers |
| `packages/dronecan` | DroneCAN (UAVCAN v0) bit serialization, transfers, the types the GCS needs, node and GCS logic |
| `apps/web` | Vue 3 + Pinia + vue-i18n + PWA |
| `tools/ws-bridge` | UDP/TCP ↔ WebSocket relay |
| `tools/mock-vehicle` | Fake ArduCopter (about 1000 params, MAVFTP, calibrations, motor test, packet loss options) that can reboot into a simulated ArduPilot bootloader, used by tests and for UI work |

### Why it stays responsive

MAVLink parsing and vehicle logic run in a Web Worker. The UI gets at most one state snapshot
per frame (16 ms), held in a `shallowRef`, so high telemetry rates never reach Vue's reactivity
system. All sizes are in `rem`, so OS scaling and browser zoom scale the whole UI.

## Checks

```sh
npm test            # Vitest: codec + link against the mock vehicle
npm run typecheck
npm run e2e         # Playwright, system Chrome: mock vehicle → bridge → app (1x and 2x DPI)
```

Against a real autopilot (opt-in, never run in CI). The UI talks to the board through
`ws-bridge --serial`, because WebSerial's port prompt cannot be scripted. The test never arms or
reboots, never changes the flight mode, starts no calibration and never spins motors. The one parameter it writes (`DISARM_DELAY` + 1) is
restored afterwards.

```sh
HW_SERIAL=/dev/ttyACM0 npx playwright test -c playwright.hw.config.ts
```

The bridge can also serve a serial port to browsers without WebSerial:
`npm run bridge -- --serial /dev/ttyACM0 --baud 115200` (Linux/macOS).

The generated CRC_EXTRA values and payload lengths were cross-checked against Mission Planner's
`Mavlink.cs`. All 305 ardupilotmega messages match.

## Known gaps

- Joystick control has not been tried with a real device or aircraft, and works only while the page is visible.
- MAVLink 2 signing: signed frames are accepted, but signatures are not verified or produced yet.
- Tested against the mock vehicle and one real autopilot (ArduCopter 4.7.1 over a serial radio link); the alerts and voice callouts against ArduPlane 4.7.3 SITL.
