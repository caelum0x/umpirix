"""Installed SDK version."""

from importlib.metadata import PackageNotFoundError, version

# Distributed on PyPI as "openjev-client" (the plain "openjev" name belongs to an
# unrelated project); the importable module stays "openjev". Try the real
# distribution name first, then fall back for editable/legacy installs that may
# still register under the old "openjev" distribution name.
try:
    __version__ = version("openjev-client")
except PackageNotFoundError:
    __version__ = version("openjev")
