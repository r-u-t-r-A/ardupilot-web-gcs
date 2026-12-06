/**
 * Cut an apm.pdef.xml down to the parameters the mock vehicle has (e2e fixture).
 *   curl -o /tmp/pdef.xml https://autotest.ardupilot.org/Parameters/versioned/Copter/stable-4.6.0/apm.pdef.xml
 *   npx tsx packages/param-meta/scripts/excerpt.ts /tmp/pdef.xml > e2e/fixtures/copter-4.6.0-mock.pdef.xml
 */
import { readFileSync } from 'node:fs';
import { copterParams } from '../../../tools/mock-vehicle/src/params.ts';

const names = new Set(copterParams().map((p) => p.name));
const xml = readFileSync(process.argv[2], 'utf8');
const keep: string[] = [];
for (const m of xml.matchAll(/<param\b[^>]*?name="([^"]+)"[^>]*?(?:\/>|>[\s\S]*?<\/param>)/g)) {
  if (names.has(m[1].split(':').pop()!)) keep.push(`      ${m[0]}`);
}
process.stdout.write(`<?xml version="1.0" encoding="utf-8"?>
<!-- Excerpt of autotest.ardupilot.org/Parameters/versioned/Copter/stable-4.6.0/apm.pdef.xml:
     only the parameters tools/mock-vehicle has. Regenerate with packages/param-meta/scripts/excerpt.ts -->
<paramfile>
  <vehicles>
    <parameters name="ArduCopter">
${keep.join('\n')}
    </parameters>
  </vehicles>
</paramfile>
`);
