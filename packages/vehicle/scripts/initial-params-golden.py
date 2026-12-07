"""Golden values for tuning.ts from Mission Planner's own code.

Extracts RoundTo() and calc_values() verbatim from ConfigInitialParams.cs, compiles them with
Mono and prints the results for a grid of inputs:

    python3 packages/vehicle/scripts/initial-params-golden.py /path/to/MissionPlanner \
        > packages/vehicle/test/fixtures/initial-params-golden.json

Needs mono + mcs.
"""
import re, subprocess, sys, tempfile, os

mp = sys.argv[1]
src = open(os.path.join(mp, 'GCSViews/ConfigurationView/ConfigInitialParams.cs')).read()
fields = re.search(r'(static double prop_size;.*?static double mot_bat_volt_min;)', src, re.S).group(1)
roundto = re.search(r'(static double RoundTo\(double value, int precision\).*?\n        \})', src, re.S).group(1)
calc = re.search(r'(static void calc_values\(\).*?\n        \})', src, re.S).group(1)
names = ['acro_yaw_p', 'atc_accel_p_max', 'atc_accel_r_max', 'atc_accel_y_max', 'ins_gyro_filter', 'atc_rat_pit_fltd',
         'atc_rat_pit_flte', 'atc_rat_pit_fltt', 'atc_rat_rll_fltd', 'atc_rat_rll_flte', 'atc_rat_rll_fltt', 'atc_rat_yaw_fltd',
         'atc_rat_yaw_flte', 'atc_rat_yaw_fltt', 'atc_thr_mix_man', 'ins_accel_filter', 'mot_thst_expo', 'mot_thst_hover',
         'batt_arm_volt', 'batt_crt_volt', 'batt_low_volt', 'mot_bat_volt_max', 'mot_bat_volt_min']
fmt = ','.join('{%d:R}' % (i + 4) for i in range(len(names)))
prog = f'''using System; using System.Globalization; using System.Collections.Generic;
class P {{
{fields}
{roundto}
{calc}
  static void Main() {{
    var inv = CultureInfo.InvariantCulture; var o = new List<string>();
    double[][] batts = {{ new double[]{{4.2,3.3}}, new double[]{{4.35,3.3}}, new double[]{{4.1,2.8}} }};
    double[] props = {{ 3, 5, 7, 9, 10, 11, 12, 13, 15, 18, 22, 28, 30 }};
    double[] cellsList = {{ 3, 4, 6, 12 }};
    foreach (var p in props) foreach (var c in cellsList) foreach (var b in batts) {{
      prop_size = p; batt_cells = c; batt_cell_max_voltage = b[0]; batt_cell_min_voltage = b[1]; calc_values();
      o.Add(string.Format(inv, "{{{{\\"in\\":[{{0}},{{1}},{{2}},{{3}}],\\"out\\":[{fmt}]}}}}", p, c, b[0], b[1], {", ".join(names)}));
    }}
    Console.WriteLine("[" + string.Join(",\\n", o) + "]");
  }}
}}'''
with tempfile.TemporaryDirectory() as d:
    open(os.path.join(d, 'calc.cs'), 'w').write(prog)
    subprocess.run(['mcs', '-out:' + os.path.join(d, 'calc.exe'), os.path.join(d, 'calc.cs')], check=True, capture_output=True)
    sys.stdout.write(subprocess.run(['mono', os.path.join(d, 'calc.exe')], check=True, capture_output=True, text=True).stdout)
