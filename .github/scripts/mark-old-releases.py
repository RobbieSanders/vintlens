#!/usr/bin/env python3
"""Adds or refreshes a GitHub [!WARNING] banner on all older Windows and Android TV releases."""
import json
import os
import re
import sys
import urllib.error
import urllib.request

START_MARKER = "<!-- vintlens-outdated-banner -->"
END_MARKER = "<!-- /vintlens-outdated-banner -->"
BANNER_RE = re.compile(
    re.escape(START_MARKER) + r".*?" + re.escape(END_MARKER) + r"\s*",
    re.DOTALL,
)


def parse_version(text: str):
    nums = [int(x) for x in re.findall(r"\d+", text)]
    return tuple(nums) if nums else (0,)


def classify(tag: str):
    if re.match(r"^android-v\d", tag):
        return "android", tag[len("android-v") :]
    if re.match(r"^desktop-v\d", tag):
        return "windows", tag[len("desktop-v") :]
    if re.match(r"^v\d", tag):
        return "windows", tag[1:]
    return None, None


def api(method: str, url: str, token: str, payload=None):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "vintlens-release-banners",
            **({"Content-Type": "application/json"} if data is not None else {}),
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_all_releases(repo: str, token: str):
    releases = []
    page = 1
    while page <= 20:
        batch = api(
            "GET",
            f"https://api.github.com/repos/{repo}/releases?per_page=100&page={page}",
            token,
        )
        if not batch:
            break
        releases.extend(batch)
        if len(batch) < 100:
            break
        page += 1
    return releases


def build_banner(platform: str, latest_tag: str, latest_ver: str, repo: str) -> str:
    if platform == "windows":
        label = "VintLens for Windows"
        url = f"https://github.com/{repo}/releases/latest"
        cta = f"Download the latest Windows version ({latest_ver})"
    else:
        label = "VintLens for Android TV"
        url = f"https://github.com/{repo}/releases/tag/{latest_tag}"
        cta = f"Download the latest Android TV version ({latest_ver})"
    return (
        f"{START_MARKER}\n"
        f"> [!WARNING]\n"
        f"> **This is an older version of {label}.**\n"
        f"> **[{cta}]({url})**\n"
        f"{END_MARKER}\n\n"
    )


def strip_banner(body: str) -> str:
    return BANNER_RE.sub("", body or "").lstrip("\r\n")


def main() -> int:
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    repo = os.environ.get("GH_REPO") or os.environ.get("GITHUB_REPOSITORY")
    if not token or not repo:
        print("Missing GH_TOKEN/GITHUB_TOKEN or GH_REPO/GITHUB_REPOSITORY", file=sys.stderr)
        return 1

    releases = fetch_all_releases(repo, token)
    grouped = {"windows": [], "android": []}
    for rel in releases:
        if rel.get("draft"):
            continue
        tag = rel.get("tag_name") or ""
        platform, ver = classify(tag)
        if platform:
            grouped[platform].append((parse_version(ver), ver, tag, rel))

    updated = 0
    for platform, items in grouped.items():
        if not items:
            continue
        items.sort(key=lambda x: (x[0], x[3].get("published_at") or ""), reverse=True)
        _, latest_ver, latest_tag, _ = items[0]
        print(f"Latest {platform}: {latest_tag} ({latest_ver}) across {len(items)} release(s)")

        for idx, (_, ver, tag, rel) in enumerate(items):
            current_body = rel.get("body") or ""
            clean_body = strip_banner(current_body)
            if idx == 0:
                desired_body = clean_body
            else:
                desired_body = build_banner(platform, latest_tag, latest_ver, repo) + clean_body

            if desired_body == current_body:
                continue

            try:
                api(
                    "PATCH",
                    f"https://api.github.com/repos/{repo}/releases/{rel['id']}",
                    token,
                    {"body": desired_body},
                )
                updated += 1
                action = "Cleared banner on latest" if idx == 0 else "Updated banner on"
                print(f"  {action} {tag}")
            except urllib.error.HTTPError as e:
                print(f"  Failed to update {tag}: HTTP {e.code}", file=sys.stderr)

    print(f"Done. Updated {updated} release(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
