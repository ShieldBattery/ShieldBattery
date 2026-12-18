"""Generates first-person-cursors.png, the cursors a replay draws for the player whose perspective
is shown. Run with `python first-person-cursors.py` (needs Pillow) after changing a shape.

Shapes are drawn in a 48x48 unit design space and placed into 128x128 pixel cells. Each kind of
cursor has its own size, set so it covers about what the game's own cursor of that kind does: the
game draws its cursor art at `cursor_scale_factor` window pixels per art pixel, and the atlas holds
ours at ATLAS_ART_SCALE atlas pixels per art pixel (see ART_PX_PER_UNIT for the game's sizes).
Arrow sprites have their tip at ARROW_TIP_PX of the cell, the rest are centered in it.

Each sprite takes three consecutive cells, drawn in order:
- under: the dark outline,
- body: grayscale shapes the overlay tints to the player's color,
- over: highlights and the colors that mean something (target rings green/yellow/red for own,
  neutral and enemy, the illegal sign), which stay as they are.

Sprite order (must match `CursorSprite` in first_person.rs):
arrow, illegal, target own/neutral/enemy, hover own/neutral/enemy x HOVER_FRAMES, drag,
scroll up/up-right/right/down-right/down/down-left/left/up-left.
"""
import math
import os

from PIL import Image, ImageDraw

CELL = 48            # side of the design space, in units
CELL_PX = 128        # side of an atlas cell, in pixels
SS = 8               # supersampling per unit while drawing
# Atlas pixels per pixel of game cursor art. Below 1 to keep the atlas inside a 2048 pixel texture;
# 0.75 draws the atlas 1:1 on a 1440 pixel tall window, where the game's scale factor is 0.75.
ATLAS_ART_SCALE = 0.75
ARROW_TIP_PX = (8, 8)
# Game art pixels per design unit, by kind. The game's cursors at scale factor 1 are, in pixels:
# arrow 78x80, illegal 112x114, target 108x76, hover (magnifier) 164x104, drag 72x88, scroll
# 142x78 up and down, 78x142 left and right, 104x104 on the diagonals.
ART_PX_PER_UNIT = {'arrow': 2.8, 'illegal': 3.0, 'target': 3.0, 'hover': 3.6, 'drag': 3.8, 'scroll': 4.0}
COLUMNS = 12
HOVER_FRAMES = 12

DARK = (6, 12, 22, 255)
WHITE = (255, 255, 255, 255)
REL = [(64, 230, 96), (240, 210, 60), (240, 64, 56)]   # own, neutral, enemy
ENEMY = REL[2] + (255,)

ARROW_TIP = (6, 6)
CENTER = (24, 24)


def layer():
    return Image.new('RGBA', (CELL * SS, CELL * SS), (0, 0, 0, 0))


def p(points, offset=(0, 0)):
    return [((x + offset[0]) * SS, (y + offset[1]) * SS) for x, y in points]


def finish(img, kind):
    """Scales a drawn layer to its kind's size and places it in a cell."""
    scale = ART_PX_PER_UNIT[kind] * ATLAS_ART_SCALE
    size = round(CELL * scale)
    scaled = img.resize((size, size), Image.LANCZOS)
    if kind in ('arrow', 'illegal'):
        anchor_unit, anchor_px = ARROW_TIP, ARROW_TIP_PX
    else:
        anchor_unit, anchor_px = CENTER, (CELL_PX / 2, CELL_PX / 2)
    left = round(anchor_px[0] - anchor_unit[0] * scale)
    top = round(anchor_px[1] - anchor_unit[1] * scale)
    cell = Image.new('RGBA', (CELL_PX, CELL_PX), (0, 0, 0, 0))
    # `paste` clips what falls outside the cell, which only ever is empty margin.
    cell.paste(scaled, (left, top))
    box = scaled.getbbox()
    if box and not (0 <= left + box[0] and left + box[2] <= CELL_PX
                    and 0 <= top + box[1] and top + box[3] <= CELL_PX):
        raise SystemExit(f'{kind} sprite does not fit its cell: {box} at {left},{top}')
    return cell


