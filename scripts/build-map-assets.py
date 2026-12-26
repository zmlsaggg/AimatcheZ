#!/usr/bin/env python3
"""Download pinned CS2 map screenshots and generate small local WebP cards."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path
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


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    total_bytes = 0

    for map_name, source_file in MAPS.items():
        url = SOURCE_ROOT + source_file
        request = Request(
            url,
            headers={"User-Agent": "AimatcheZ-map-assets/1.0"},
        )
        with urlopen(request, timeout=30) as response:
            original = response.read()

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
