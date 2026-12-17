#!/usr/bin/env python3
"""Install all Herdr app mods from this repo."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from install_lib import main


if __name__ == "__main__":
    raise SystemExit(main())
