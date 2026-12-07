# copter-sitl.bin, copter-sitl.expected.json

From Mission Planner's test data (`MissionPlannerTests/TestData`, GPLv3): a DataFlash log
written by ArduCopter SITL 4.7.0-dev, trimmed to 88 kB. Every FMT, FMTU, UNIT, MULT, PARM, MSG,
VER, MODE, EV, ERR and ORGN message is kept, plus a sample of GPS, ATT, IMU, BARO, BAT, POWR,
MAG and RATE messages.

The JSON is what pymavlink's `DFReader` decodes from that log: the count of each message type,
and every field of the first and last message of each type. `test/dflog.test.ts` checks the
parser against it.
