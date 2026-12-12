"""Protocol v1 message validation. Mirrors packages/protocol/src/validate.ts (same rules, same messages)."""

from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import re
import time
from dataclasses import dataclass
from typing import Any, Literal, TypeGuard

ID_RE = re.compile(r"^[A-Za-z0-9_\-:.]{1,64}$")
NAME_RE = re.compile(r"^[A-Za-z0-9_\-:.]{1,128}$")
PROTOCOL_VERSION = 1

JsonObject = dict[str, Any]


class ProtocolError(Exception):
    """A request-level error, returned as an error envelope with an HTTP status."""

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        retryable: bool = False,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.retryable = retryable
        self.headers = headers or {}

    def envelope(self) -> JsonObject:
        return {"error": {"code": self.code, "message": self.message, "retryable": self.retryable}}


def is_valid_id(v: Any) -> bool:
    return isinstance(v, str) and ID_RE.match(v) is not None


def is_valid_name(v: Any) -> bool:
    return isinstance(v, str) and NAME_RE.match(v) is not None


def _is_int(v: Any, minimum: int = 0) -> TypeGuard[int]:
    return isinstance(v, int) and not isinstance(v, bool) and v >= minimum and v <= 2**53


def is_json_value(value: Any, max_depth: int = 32) -> bool:
    def visit(v: Any, depth: int) -> bool:
        if depth > max_depth:
            return False
        if v is None or isinstance(v, (str, bool)):
            return True
        if isinstance(v, int):
            return True
        if isinstance(v, float):
            return math.isfinite(v)
        if isinstance(v, list):
            return all(visit(x, depth + 1) for x in v)
        if isinstance(v, dict):
            return all(isinstance(k, str) for k in v) and all(visit(x, depth + 1) for x in v.values())
        return False

    return visit(value, 0)


def record_data_problem(value: Any, max_depth: int = 32) -> str | None:
    if not isinstance(value, dict):
        return "must be a JSON object"
    for key in value:
        if key == "id":
            return 'field "id" is reserved'
        if isinstance(key, str) and key.startswith("_os"):
            return f'field "{key}" uses the reserved prefix "_os"'
    if not is_json_value(value, max_depth):
        return "must contain only JSON values within the depth limit"
    return None


@dataclass(frozen=True)
class Operation:
    op_id: str
    scope: str
    entity: str
    record_id: str
    kind: Literal["create", "update", "delete"]
    base_version: int | None
    #: create: full data; update: changes; delete: None
    payload: JsonObject | None
    raw: JsonObject

    def request_hash(self) -> bytes:
        canonical = {k: v for k, v in self.raw.items() if k != "clientTime"}
        return hashlib.sha256(canonical_json(canonical).encode()).digest()


@dataclass(frozen=True)
class PushRequest:
    client_schema_version: int
    operations: list[Operation]
    telemetry: JsonObject | None


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _validate_op(raw: Any, i: int, max_depth: int) -> Operation:
    at = f"operations[{i}]"

    def bad(msg: str) -> ProtocolError:
        return ProtocolError(400, "MALFORMED_REQUEST", f"{at}.{msg}")

    if not isinstance(raw, dict):
        raise ProtocolError(400, "MALFORMED_REQUEST", f"{at} must be an object")
    if not is_valid_id(raw.get("opId")):
        raise bad("opId is invalid")
    if not is_valid_name(raw.get("scope")):
        raise bad("scope is invalid")
    if not is_valid_name(raw.get("entity")):
        raise bad("entity is invalid")
    if not is_valid_id(raw.get("recordId")):
        raise bad("recordId is invalid")
    if "clientTime" in raw and not isinstance(raw["clientTime"], str):
        raise bad("clientTime is invalid")
    kind = raw.get("kind")
    base = raw.get("baseVersion")
    payload: JsonObject | None
    if kind == "create":
        if base is not None:
            raise bad("baseVersion must be null for create")
        problem = record_data_problem(raw.get("data"), max_depth)
        if problem:
            raise bad(f"data {problem}")
        payload = raw["data"]
    elif kind == "update":
        if not _is_int(base):
            raise bad("baseVersion must be an integer >= 0")
        problem = record_data_problem(raw.get("changes"), max_depth)
        if problem:
            raise bad(f"changes {problem}")
        if not raw["changes"]:
            raise bad("changes must not be empty")
        payload = raw["changes"]
    elif kind == "delete":
        if not _is_int(base):
            raise bad("baseVersion must be an integer >= 0")
        payload = None
    else:
        raise bad("kind must be create, update or delete")
    return Operation(
        op_id=raw["opId"],
        scope=raw["scope"],
        entity=raw["entity"],
        record_id=raw["recordId"],
        kind=kind,
        base_version=base,
        payload=payload,
        raw=raw,
    )


def parse_push_request(raw: Any, max_operations: int, max_depth: int) -> PushRequest:
    if not isinstance(raw, dict):
        raise ProtocolError(400, "MALFORMED_REQUEST", "body must be an object")
    csv = raw.get("clientSchemaVersion")
    if not _is_int(csv):
        raise ProtocolError(400, "MALFORMED_REQUEST", "clientSchemaVersion must be an integer")
    ops = raw.get("operations")
    if not isinstance(ops, list):
        raise ProtocolError(400, "MALFORMED_REQUEST", "operations must be an array")
    if not ops:
        raise ProtocolError(400, "MALFORMED_REQUEST", "operations must not be empty")
    if len(ops) > max_operations:
        raise ProtocolError(413, "PAYLOAD_TOO_LARGE", f"at most {max_operations} operations per push")
    telemetry = raw.get("telemetry")
    if telemetry is not None and not isinstance(telemetry, dict):
        raise ProtocolError(400, "MALFORMED_REQUEST", "telemetry must be an object")
    return PushRequest(
        client_schema_version=csv,
        operations=[_validate_op(o, i, max_depth) for i, o in enumerate(ops)],
        telemetry=telemetry,
    )


# ---------------------------------------------------------------- cursors


def encode_cursor(seq: int) -> str:
    raw = json.dumps({"v": 1, "s": str(seq)}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def decode_cursor(cursor: str) -> int:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        parsed = json.loads(base64.urlsafe_b64decode(padded.encode()))
        s = parsed["s"]
        if parsed.get("v") != 1 or not isinstance(s, str) or not re.fullmatch(r"0|[1-9][0-9]{0,18}", s):
            raise ValueError("bad cursor")
        return int(s)
    except (ValueError, KeyError, TypeError, RecursionError) as exc:
        raise ProtocolError(400, "INVALID_CURSOR", "Malformed cursor") from exc


# ---------------------------------------------------------------- ids

_last_ms = -1
_counter = 0


def uuid7() -> str:
    """RFC 9562 UUIDv7, monotonic within this process."""
    global _last_ms, _counter
    ms = time.time_ns() // 1_000_000
    if ms <= _last_ms:
        _counter += 1
        if _counter > 0xFFF:
            _last_ms += 1
            _counter = 0
        ms = _last_ms
    else:
        _last_ms = ms
        _counter = int.from_bytes(os.urandom(2), "big") & 0x7FF
    rand = int.from_bytes(os.urandom(8), "big")
    value = (ms & ((1 << 48) - 1)) << 80
    value |= 0x7 << 76
    value |= (_counter & 0xFFF) << 64
    value |= 0b10 << 62
    value |= rand & ((1 << 62) - 1)
    h = f"{value:032x}"
    return f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}"
