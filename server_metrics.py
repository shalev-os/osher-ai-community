"""Fixed, local read-only host metrics; no identifying or per-process data."""
import math
import os
from pathlib import Path
import re

_LOAD = Path("/proc/loadavg")
_MEMORY = Path("/proc/meminfo")
_MEMORY_LINE = re.compile(r"^(MemTotal|MemAvailable):\s+([0-9]{1,15})\s+kB\s*$")


def _read(path):
    try:
        with path.open(encoding="ascii") as stream:
            return stream.read(8192)
    except (OSError, UnicodeError):
        return ""


def snapshot():
    """Host metrics, not service quota; missing/invalid values are None."""
    load = None
    fields = _read(_LOAD).split()
    if fields and re.fullmatch(r"[0-9]{1,8}(?:\.[0-9]{1,8})?", fields[0]):
        parsed = float(fields[0])
        if math.isfinite(parsed):
            load = round(parsed, 1)
    mem = {}
    for line in _read(_MEMORY).splitlines():
        match = _MEMORY_LINE.fullmatch(line)
        if match:
            mem[match[1]] = int(match[2])
    total = mem.get("MemTotal")
    available = mem.get("MemAvailable")
    if not total or available is None or available > total:
        total = available = None
    return {
        "host_load_1m": load,
        "host_memory_total_mib": None if total is None else round(total / (64 * 1024)) * 64,
        "host_memory_available_mib": None if available is None else round(available / (64 * 1024)) * 64,
        "host_logical_cpus": os.cpu_count(),
    }
