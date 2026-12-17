#!/usr/bin/env python3
"""Install the GitHub issues and pull request panel as a Herdr app mod."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from install_lib import main


if __name__ == "__main__":
    raise SystemExit(main(["herdr-app-gh"]))
