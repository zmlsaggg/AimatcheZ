#!/usr/bin/env python3
"""Download pinned CS2 map screenshots and generate small local WebP cards."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from PIL import Image, ImageOps

SOURCE_REVISION = "78dac4dcff3238630d8fd3998ee71c20b50a6b96"
SOURCE_ROOT = (
    "https://raw.githubusercontent.com/MurkyYT/cs2-map-icons/"
    + SOURCE_REVISION
    + "/images/thumbs/"
)
OUTPUT_DIR = Path("assets/maps")
SIZE = (960, 540)
MAPS = {
    "mirage": "de_mirage_png.png",
    "dust2": "de_dust2_png.png",
    "inferno": "de_inferno_png.png",
    "ancient": "de_ancient_png.png",
    "nuke": "de_nuke_png.png",
    "anubis": "de_anubis_png.png",
    "train": "de_train_png.png",
}
RETRYABLE_HTTP_CODES = {408, 429, 500, 502, 503, 504}
MAX_ATTEMPTS = 6


def download_image(url: str) -> bytes:
    request = Request(
        url,
        headers={"User-Agent": "AimatcheZ-map-assets/1.1"},
    )

    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            with urlopen(request, timeout=30) as response:
                return response.read()
        except HTTPError as error:
            if error.code not in RETRYABLE_HTTP_CODES or attempt == MAX_ATTEMPTS:
                raise
            retry_after = error.headers.get("Retry-After")
            try:
                delay = float(retry_after) if retry_after else 2 ** (attempt - 1)
            except ValueError:
                delay = 2 ** (attempt - 1)
            delay = min(max(delay, 1), 30)
            print(
                f"Temporary HTTP {error.code} while downloading {url}; "
                f"retry {attempt}/{MAX_ATTEMPTS - 1} in {delay:.0f}s."
            )
            time.sleep(delay)
        except URLError as error:
            if attempt == MAX_ATTEMPTS:
                raise
            delay = min(2 ** (attempt - 1), 30)
            print(
                f"Temporary network error while downloading {url}: {error}; "
                f"retry {attempt}/{MAX_ATTEMPTS - 1} in {delay}s."
            )
            time.sleep(delay)

    raise RuntimeError(f"Could not download {url} after {MAX_ATTEMPTS} attempts")


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    total_bytes = 0

    for map_name, source_file in MAPS.items():
        url = SOURCE_ROOT + source_file
        original = download_image(url)

        with Image.open(BytesIO(original)) as image:
            image = ImageOps.fit(
                image.convert("RGB"),
                SIZE,
                method=Image.Resampling.LANCZOS,
                centering=(0.5, 0.5),
            )
            output = OUTPUT_DIR / f"{map_name}.webp"
            image.save(output, "WEBP", quality=82, method=6)

        output_size = output.stat().st_size
        total_bytes += output_size
        print(
            f"{map_name}: {len(original):,} bytes -> "
            f"{output_size:,} bytes ({output_size / max(1, len(original)):.0%})"
        )

    print(f"Generated {len(MAPS)} WebP map images ({total_bytes:,} bytes total).")


if __name__ == "__main__":
    main()
