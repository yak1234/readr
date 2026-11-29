import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHILD = "import lifeline, time, sys; print(lifeline.watch(), flush=True); time.sleep(30)"


def run(env_value):
    env = {"PATH": "/usr/bin:/bin"}
    if env_value:
        env["READR_LIFELINE"] = env_value
    return subprocess.Popen([sys.executable, "-c", CHILD], cwd=HERE, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)


def test_helper_stops_when_its_input_closes():
    proc = run("1")
    assert proc.stdout.readline().strip() == b"True"
    proc.stdin.close()  # Readr went away
    assert proc.wait(timeout=5) == 0


def test_helper_started_by_hand_keeps_running():
    proc = run(None)
    try:
        assert proc.stdout.readline().strip() == b"False"
        proc.stdin.close()
        try:
            proc.wait(timeout=1.5)
            raise AssertionError("it stopped though nobody asked it to watch")
        except subprocess.TimeoutExpired:
            pass
    finally:
        proc.kill()