# The body carries the bevel in the player's hue. A translucent white edge lifts even
# dark player colors, while white players see the contrast against the shaded faces.
FACE = (226, 226, 226, 255)
SHADOW = (161, 161, 161, 255)
RIM = (255, 255, 255, 56)


def arrow_layers(illegal=False):
    under, body, over = layer(), layer(), layer()
    u, b, o = ImageDraw.Draw(under), ImageDraw.Draw(body), ImageDraw.Draw(over)

    def plate(draw, color, points):
        draw.polygon(p(points, ARROW_TIP), fill=color)

    # Keep the spine and its bevel vertical, with the outer corner at the hotspot.
    plate(u, DARK, [(0, 0), (25, 17), (24, 20), (12, 19), (3, 27), (0, 26)])
    plate(b, FACE, [(1.5, 3), (23, 17.5), (11, 17), (1.5, 24)])
    plate(b, SHADOW, [(1.5, 3), (11, 17), (1.5, 24)])
    spine = [(1.5, 3), (3.25, 5.75), (3.25, 22.625), (1.5, 24)]
    plate(b, WHITE, spine)
    plate(o, RIM, spine)
    ridge = [(1.5, 3), (23, 17.5), (17, 15)]
    plate(b, WHITE, ridge)
    plate(o, (255, 255, 255, 24), ridge)
    plate(o, DARK, [(5.5, 11), (15.5, 16), (10, 15.5), (5.5, 19)])

    if illegal:
        cx, cy, r = ARROW_TIP[0] + 20, ARROW_TIP[1] + 22, 8
        a = math.radians(45)
        slash = [(cx - r * math.cos(a), cy - r * math.sin(a)), (cx + r * math.cos(a), cy + r * math.sin(a))]
        o.ellipse(p([(cx - r - 1.5, cy - r - 1.5), (cx + r + 1.5, cy + r + 1.5)]), fill=DARK)
        o.ellipse(p([(cx - r, cy - r), (cx + r, cy + r)]), outline=ENEMY, width=int(2.6 * SS))
        o.line(p(slash), fill=ENEMY, width=int(2.6 * SS))
    return under, body, over


