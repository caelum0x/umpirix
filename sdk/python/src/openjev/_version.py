"""Installed SDK version."""

from importlib.metadata import PackageNotFoundError, version

# Distributed on PyPI as "umpirix-client" (renamed from "openjev-client"; the
# plain "openjev"/"umpirix" names belong to, or were historically associated
# with, unrelated projects); the importable module stays "openjev" for
# compatibility. Try the current distribution name first, then fall back for
# editable/legacy installs that may still register under an older
# distribution name.
for _dist_name in ("umpirix-client", "openjev-client", "openjev"):
    try:
        __version__ = version(_dist_name)
        break
    except PackageNotFoundError:
        continue
else:
    __version__ = "0.0.0"
