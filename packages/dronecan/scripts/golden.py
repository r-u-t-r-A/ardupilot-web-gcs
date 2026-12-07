"""Golden vectors from pydronecan (the DroneCAN reference implementation).

    python3 -m venv venv && venv/bin/pip install dronecan
    venv/bin/python packages/dronecan/scripts/golden.py > packages/dronecan/test/golden.json
"""
import json
import dronecan
from dronecan import uavcan
from dronecan.transport import Transfer

def frames(payload, src, dst=None, tid=0, request=None, prio=30):
    service = dst is not None
    t = Transfer(payload=payload, source_node_id=src, dest_node_id=dst if service else None, transfer_id=tid,
                 transfer_priority=prio, request_not_response=bool(request), service_not_message=service)
    return [{"id": f.message_id, "data": list(bytes(f.bytes))} for f in t.to_frames()]

cases = []
def case(name, kind, msg, value, **kw):
    cases.append({"name": name, "type": kind, "value": value, "frames": frames(msg, **kw)})

P = uavcan.protocol
case("NodeStatus", "NodeStatus",
     P.NodeStatus(uptime_sec=123456, health=1, mode=2, sub_mode=5, vendor_specific_status_code=0xBEEF),
     {"uptime_sec": 123456, "health": 1, "mode": 2, "sub_mode": 5, "vendor_specific_status_code": 0xBEEF}, src=42, tid=7)

info = P.GetNodeInfo.Response(
    status=P.NodeStatus(uptime_sec=77, health=0, mode=0, sub_mode=0, vendor_specific_status_code=0),
    software_version=P.SoftwareVersion(major=1, minor=4, optional_field_flags=3, vcs_commit=0x1234abcd, image_crc=0x0102030405060708),
    hardware_version=P.HardwareVersion(major=2, minor=1, unique_id=list(range(16)), certificate_of_authenticity=[9, 8, 7]),
    name="org.ardupilot.mock_gps")
case("GetNodeInfo.res", "GetNodeInfo.res", info, {
    "status": {"uptime_sec": 77, "health": 0, "mode": 0, "sub_mode": 0, "vendor_specific_status_code": 0},
    "software_version": {"major": 1, "minor": 4, "optional_field_flags": 3, "vcs_commit": 0x1234abcd, "image_crc": "0x0102030405060708"},
    "hardware_version": {"major": 2, "minor": 1, "unique_id": list(range(16)), "certificate_of_authenticity": [9, 8, 7]},
    "name": "org.ardupilot.mock_gps"}, src=125, dst=127, tid=3, request=False)

case("GetNodeInfo.req", "GetNodeInfo.req", P.GetNodeInfo.Request(), {}, src=127, dst=125, tid=4, request=True)

case("GetSet.req.index", "GetSet.req", P.param.GetSet.Request(index=5),
     {"index": 5, "value": {"kind": "empty"}, "name": ""}, src=127, dst=125, tid=9, request=True)
case("GetSet.req.set.real", "GetSet.req",
     P.param.GetSet.Request(index=0, value=P.param.Value(real_value=1.5), name="GPS_TYPE_RATE"),
     {"index": 0, "value": {"kind": "real", "value": 1.5}, "name": "GPS_TYPE_RATE"}, src=127, dst=125, tid=10, request=True)
case("GetSet.res.int", "GetSet.res",
     P.param.GetSet.Response(value=P.param.Value(integer_value=-42), default_value=P.param.Value(integer_value=10),
                             max_value=P.param.NumericValue(integer_value=1000), min_value=P.param.NumericValue(integer_value=-1000), name="CAN_NODE"),
     {"value": {"kind": "int", "value": "-42"}, "default_value": {"kind": "int", "value": "10"},
      "max_value": {"kind": "int", "value": "1000"}, "min_value": {"kind": "int", "value": "-1000"}, "name": "CAN_NODE"},
     src=125, dst=127, tid=11, request=False)
case("GetSet.res.string", "GetSet.res",
     P.param.GetSet.Response(value=P.param.Value(string_value="hello"), default_value=P.param.Value(boolean_value=1),
                             max_value=P.param.NumericValue(), min_value=P.param.NumericValue(real_value=0.25), name="S"),
     {"value": {"kind": "string", "value": "hello"}, "default_value": {"kind": "bool", "value": 1},
      "max_value": {"kind": "empty"}, "min_value": {"kind": "real", "value": 0.25}, "name": "S"},
     src=125, dst=127, tid=12, request=False)
case("GetSet.res.end", "GetSet.res", P.param.GetSet.Response(),
     {"value": {"kind": "empty"}, "default_value": {"kind": "empty"}, "max_value": {"kind": "empty"}, "min_value": {"kind": "empty"}, "name": ""},
     src=125, dst=127, tid=13, request=False)

case("ExecuteOpcode.req", "ExecuteOpcode.req", P.param.ExecuteOpcode.Request(opcode=0, argument=0),
     {"opcode": 0, "argument": "0"}, src=126, dst=121, tid=1, request=True)
case("ExecuteOpcode.res", "ExecuteOpcode.res", P.param.ExecuteOpcode.Response(argument=0, ok=1),
     {"argument": "0", "ok": True}, src=121, dst=126, tid=1, request=False)
case("RestartNode.req", "RestartNode.req", P.RestartNode.Request(magic_number=0xACCE551B1E),
     {"magic_number": "0xACCE551B1E"}, src=127, dst=125, tid=2, request=True)
case("BeginFirmwareUpdate.req", "BeginFirmwareUpdate.req",
     P.file.BeginFirmwareUpdate.Request(source_node_id=127, image_file_remote_path=P.file.Path(path="fw.bin")),
     {"source_node_id": 127, "path": "fw.bin"}, src=127, dst=125, tid=5, request=True)
case("BeginFirmwareUpdate.res", "BeginFirmwareUpdate.res",
     P.file.BeginFirmwareUpdate.Response(error=0, optional_error_message=""), {"error": 0, "optional_error_message": ""},
     src=125, dst=127, tid=5, request=False)
case("Read.req", "Read.req", P.file.Read.Request(offset=0x123456789A, path=P.file.Path(path="fw.bin")),
     {"offset": "0x123456789A", "path": "fw.bin"}, src=125, dst=127, tid=17, request=True)
data = [(i * 31 + 7) & 0xFF for i in range(256)]
case("Read.res.full", "Read.res", P.file.Read.Response(error=P.file.Error(value=0), data=data),
     {"error": 0, "data": data}, src=127, dst=125, tid=17, request=False)
case("Read.res.short", "Read.res", P.file.Read.Response(error=P.file.Error(value=0), data=[1, 2, 3]),
     {"error": 0, "data": [1, 2, 3]}, src=127, dst=125, tid=18, request=False)
case("LogMessage", "LogMessage",
     P.debug.LogMessage(level=P.debug.LogLevel(value=2), source="GPS", text="Fix lost"),
     {"level": 2, "source": "GPS", "text": "Fix lost"}, src=125, tid=6)

print(json.dumps(cases, indent=1))
