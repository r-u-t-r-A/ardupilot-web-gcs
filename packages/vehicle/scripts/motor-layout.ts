/**
 * Writes src/motor-layout.json from the output of ArduPilot's AP_Motors_test example, which
 * prints every multicopter frame (class/type) with its motors' numbers, test order, spin
 * direction and roll/pitch factors. Mission Planner ships the same data as APMotorLayout.json.
 *
 * In an ArduPilot checkout:
 *   ./waf configure --board linux && ./waf build --target examples/AP_Motors_test
 *   ./build/linux/examples/AP_Motors_test p > layout.txt
 * then:
 *   npx tsx packages/vehicle/scripts/motor-layout.ts layout.txt
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = 'AP_Motors library test ver 1.2';
const text = readFileSync(process.argv[2], 'utf8');
// The program logs a warning or two before the JSON
const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
if (json.Version !== VERSION) throw new Error(`unexpected generator version "${json.Version}" (expected "${VERSION}")`);
const dest = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'motor-layout.json');
// One layout per line keeps diffs readable when ArduPilot adds or changes a frame
writeFileSync(dest, `{"Version":${JSON.stringify(json.Version)},"layouts":[\n${json.layouts.map((l: unknown) => JSON.stringify(l)).join(',\n')}\n]}\n`);
console.log(`${json.layouts.length} layouts`);
