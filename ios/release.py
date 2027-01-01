#!/usr/bin/env python3
"""Preview or publish the next iOS TestFlight tag from the current main commit."""
import argparse
import re
import subprocess
from pathlib import Path

PREFIX = "ios-v1.0."


def version(tag):
    if not re.fullmatch(re.escape(PREFIX) + r"[1-9][0-9]*", tag):
        raise ValueError(f"Expected {PREFIX}<positive integer>, got {tag!r}")
    return tag[len("ios-v"):]


def next_tag(tags):
    patches = [int(version(tag).split(".")[-1]) for tag in tags]
    return PREFIX + str(max(patches, default=0) + 1)


def git(*args):
    return subprocess.check_output(
        ["git", *args], cwd=Path(__file__).resolve().parent.parent, text=True
    ).strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--push", action="store_true", help="Push the tag to origin and start TestFlight")
    args = parser.parse_args()
    remote = git(
        "ls-remote", "--refs", "origin", "refs/heads/main", "refs/tags/" + PREFIX + "*"
    )
    refs = {ref: sha for sha, ref in (line.split() for line in remote.splitlines())}
    commit = refs["refs/heads/main"]
    tag = next_tag(ref[len("refs/tags/"):] for ref in refs if ref.startswith("refs/tags/"))
    print(f"{tag} -> TestFlight {version(tag)} (origin/main {commit})", flush=True)
    if args.push:
        if git("status", "--porcelain") or git("rev-parse", "HEAD") != commit:
            raise SystemExit("Release requires a clean checkout at origin/main.")
        # No force and no local tag left behind if another release wins the race.
        git("push", "--no-follow-tags", "origin", f"{commit}:refs/tags/{tag}")


if __name__ == "__main__":
    main()
