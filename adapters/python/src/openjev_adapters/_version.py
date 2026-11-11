"""Installed package version."""

from importlib.metadata import PackageNotFoundError, version

# Distributed on PyPI as "umpirix-adapters" (renamed from "openjev-adapters").
for _dist_name in ("umpirix-adapters", "openjev-adapters"):
    try:
        __version__ = version(_dist_name)
        break
    except PackageNotFoundError:
        continue
else:
    __version__ = "0.0.0"
