import shutil
import subprocess
import unittest
from pathlib import Path


@unittest.skipUnless(shutil.which("bash"), "Bash is required")
class LauncherLogDirectoryTests(unittest.TestCase):
    def test_default_and_configured_log_directories(self):
        launcher = Path(__file__).resolve().parents[2] / "scripts" / "start.sh"
        assignment = next(line for line in launcher.read_text(encoding="utf-8").splitlines() if line.startswith("LOG_DIR="))
        command = f'STATE_DIR="/tmp/holmes-ui"\n{assignment}\nprintf "%s" "$LOG_DIR"\n'
        default = subprocess.run(["bash", "-s"], input=("unset HOLMES_UI_LOG_DIR\n" + command).encode(), capture_output=True, check=True)
        self.assertEqual(default.stdout.decode(), "/tmp/holmes-ui/logs")
        empty = subprocess.run(["bash", "-s"], input=('HOLMES_UI_LOG_DIR=""\n' + command).encode(), capture_output=True, check=True)
        self.assertEqual(empty.stdout.decode(), "/tmp/holmes-ui/logs")
        custom = subprocess.run(["bash", "-s"], input=('HOLMES_UI_LOG_DIR="/tmp/custom log directory"\n' + command).encode(), capture_output=True, check=True)
        self.assertEqual(custom.stdout.decode(), "/tmp/custom log directory")