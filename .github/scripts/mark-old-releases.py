#!/usr/bin/env python3
"""Adds cross-platform download callouts on latest releases and [!WARNING] banners on older releases."""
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


def build_outdated_banner(platform: str, latest_tag: str, latest_ver: str, repo: str) -> str:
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


def build_latest_crosslink(platform: str, other_tag: str, other_ver: str, other_asset_url: str, repo: str) -> str:
    if not other_tag:
        return ""
    if platform == "windows":
        apk_link = (
            f"**[Direct download: `VintLens-v{other_ver}.apk`]({other_asset_url})** · "
            if other_asset_url
            else ""
        )
        return (
            f"{START_MARKER}\n"
            f"> [!TIP]\n"
            f"> **Looking for Android TV / Google TV?**\n"
            f"> {apk_link}[View Android TV release ({other_ver})](https://github.com/{repo}/releases/tag/{other_tag})\n"
            f"{END_MARKER}\n\n"
        )
    exe_name = os.path.basename(other_asset_url) if other_asset_url else f"ArgusView-Setup-{other_ver}.exe"
    exe_link = (
        f"**[Direct download: `{exe_name}`]({other_asset_url})** · "
        if other_asset_url
        else ""
    )
    return (
        f"{START_MARKER}\n"
        f"> [!TIP]\n"
        f"> **Looking for Windows 10 / 11?**\n"
        f"> {exe_link}[View Windows release ({other_ver})](https://github.com/{repo}/releases/latest)\n"
        f"{END_MARKER}\n\n"
    )


def find_primary_asset(rel: dict, suffix: str) -> str:
    for asset in rel.get("assets") or []:
        name = asset.get("name") or ""
        if name.lower().endswith(suffix):
            return asset.get("browser_download_url") or ""
    return ""


def sync_android_latest(repo: str, token: str, latest_tag: str, latest_ver: str, latest_rel: dict, all_releases: list):
    """Keeps a permanent `android-latest` release synced with `VintLens-AndroidTV.apk` for 1-click downloads."""
    asset_url = find_primary_asset(latest_rel, ".apk")
    if not asset_url:
        return
    existing = next((r for r in all_releases if r.get("tag_name") == "android-latest"), None)
    desired_title = f"VintLens for Android TV — Latest ({latest_ver})"
    desired_body = (
        f"Always points to the newest Android TV / Google TV build (**{latest_ver}**).\n\n"
        f"- **[Direct download: `VintLens-AndroidTV.apk`](https://github.com/{repo}/releases/download/android-latest/VintLens-AndroidTV.apk)**\n"
        f"- [Versioned release (`{latest_tag}`)](https://github.com/{repo}/releases/tag/{latest_tag})\n"
        f"- Looking for Windows? [Download the latest Windows installer](https://github.com/{repo}/releases/latest)\n"
    )
    if existing and existing.get("name") == desired_title and any(
        (a.get("name") == "VintLens-AndroidTV.apk") for a in (existing.get("assets") or [])
    ):
        if (existing.get("body") or "") != desired_body:
            api("PATCH", f"https://api.github.com/repos/{repo}/releases/{existing['id']}", token, {"body": desired_body})
        return

    if not existing:
        existing = api(
            "POST",
            f"https://api.github.com/repos/{repo}/releases",
            token,
            {
                "tag_name": "android-latest",
                "target_commitish": latest_rel.get("target_commitish") or "main",
                "name": desired_title,
                "body": desired_body,
                "draft": False,
                "prerelease": True,
            },
        )
    else:
        api(
            "PATCH",
            f"https://api.github.com/repos/{repo}/releases/{existing['id']}",
            token,
            {"name": desired_title, "body": desired_body, "prerelease": True},
        )
        for old_asset in existing.get("assets") or []:
            if old_asset.get("name") == "VintLens-AndroidTV.apk":
                del_req = urllib.request.Request(
                    f"https://api.github.com/repos/{repo}/releases/assets/{old_asset['id']}",
                    method="DELETE",
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Accept": "application/vnd.github+json",
                        "User-Agent": "vintlens-release-banners",
                    },
                )
                with urllib.request.urlopen(del_req, timeout=30):
                    pass

    # Download APK from versioned release and upload as permanent VintLens-AndroidTV.apk.
    dl_req = urllib.request.Request(asset_url, headers={"User-Agent": "vintlens-release-banners"})
    with urllib.request.urlopen(dl_req, timeout=180) as resp:
        apk_bytes = resp.read()
    upload_base = existing["upload_url"].split("{")[0]
    up_req = urllib.request.Request(
        f"{upload_base}?name=VintLens-AndroidTV.apk",
        data=apk_bytes,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/vnd.android.package-archive",
            "User-Agent": "vintlens-release-banners",
        },
    )
    with urllib.request.urlopen(up_req, timeout=180):
        pass
    print(f"Synced android-latest -> {latest_tag} ({len(apk_bytes)} bytes)")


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

    for items in grouped.values():
        items.sort(key=lambda x: (x[0], x[3].get("published_at") or ""), reverse=True)

    latest = {}
    for platform, items in grouped.items():
        if items:
            _, ver, tag, rel = items[0]
            asset = find_primary_asset(rel, ".exe" if platform == "windows" else ".apk")
            latest[platform] = (tag, ver, asset)
            print(f"Latest {platform}: {tag} ({ver}) across {len(items)} release(s)")

    updated = 0
    for platform, items in grouped.items():
        if not items:
            continue
        latest_tag, latest_ver, _ = latest[platform]
        other = "android" if platform == "windows" else "windows"
        other_tag, other_ver, other_asset = latest.get(other, ("", "", ""))

        for idx, (_, ver, tag, rel) in enumerate(items):
            current_body = rel.get("body") or ""
            clean_body = strip_banner(current_body)
            if idx == 0:
                banner = build_latest_crosslink(platform, other_tag, other_ver, other_asset, repo)
                desired_body = banner + clean_body
            else:
                desired_body = build_outdated_banner(platform, latest_tag, latest_ver, repo) + clean_body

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
                action = "Updated cross-platform tip on latest" if idx == 0 else "Updated banner on"
                print(f"  {action} {tag}")
            except urllib.error.HTTPError as e:
                print(f"  Failed to update {tag}: HTTP {e.code}", file=sys.stderr)

    print(f"Done. Updated {updated} release(s).")
    if grouped["android"]:
        _, latest_ver, latest_tag, latest_rel = grouped["android"][0]
        try:
            sync_android_latest(repo, token, latest_tag, latest_ver, latest_rel, releases)
        except Exception as e:
            print(f"Warning: failed to sync android-latest: {e}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
