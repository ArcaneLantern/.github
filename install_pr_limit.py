# SPDX-License-Identifier: GPL-3.0-only
# Copyright (C) 2026 Arcane Lantern <https://github.com/ArcaneLantern>
"""Puts caller/pr-limit.yml into every public repository of the organisation, as one commit on its default branch.

  python install_pr_limit.py            says what it would do, changes nothing
  python install_pr_limit.py --write    does it
  ... --skip NAME                       leaves that repository out (may be given more than once)

Needs the GitHub command line tool (gh), signed in with the "workflow" scope. Empty and archived repositories are left out,
and so is a repository that has the same file already. Push this repository first: the callers use its main branch.
"""
import argparse
import base64
import json
import pathlib
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

ORG = "ArcaneLantern"
PATH = ".github/workflows/pr-limit.yml"
CALLER = (pathlib.Path(__file__).parent / "caller" / "pr-limit.yml").read_bytes().replace(b"\r\n", b"\n")


def gh(*args, body=None):
    r = subprocess.run(["gh", "api", *args] + (["--input", "-"] if body else []),
                       input=json.dumps(body).encode() if body else None, capture_output=True)
    return r.returncode, r.stdout.decode("utf-8"), r.stderr.decode("utf-8")


def look(repo):
    """What the repository needs: (name, branch, sha of the file there or None, what to do)."""
    name, branch = repo["name"], repo["default_branch"]
    code, _, err = gh(f"repos/{ORG}/{name}/commits/{branch}")
    if code:
        if "409" in err:
            return name, branch, None, "left out: empty"
        return name, branch, None, "FAILED: " + err.strip()
    code, out, err = gh(f"repos/{ORG}/{name}/contents/{PATH}?ref={branch}")
    if code:
        return (name, branch, None, "add") if "404" in err else (name, branch, None, "FAILED: " + err.strip())
    there = json.loads(out)
    same = base64.b64decode(there["content"]).replace(b"\r\n", b"\n") == CALLER
    return name, branch, there["sha"], "has it already" if same else "update"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--skip", action="append", default=[], metavar="NAME")
    args = ap.parse_args()
    write = args.write
    code, out, err = gh("--paginate", "--slurp", f"orgs/{ORG}/repos?type=public&per_page=100")
    if code:
        sys.exit("cannot list the repositories: " + err.strip())
    repos = [r for page in json.loads(out) for r in page if r["name"] != ".github" and not r["archived"]]
    unknown = set(args.skip) - {r["name"] for r in repos}
    if unknown:
        sys.exit("no such repository: " + ", ".join(sorted(unknown)))
    repos = [r for r in repos if r["name"] not in args.skip]
    with ThreadPoolExecutor(8) as pool:
        plan = sorted(pool.map(look, repos))
    if write and gh(f"repos/{ORG}/.github/contents/{PATH}?ref=main")[0]:
        sys.exit("ArcaneLantern/.github does not have the shared workflow on main yet: push it first. Nothing was changed.")
    failed = 0
    for name, branch, sha, what in plan:
        if write and what in ("add", "update"):
            body = {"message": "Add the organisation's pull request limit", "branch": branch,
                    "content": base64.b64encode(CALLER).decode()}
            if sha:
                body["sha"] = sha
            code, _, err = gh("-X", "PUT", f"repos/{ORG}/{name}/contents/{PATH}", body=body)
            what = "FAILED: " + err.strip() if code else "done"
        failed += what.startswith("FAILED")
        print(f"{name:28} {branch:8} {what}")
    if not write:
        print("\nNothing was changed. Run again with --write to do it.")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
