"""Pixel regression for native picker captures (not layout/selector bounds).

Example: uv run --with pillow tests/skill_picker_edges.py chat.png 690 950 --from-x 510
Pass two scanlines through the straight sides of the menu and draft respectively.
Exclude unrelated surfaces (e.g. a sidebar) with --from-x/--to-x. Use original
window PNGs, not resampled composites. Defaults to the light-theme stroke.
"""
import argparse
from PIL import Image, ImageColor


def edges(image, y, region, stroke):
    start, stop = region
    # Anti-aliasing at a rounded tip can shrink the span. Sample a central
    # strip and require the same outermost stroke pixel on adjacent rows.
    spans = []
    for row in (y - 1, y, y + 1):
        xs = [x for x in range(start, stop) if image.getpixel((x, row)) == stroke]
        if len(xs) < 2:
            raise ValueError(f'no border pair at y={row}')
        spans.append((xs[0], xs[-1]))
    if len(set(spans)) != 1:
        raise ValueError(f'unstable border at y={y}: {spans}; check the scanline')
    return spans[0]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('png')
    parser.add_argument('menu_y', type=int)
    parser.add_argument('draft_y', type=int)
    parser.add_argument('--from-x', type=int, default=0)
    parser.add_argument('--to-x', type=int, help='exclusive')
    parser.add_argument('--stroke', default='#e4e4e4')
    args = parser.parse_args()
    with Image.open(args.png) as raw:
        image = raw.convert('RGB')
    region = args.from_x, args.to_x or image.width
    menu, draft = (edges(image, y, region, ImageColor.getrgb(args.stroke))
                   for y in (args.menu_y, args.draft_y))
    delta = tuple(m - d for m, d in zip(menu, draft))
    print(f'{image.size}: menu={menu}, draft={draft}, delta={delta} px (inclusive x)')
    raise SystemExit(0 if menu == draft else 1)
