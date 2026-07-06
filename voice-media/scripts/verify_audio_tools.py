from __future__ import annotations

import subprocess
import sys
from pathlib import Path


def run_version(command: list[str]) -> str:
    output = subprocess.check_output(command, text=True, stderr=subprocess.STDOUT)
    return output.splitlines()[0]


def main() -> None:
    print(f"python={sys.executable}")
    env_root = Path(sys.executable).resolve().parent
    bin_dir = env_root / "Library" / "bin"
    print(f"conda_bin={bin_dir}")
    for tool in ("sox", "ffmpeg"):
        expected = bin_dir / f"{tool}.exe"
        where = subprocess.check_output(["where.exe", tool], text=True, stderr=subprocess.STDOUT).splitlines()
        print(f"{tool}.expected={expected if expected.exists() else 'missing'}")
        print(f"{tool}.where={where[0] if where else 'not found'}")
    print(run_version(["sox", "--version"]))
    print(run_version(["ffmpeg", "-version"]))
    import sox  # noqa: F401
    print("python_sox_wrapper=ok")


if __name__ == "__main__":
    main()