def target_layers(relation, hover_phase=None):
    under, body, over = layer(), layer(), layer()
    u, b, o = ImageDraw.Draw(under), ImageDraw.Draw(body), ImageDraw.Draw(over)
    cx, cy = CENTER
    rx, ry = 13, 8.5
    rel = REL[relation] + (255,)

    def ring(draw, grow, fill, width):
        draw.ellipse(p([(cx - rx - grow, cy - ry - grow), (cx + rx + grow, cy + ry + grow)]),
                     outline=fill, width=int(width * SS))

    ring(u, 0.75, DARK, 3.0)
    ring(o, 0, rel, 1.5)
    shine = tuple((v + 255) // 2 for v in rel)
    o.arc(p([(cx - rx, cy - ry), (cx + rx, cy + ry)]), 203, 253, fill=shine, width=SS // 2)
    tip = 1.875 if hover_phase is not None else 3.0
    for dx, dy in ((1, 0), (0, 1), (-1, 0), (0, -1)):
        def tick(end):
            return p([(cx + (rx + t) * dx, cy + (ry + t) * dy) for t in (-2.5, end)])

        u.line(tick(tip), fill=DARK, width=int(2.75 * SS))
        o.line(tick(tip - 0.625), fill=rel, width=int(1.375 * SS))
    if hover_phase is not None:
        # Pillow strokes inward. Inset the colored arcs to leave a border on both edges.
        def arc_box(inset):
            x, y = 21.75 - inset, 15.5 - inset
            return p([(cx - x, cy - y), (cx + x, cy + y)])

        for k in range(3):
            start = hover_phase + k * 120
            u.arc(arc_box(0), start, start + 70, fill=DARK, width=3 * SS)
            o.arc(arc_box(0.75), start + 3, start + 67, fill=rel, width=int(1.5 * SS))
    u.ellipse(p([(cx - 2.875, cy - 2.875), (cx + 2.875, cy + 2.875)]), fill=DARK)
    b.ellipse(p([(cx - 2.2, cy - 2.2), (cx + 2.2, cy + 2.2)]), fill=FACE)
    for draw, color in ((b, WHITE), (o, RIM)):
        draw.arc(p([(cx - 2.2, cy - 2.2), (cx + 2.2, cy + 2.2)]), 160, 280, fill=color, width=SS)
    return under, body, over


def drag_layers():
    under, body, over = layer(), layer(), layer()
    u, b, o = ImageDraw.Draw(under), ImageDraw.Draw(body), ImageDraw.Draw(over)

    # The scaled drag layer is 137 pixels wide and starts at (-4, -4) in its cell.
    # Compensate for the half-pixel shift and Pillow's inclusive polygon edges.
    center = (23.75, 23.75)

    def cross(draw, color, pad=0, offset=0):
        x, y, w = 8 + pad, 10.125 + pad, 1.375 + pad
        points = [(-w, -y), (w, -y), (w, -w), (x, -w), (x, w), (w, w),
                  (w, y), (-w, y), (-w, w), (-x, w), (-x, -w), (-w, -w)]
        draw.polygon(p(points, (center[0] + offset, center[1] + offset)), fill=color)

    def box(draw, color, pad=0):
        r = 5.625 + pad
        draw.rectangle(p([(-r, -r), (r, r)], center), outline=color,
                       width=round((1.5 + 2 * pad) * SS))

    cross(u, DARK, 1)
    box(u, DARK, 0.875)
    box(b, SHADOW)
    box(b, FACE, -0.375)
    cross(b, SHADOW)
    cross(b, WHITE, -0.25, -0.25)
    cross(o, RIM, -0.25, -0.25)
    cross(b, FACE, -0.625)
    cross(o, (0, 0, 0, 0), -0.625)
    return under, body, over


def scroll_layers(angle):
    under, body, over = layer(), layer(), layer()
    u, b, o = ImageDraw.Draw(under), ImageDraw.Draw(body), ImageDraw.Draw(over)
    # A rotated pair of wedges has a wider bounding box than a cardinal cursor is tall.
    scale = 0.78 if angle % 90 else 0.94
    a = math.radians(angle)
    dx, dy = scale * math.cos(a), scale * math.sin(a)

    def wedge(tip, base, width):
        def plate(draw, color, points):
            draw.polygon(p([(dx * x - dy * y, dy * x + dx * y) for x, y in points], CENTER),
                         fill=color)

        outline = [(-width, base), (-width, base - 1.5), (0, tip),
                   (width, base - 1.5), (width, base)]
        plate(u, DARK, outline)
        # Clear the rear wedge where the front wedge's border crosses it.
        for draw in (b, o):
            plate(draw, (0, 0, 0, 0), outline)
        x, t, y = width - 2, tip + 1.75, base - 1.25
        plate(b, FACE, [(-x, y), (0, t), (x, y)])
        plate(b, SHADOW, [(0, t), (x, y), (0, y)])
        rim = [(-x, y), (0, t), (x, y), (x - 2.5, y), (0, t + 1.25), (-x + 2.5, y)]
        plate(b, WHITE, rim)
        plate(o, RIM, rim)

    wedge(-9, 2, 16.5)
    wedge(-2, 9, 16.5)
    return under, body, over


def sprites():
    yield 'arrow', arrow_layers()
    yield 'illegal', arrow_layers(illegal=True)
    for relation in range(3):
        yield 'target', target_layers(relation)
    for relation in range(3):
        for frame in range(HOVER_FRAMES):
            yield 'hover', target_layers(relation, hover_phase=frame * 120 / HOVER_FRAMES)
    yield 'drag', drag_layers()
    for direction in range(8):
        yield 'scroll', scroll_layers(direction * 45)


def main():
    cells = [finish(img, kind) for kind, layers in sprites() for img in layers]
    size = CELL_PX
    rows = (len(cells) + COLUMNS - 1) // COLUMNS
    atlas = Image.new('RGBA', (COLUMNS * size, rows * size), (0, 0, 0, 0))
    for i, cell in enumerate(cells):
        atlas.alpha_composite(cell, ((i % COLUMNS) * size, (i // COLUMNS) * size))
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'first-person-cursors.png')
    atlas.save(out, optimize=True)
    print(f'{len(cells) // 3} sprites, {atlas.size[0]}x{atlas.size[1]} -> {out}')


main()
