"""Runs one job inside the work container and keeps its files in /jobs/<id>.

The connector creates /jobs/<id>/meta.json, then starts this script detached with
`docker exec -d`. The command runs in its own session (its pid is the process
group to signal), stdout and stderr go to `out`, and meta.json gets the pid, then
the exit code. When `out` grows past 50 MB only its tail is kept; `base` in
meta.json is the absolute offset of the file's first byte.
"""
import json
import os
import subprocess
import sys
import time

CAP = int(os.environ.get("AGENTSPACE_OUTPUT_CAP", 50 * 1024 * 1024))
KEEP = CAP // 2


def main() -> None:
    job_dir, cwd, command = sys.argv[1], sys.argv[2], sys.argv[3]
    meta_path = os.path.join(job_dir, "meta.json")
    out_path = os.path.join(job_dir, "out")
    with open(meta_path) as f:
        meta = json.load(f)

    def save(**changes):
        meta.update(changes)
        tmp = meta_path + ".tmp"
        with open(tmp, "w") as f:
            json.dump(meta, f)
        os.replace(tmp, meta_path)

    out = open(out_path, "wb")
    try:
        proc = subprocess.Popen(
            ["bash", "-c", command],
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    except (FileNotFoundError, NotADirectoryError, PermissionError) as error:
        out.write(f"cannot start in {cwd}: {error}\n".encode())
        out.close()
        save(status="exited", exitCode=127, finishedAt=int(time.time() * 1000))
        return

    save(status="running", pid=proc.pid)
    base = 0
    size = 0
    while True:
        chunk = proc.stdout.read1(65536)
        if not chunk:
            break
        out.write(chunk)
        out.flush()
        size += len(chunk)
        if size > CAP:
            out.close()
            with open(out_path, "rb") as f:
                f.seek(size - KEEP)
                tail = f.read()
            tmp = out_path + ".tmp"
            with open(tmp, "wb") as f:
                f.write(tail)
            os.replace(tmp, out_path)
            base += size - len(tail)
            size = len(tail)
            save(base=base)
            out = open(out_path, "ab")
    out.close()
    code = proc.wait()
    killed = os.path.exists(os.path.join(job_dir, "kill"))
    save(status="killed" if killed else "exited", exitCode=code, finishedAt=int(time.time() * 1000))


if __name__ == "__main__":
    main()
